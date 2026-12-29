import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

const { db } = await load('core/db.js');
const { auditPass, auditStatus } = await load('gmail/recruiter-audit.js');
const { contactsIn, isJobEmail } = await load('gmail/job-email.js');
const { isAutomated } = await load('gmail/messages.js');

const ME = 'me@example.com';
const mine = new Set([ME]);
const person = (address, name = '') => ({ address, name });
// A made-up posting, the way a recruiter's email reads.
const POSTING = `Hi,

Role: Machine Learning Engineer
Location: Austin, TX (Hybrid)
Duration: 12 months contract
Rate: $70/hr on C2C

Must have 8+ years of experience with Python and PyTorch.

Thanks,
Lee Chan`;
const message = ({ uid = 1, from, to = [], cc = [], subject = 'C2C requirement: ML Engineer', date = '2026-11-02T10:00:00Z', headers = '', text = POSTING }) =>
  ({ uid, internalDate: new Date(date), envelope: { from: [from], to, cc, subject, messageId: `<m${uid}@example.com>` }, headers: Buffer.from(headers),
     bodyStructure: { type: 'text/plain', part: '1' }, text });

test('audit: an email counts only when the posting parser finds a role and the details of a job', () => {
  assert.equal(isJobEmail('C2C requirement: ML Engineer', POSTING), true);
  assert.equal(isJobEmail('Re: Re: Rate confirmation', POSTING), true);   // a reply quotes the posting
  // Your application, and the recruiter's reply quoting it: the role is in the subject.
  const application = 'Hi Lee, I came across your requirement for an ML Engineer. Find my resume attached.';
  assert.equal(isJobEmail('ML Engineer - Austin, TX - Jane Doe', application), true);
  assert.equal(isJobEmail('Re: ML Engineer - Austin, TX - Jane Doe', `Can we talk at 3?\n\n> ${application}`), true);
  // A posting whose subject names no role.
  assert.equal(isJobEmail('Urgent need!!', POSTING), true);
  // Personal mail that mentions an interview, a resume, even a remote job, but names no role.
  assert.equal(isJobEmail('Dinner Friday?', 'How did the interview go? Send me your resume and I will pass it on. Remote is fine.'), false);
  // A role with nothing else of a job email around it.
  assert.equal(isJobEmail('Lunch with the engineering lead', 'Our new engineering lead joined today. Lunch at noon?'), false);
});

test('audit: an email you sent gives its recipients; one to more than five people is a mass email', () => {
  const sent = message({ from: person(ME), to: [person('Maya@Northwind-Talent.com', 'Maya Rao')], cc: [person(ME)] });
  assert.deepEqual(contactsIn(sent, mine), [{ address: 'maya@northwind-talent.com', name: 'Maya Rao', direction: 'sent' }]);
  const blast = message({ from: person(ME), to: Array.from({ length: 6 }, (_, i) => person(`r${i}@acme-staffing.com`)) });
  assert.deepEqual(contactsIn(blast, mine), []);
});

test('audit: an email to you gives its sender, unless it is automated or a mailing list', () => {
  const direct = message({ from: person('lee@acme-staffing.com', 'Lee Chan'), to: [person(ME)] });
  assert.deepEqual(contactsIn(direct, mine), [{ address: 'lee@acme-staffing.com', name: 'Lee Chan', direction: 'received' }]);
  assert.deepEqual(contactsIn(message({ from: person('jobalerts-noreply@linkedin.com'), to: [person(ME)] }), mine), []);
  assert.deepEqual(contactsIn(message({ from: person('noreply@ats.example.com'), to: [person(ME)] }), mine), []);
  const list = message({ from: person('team@weekly-jobs.example.com'), to: [person(ME)], headers: 'List-Unsubscribe: <mailto:u@example.com>\r\n' });
  assert.deepEqual(contactsIn(list, mine), []);
  assert.equal(isAutomated('jane@dice.com'), true);
  // Another address of yours, signing with your name, is you.
  const alt = message({ from: person('me.second@example.net', 'Jane Doe'), to: [person(ME)] });
  assert.deepEqual(contactsIn(alt, mine, 'Jane Doe'), []);
  assert.equal(isAutomated('jane.recruiter@example-staffing.com'), false);
});

// A stand-in for an ImapFlow client with All Mail open: just enough for auditPass.
function fakeClient(messages, uidValidity = 7n) {
  return {
    mailbox: { uidValidity },
    async search(query) {
      const from = Number(String(query.uid).split(':')[0]);
      const uids = messages.map((m) => m.uid).filter((u) => u >= from);
      return uids.length ? uids : [Math.max(...messages.map((m) => m.uid))];   // "N:*" always matches the newest
    },
    async fetchAll(uids) { return messages.filter((m) => uids.includes(m.uid)); },
    async download(uid) { return { content: [Buffer.from(messages.find((m) => m.uid === uid).text)] }; },
  };
}

test('audit: counts each email once, carries on from where it stopped, and starts over on a new UIDVALIDITY', async () => {
  const mail = [
    message({ uid: 10, from: person(ME), to: [person('maya@northwind-talent.com')], date: '2026-10-01T09:00:00Z' }),
    message({ uid: 11, from: person('maya@northwind-talent.com', 'Maya Rao'), to: [person(ME)], date: '2026-10-02T09:00:00Z', subject: 'Re: ML Engineer' }),
    message({ uid: 12, from: person('lee@acme-staffing.com', 'Lee Chan'), to: [person(ME)], date: '2026-10-03T09:00:00Z' }),
  ];
  const row = (a) => db.prepare(`SELECT * FROM recruiter_contacts WHERE address = ?`).get(a);
  db.exec(`CREATE TABLE IF NOT EXISTS conversations (address TEXT PRIMARY KEY, count INTEGER NOT NULL, last_at TEXT, subject TEXT, message_id TEXT, checked_at TEXT NOT NULL)`);
  // Every recruiter here already has a conversations row, so the pass makes no per-recruiter lookups.
  for (const a of ['maya@northwind-talent.com', 'lee@acme-staffing.com']) db.prepare(`INSERT OR IGNORE INTO conversations (address, count, checked_at) VALUES (?, 1, 'x')`).run(a);

  assert.equal(await auditPass(fakeClient(mail), { mine, myName: '' }), false);
  assert.equal(row('maya@northwind-talent.com').sent, 1);
  assert.equal(row('maya@northwind-talent.com').received, 1);
  assert.equal(row('maya@northwind-talent.com').name, 'Maya Rao');
  assert.equal(row('maya@northwind-talent.com').last_subject, 'Re: ML Engineer');
  assert.equal(auditStatus().recruiters, 2);
  assert.ok(auditStatus().caughtUpAt);

  // Nothing new: the newest message the server returns for "13:*" is not counted again.
  await auditPass(fakeClient(mail), { mine, myName: '' });
  assert.equal(row('maya@northwind-talent.com').received, 1);

  // A new email arrives.
  mail.push(message({ uid: 13, from: person('maya@northwind-talent.com', 'Maya R.'), to: [person(ME)], date: '2026-10-05T09:00:00Z' }));
  await auditPass(fakeClient(mail), { mine, myName: '' });
  assert.equal(row('maya@northwind-talent.com').received, 2);
  assert.equal(row('maya@northwind-talent.com').name, 'Maya R.');

  // A friend's email in the same search results is read and left out: it names no role.
  mail.push(message({ uid: 14, from: person('sam@example.org', 'Sam'), to: [person(ME)], subject: 'Interview tips', text: 'Good luck with the interview tomorrow! Remote or onsite?' }));
  await auditPass(fakeClient(mail), { mine, myName: '' });
  assert.equal(row('sam@example.org'), undefined);

  // Another address of yours: mail you sent to it before it showed up under your name is taken back, and mail after is ignored.
  mail.push(message({ uid: 15, from: person(ME), to: [person('me.second@example.net')], date: '2026-10-06T09:00:00Z' }));
  await auditPass(fakeClient(mail), { mine, myName: 'Jane Doe' });
  assert.ok(row('me.second@example.net'));
  mail.push(message({ uid: 16, from: person('me.second@example.net', 'Jane Doe'), to: [person(ME)], date: '2026-10-07T09:00:00Z' }));
  mail.push(message({ uid: 17, from: person(ME), to: [person('me.second@example.net')], date: '2026-10-08T09:00:00Z' }));
  await auditPass(fakeClient(mail), { mine, myName: 'Jane Doe' });
  assert.equal(row('me.second@example.net'), undefined);

  // Gmail renumbered the mailbox: everything is read again from scratch, not added on top.
  await auditPass(fakeClient(mail, 8n), { mine, myName: 'Jane Doe' });
  assert.equal(row('maya@northwind-talent.com').received, 2);
  assert.equal(row('maya@northwind-talent.com').sent, 1);
  assert.equal(row('me.second@example.net'), undefined);
});
