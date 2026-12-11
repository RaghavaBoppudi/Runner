import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

const { db, now } = await load('core/db.js');
await load('mail/told.js');   // creates the conversations table
const { draftView } = await load('web/components/draft.js');

let n = 0;
function draft(to) {
  const id = 700000 + (++n), t = now();
  db.prepare(`INSERT INTO jobs (id, uid, url, title, jd_text, status, source, scraped_at, updated_at) VALUES (?, 'u', 'https://example.com', 'ML Engineer', 'Python PyTorch', 'pending_approval', 'manual', ?, ?)`).run(id, t, t);
  const appId = db.prepare(`INSERT INTO applications (job_id, resume_folder, resume_path, to_email, subject, body, auto_body, status, created_at, updated_at)
                            VALUES (?, 'ml', '/tmp/ml.docx', ?, 'ML Engineer - Jane Doe', 'Hi,', 'Hi,', 'draft', ?, ?)`).run(id, to, t, t).lastInsertRowid;
  return [db.prepare(`SELECT * FROM applications WHERE id = ?`).get(appId), db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(id)];
}
const firstBox = (html) => /data-notice="([^"]+)"/.exec(html)?.[1];

test('conversation: a recruiter who has written to you gets the warning first, with a Gmail link', () => {
  db.prepare(`INSERT INTO conversations (address, count, last_at, subject, message_id, checked_at) VALUES (?, 2, '2026-12-01 09:30:00', 'Re: ML Engineer', '<abc@mail.gmail.com>', ?)`)
    .run('maya@northwind-talent.com', now());
  const html = draftView(...draft('maya@northwind-talent.com'));
  assert.equal(firstBox(html), 'talked');
  assert.match(html, /Already in a conversation with this recruiter/);
  assert.match(html, /Open in Gmail/);
});

test('conversation: checked and nothing found, or never checked: no warning', () => {
  db.prepare(`INSERT INTO conversations (address, count, checked_at) VALUES (?, 0, ?)`).run('new.contact@acme-staffing.com', now());
  assert.doesNotMatch(draftView(...draft('new.contact@acme-staffing.com')), /data-notice="talked"/);
  assert.doesNotMatch(draftView(...draft('never.checked@acme-staffing.com')), /data-notice="talked"/);
});
