// The same job more than once: Dice reposts folded into one row, and the same client job through different vendors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

const { db } = await load('core/db.js');
const { fmtLocal, now } = await load('core/time.js');
await load('gmail/conversations.js');
const { jdHash } = await load('text/posting.js');
const { diceApplyList, markDice } = await load('sources/dice/apply.js');
const { boardsPage } = await load('web/pages/boards.js');
const { draftNotices } = await load('drafts/notices.js');
const { draftView } = await load('web/components/draft.js');

const JD = `Build conversational assistants with Python, LangChain, retrieval pipelines, vector databases, prompt evaluation, model monitoring,
Kubernetes deployments, streaming ingestion, guardrails, observability dashboards, agent orchestration, document parsing, search relevance tuning.`;
const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000);

let id = 100_000_000;
function dice({ hours = 1, company = 'Acme Staffing, Inc.', where = 'Austin, Texas', jd = JD, status = 'dice_apply', on = now() } = {}) {
  id++;
  const uid = `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
  db.prepare(`INSERT INTO jobs (id, uid, url, title, company, location_listed, jd_text, jd_hash, posted_utc, status, status_reason, source, scraped_at, updated_at)
              VALUES (?, ?, ?, 'AI Engineer', ?, ?, ?, ?, ?, ?, ?, 'dice', ?, ?)`)
    .run(id, uid, `https://www.dice.com/job-detail/${uid}`, company, where, jd, jdHash(jd), hoursAgo(hours).toISOString(), status, status === 'skipped' ? 'Skipped by you' : '', on, on);
  return id;
}
let mail = 800_000;
function email(to, { status = 'draft', jd = JD } = {}) {
  const t = now(), job = ++mail;
  db.prepare(`INSERT INTO jobs (id, uid, url, title, recruiter_email, jd_text, jd_hash, posted_utc, status, source, scraped_at, updated_at) VALUES (?, 'u', '', 'AI Engineer', ?, ?, ?, ?, 'x', 'nvoids', ?, ?)`)
    .run(job, to, jd, jdHash(jd), hoursAgo(1).toISOString(), t, t);
  const app = db.prepare(`INSERT INTO applications (job_id, resume_folder, resume_path, to_email, subject, body, auto_body, status, sent_at, created_at, updated_at)
                          VALUES (?, 'ml', '/tmp/ml.docx', ?, 'AI Engineer', 'Hi,', 'Hi,', ?, ?, ?, ?)`).run(job, to, status, status === 'sent' ? t : null, t, t).lastInsertRowid;
  return [db.prepare(`SELECT * FROM applications WHERE id = ?`).get(app), db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(job)];
}
const reset = () => db.exec(`DELETE FROM applications; DELETE FROM jobs`);
const ids = (rows) => rows.map((r) => r.id);

test('dice: reposts are one row, the newest, counting copies outside the window too', () => {
  reset();
  dice({ hours: 200 }); dice({ hours: 25 });
  const newest = dice({ hours: 1 });
  const { rows } = diceApplyList();
  assert.deepEqual(ids(rows), [newest]);
  assert.equal(rows[0].times, 3);
  assert.match(boardsPage(), /Posted 3 times since /);
});

test('dice: another city, company or job number is another job; so are postings with no text', () => {
  reset();
  dice(); dice({ where: 'Dallas, Texas' }); dice({ company: 'Other Corp' }); dice({ jd: `${JD} REQ-1` }); dice({ jd: `${JD} REQ-2` }); dice({ jd: '' }); dice({ jd: '' });
  assert.equal(diceApplyList().rows.length, 7);
});

test('dice: a repost of a job you applied to waits in its own list, for 30 days', () => {
  reset();
  dice({ hours: 300 });   // older than the one applied to: gone, not a repost
  const applied = dice({ hours: 200, status: 'applied_site' }), again = dice({ hours: 1 });
  let list = diceApplyList();
  assert.deepEqual(ids(list.rows), []);
  assert.deepEqual(ids(list.reposts), [again]);
  assert.match(boardsPage(), /You applied on /);
  assert.doesNotMatch(boardsPage(), /Similar job applied/);   // the same vendor's own copy isn't another vendor
  db.prepare(`UPDATE jobs SET updated_at = ? WHERE id = ?`).run(fmtLocal(hoursAgo(31 * 24)), applied);
  list = diceApplyList();
  assert.deepEqual(ids(list.rows), [again]);
});

test('dice: Skip takes every copy away; Restore brings the job back even when an older copy was skipped too', () => {
  reset();
  dice({ hours: 30 });
  dice({ hours: 26, status: 'skipped' });
  const newest = dice({ hours: 1 });
  markDice(newest, 'skip');
  let list = diceApplyList();
  assert.deepEqual([ids(list.rows), ids(list.reposts)], [[], []]);
  markDice(newest, 'undo');
  list = diceApplyList();
  assert.deepEqual([ids(list.rows), ids(list.reposts)], [[newest], []]);
});

test('dice: a similar job already emailed or applied to is said on the row, which stays', () => {
  reset();
  email('lee@vendor-one.example', { status: 'sent', jd: `Client role in Austin. ${JD}` });
  dice({ company: 'Vendor Two', status: 'applied_site' });
  dice({ company: 'Vendor Three' });
  assert.equal(diceApplyList().rows.length, 1);
  assert.match(boardsPage(), /Similar job emailed to vendor-one\.example/);
  assert.match(boardsPage(), /applied to on Dice through Vendor Two/);
});

test('drafts: a reworded job already sent through another recruiter is worth a check', () => {
  reset();
  email('lee@vendor-one.example', { status: 'sent', jd: `Client role in Austin. ${JD}` });
  const notice = draftNotices(...email('sam@vendor-two.example')).find((n) => n.key === 'jd');
  assert.equal(notice.level, 'check');
  assert.match(notice.title, /likely already sent this job through another recruiter/);
  assert.deepEqual(notice.resumes, ['ml.docx']);
});

test('drafts: a similar draft from another recruiter is a note that opens it in Drafts; one already applied to on Dice is a check', () => {
  reset();
  const [other] = email('lee@vendor-one.example');
  const mine = email('sam@vendor-two.example', { jd: `Client role in Austin. ${JD}` });
  assert.equal(draftNotices(...mine).find((n) => n.key === 'waiting').level, 'note');
  assert.match(draftView(...mine), new RegExp(`/queue\\?open=${other.id}"`));
  dice({ company: 'Vendor Three', status: 'applied_site' });
  assert.match(draftNotices(...mine).find((n) => n.key === 'dice').title, /applied to this job on Dice, through Vendor Three/);
});

test('drafts: a different job says nothing', () => {
  reset();
  email('lee@vendor-one.example', { status: 'sent', jd: 'Payroll specialist handling invoices, ledgers, audits, tax filings, reconciliations, vendor onboarding and month end closing.' });
  assert.deepEqual(draftNotices(...email('sam@vendor-two.example')).map((n) => n.key).filter((k) => ['jd', 'waiting', 'dice'].includes(k)), []);
});
