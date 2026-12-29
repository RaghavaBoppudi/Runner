import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, resumeFolder } from './helpers.js';

resumeFolder('ml.docx');

const { db, setState } = await load('core/db.js');
const { now } = await load('core/time.js');
const { approve } = await load('drafts/actions.js');
const { addressesIn, recipientChoices } = await load('drafts/recipients.js');
const { readyToSend } = await load('mail/queue.js');
const { fmtLocal } = await load('core/time.js');

let n = 0;
function draft({ source = 'manual', to = 'maya@northwind-talent.com', jd = '' } = {}) {
  const id = 910000 + (++n), t = now();
  db.prepare(`INSERT INTO jobs (id, uid, url, title, status, source, recruiter_email, recruiter_name, company, jd_text, scraped_at, updated_at)
              VALUES (?, 'u', 'https://example.com', 'ML Engineer', 'pending_approval', ?, ?, 'Maya Rao', 'Northwind Talent', ?, ?, ?)`).run(id, source, to, jd, t, t);
  return db.prepare(`INSERT INTO applications (job_id, resume_folder, resume_path, to_email, subject, body, auto_body, status, created_at, updated_at)
                     VALUES (?, 'ml', '/tmp/ml.docx', ?, 'ML Engineer - Jane Doe', 'Hi Maya,\n\nHello.', 'Hi Maya,\n\nHello.', 'draft', ?, ?)`)
    .run(id, to, t, t).lastInsertRowid;
}
const app = (id) => db.prepare(`SELECT * FROM applications WHERE id = ?`).get(id);

for (const source of ['manual', 'nvoids', 'dice']) {
  test(`approve: a ${source} draft is never approved without a picked recruiter`, () => {
    const id = draft({ source });
    assert.throws(() => approve(id, {}), /Pick the recruiter/);
    assert.throws(() => approve(id, { to_email: 'maya@northwind-talent.com' }), /Pick the recruiter/);   // the To box alone is not a pick
    assert.equal(app(id).status, 'draft');
  });
}

test('approve: the picked recruiter is who it goes to, even if the draft said someone else', () => {
  const id = draft({ jd: 'Send resumes to raj@acme-staffing.com' });
  approve(id, { recipient: 'Raj@Acme-Staffing.com', cc_emails: '' });
  assert.equal(app(id).status, 'queued');
  assert.equal(app(id).to_email, 'raj@acme-staffing.com');
});

test('approve: more than one address in the pick is refused', () => {
  const id = draft();
  assert.throws(() => approve(id, { recipient: 'a@x.com, b@y.com', cc_emails: '' }), /single valid email/);
  assert.throws(() => approve(id, { recipient: 'not an address', cc_emails: '' }), /single valid email/);
  assert.equal(app(id).status, 'draft');
});

test('recipients: every address on the posting and in the JD, with company, none of them marked picked', () => {
  const id = draft({ source: 'nvoids', jd: 'Contact maya@northwind-talent.com or\nraj.k\n@acme-staffing.com. Apply via jobs@dice.com' });
  const choices = recipientChoices(app(id), db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(app(id).job_id));
  assert.deepEqual(choices.map((c) => c.address), ['maya@northwind-talent.com', 'raj.k@acme-staffing.com']);
  assert.equal(choices[0].company, 'Northwind Talent');
  assert.equal(choices[0].where, 'on the posting');
  assert.equal(choices[1].company, 'acme-staffing.com');
  assert.equal(choices[1].where, 'in the job description');
  assert.ok(choices.every((c) => !('picked' in c) && !('selected' in c)));
});

test('recipients: a personal address has no company', () => {
  assert.deepEqual(addressesIn('reach me at sam.p@gmail.com'), ['sam.p@gmail.com']);
  const [c] = recipientChoices({ to_email: 'lee.q@gmail.com' }, { recruiter_email: 'lee.q@gmail.com' });
  assert.equal(c.company, '');
});

test('approve: the Cc must be chosen too, and is stored exactly as picked, never the saved list by default', () => {
  setState('cc_emails', 'boss@mine.com,friend@mine.com');
  const id = draft();
  assert.throws(() => approve(id, { recipient: 'maya@northwind-talent.com' }), /Choose a Cc/);
  assert.equal(app(id).status, 'draft');
  approve(id, { recipient: 'maya@northwind-talent.com', cc_emails: '' });
  assert.equal(app(id).cc_emails, '');                  // No Cc means none, not "your saved list at send time"
  const id2 = draft();
  approve(id2, { recipient: 'maya@northwind-talent.com', cc_emails: 'friend@mine.com' });
  assert.equal(app(id2).cc_emails, 'friend@mine.com');
  setState('cc_emails', '');
});

test('recipients: your saved Cc addresses are never offered as the recruiter', () => {
  setState('cc_emails', 'boss@mine.com');
  assert.deepEqual(addressesIn('Email boss@mine.com or raj@acme-staffing.com'), ['raj@acme-staffing.com']);
  setState('cc_emails', '');
});

test('send delay: an approved email waits at least 10 seconds before the sender may take it', () => {
  const id = draft();
  approve(id, { recipient: 'maya@northwind-talent.com', cc_emails: '' });
  assert.equal(app(id).status, 'queued');
  assert.ok(!readyToSend().some((r) => r.id === id), 'not sendable right after Approve');
  db.prepare(`UPDATE applications SET approved_at = ? WHERE id = ?`).run(fmtLocal(new Date(Date.now() - 11_000)), id);
  assert.ok(readyToSend().some((r) => r.id === id), 'sendable once 10 seconds have passed');
});
