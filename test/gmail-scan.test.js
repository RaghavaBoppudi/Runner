import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ImapFlow } from 'imapflow';
import { load } from './helpers.js';

process.env.MAIL_USER = 'jordan.lee@gmail.com';
process.env.MAIL_APP_PASSWORD = 'app-password';
// An empty mailbox that opens at once, so nothing here touches the network. It notes what is searched for.
const searches = [];
let broken = false;
Object.assign(ImapFlow.prototype, {
  connect: async () => {}, list: async () => [], logout: async () => {}, getMailboxLock: async () => ({ release() {} }),
  search: async (query) => { if (broken) throw new Error('Socket timeout'); searches.push(query.gmraw); return []; },
});
Object.defineProperty(ImapFlow.prototype, 'usable', { get: () => true, set() {} });

const { db, fmtLocal, getState, setState } = await load('core/db.js');
const { startRecruiterAudit } = await load('gmail/recruiter-audit.js');
const { startSubmissions } = await load('gmail/submissions/scanner.js');
const { scanGmail, scanStatus } = await load('gmail/scan.js');
const { recruitersPage } = await load('web/pages/recruiters.js');
const { submissionsPage } = await load('web/pages/submissions.js');
const { settingsPage } = await load('web/pages/settings.js');
const { layout } = await load('web/layout.js');

const finished = async () => { for (let i = 0; i < 400 && scanStatus().scanning; i++) await new Promise((r) => setTimeout(r, 5)); assert.equal(scanStatus().scanning, false); };
const stops = [startRecruiterAudit(), startSubmissions()];

test('one scan reads recruiters, submissions and locations, and a second click joins it', async () => {
  scanGmail();
  assert.equal(scanStatus().scanning, true);
  scanGmail();
  await finished();
  assert.equal(searches.filter((q) => q.includes('"based in"')).length, 1, 'locations');
  assert.equal(searches.filter((q) => q.includes('"job description"')).length, 1, 'recruiters');
  assert.equal(searches.filter((q) => q.startsWith('{rtr')).length, 1, 'submissions');
  for (const key of ['told_sweep_at', 'recruiter_audit_done_at', 'submissions_done_at']) assert.ok(getState(key, ''), key);
  assert.equal(scanStatus().error, '');
});

test('a scan looks again only at the RTRs of the last two weeks, and says how far it is', async () => {
  const add = db.prepare(`INSERT INTO submissions (sender, role, role_key, first_at, last_at, checked_at, updated_at) VALUES (:sender, 'AI Engineer', 'aiengineer', :at, :at, 'before', 'before')`);
  const daysAgo = (days) => fmtLocal(new Date(Date.now() - days * 86_400_000));
  add.run({ sender: 'new@acme-staffing.com', at: daysAgo(3) });
  add.run({ sender: 'old@acme-staffing.com', at: daysAgo(40) });
  scanGmail();
  assert.equal(scanStatus().progress, 'Scanning Gmail: locations, recruiters, submissions 0/1');
  assert.match(layout('recruiters', ''), /data-scan-progress>Scanning Gmail: /, 'a page opened meanwhile says it too');
  await finished();
  assert.equal(scanStatus().progress, '');
  const checked = (sender) => db.prepare(`SELECT checked_at FROM submissions WHERE sender = ?`).get(sender).checked_at;
  assert.notEqual(checked('new@acme-staffing.com'), 'before');
  assert.equal(checked('old@acme-staffing.com'), 'before');
});

test('a scan that fails ends, and says why', async () => {
  broken = true;
  scanGmail();
  await finished();
  assert.equal(scanStatus().error, 'Socket timeout');
  broken = false;
  scanGmail();
  await finished();
  assert.equal(scanStatus().error, '');
  for (const stop of stops) stop();
});

test('there is one Gmail button on every page, in the header', () => {
  setState('told_last_error', '');
  for (const [name, page] of [['recruiters', recruitersPage], ['submissions', submissionsPage], ['settings', settingsPage]]) {
    const html = layout(name, page());
    assert.equal(html.split('data-gmail-scan').length - 1, 1, name);
    assert.doesNotMatch(html, /Rescan Gmail|told-sweep/, name);
    const header = html.slice(html.indexOf('<header class="app-header"'), html.indexOf('</header>'));
    assert.equal(header.includes('data-gmail-scan'), true, name);
    assert.equal(header.split('aria-current="page"').length - 1, 1, `${name} is the one marked`);
    assert.match(header, new RegExp(`href="/${name}" aria-current="page"`));
  }
});
