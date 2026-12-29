import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

const { db } = await load('core/db.js');
const { now } = await load('core/time.js');
await load('gmail/conversations.js');   // creates the conversations table
const { emailView } = await load('web/components/email.js');

let id = 810000;
function email(source, url, status = 'sent') {
  const t = now();
  db.prepare(`INSERT INTO jobs (id, uid, url, title, jd_text, status, source, scraped_at, updated_at) VALUES (?, 'u', ?, 'ML Engineer', 'Python PyTorch', ?, ?, ?, ?)`).run(++id, url, status, source, t, t);
  const appId = db.prepare(`INSERT INTO applications (job_id, resume_folder, resume_path, to_email, subject, body, status, sent_at, created_at, updated_at)
                            VALUES (?, 'ml', '/tmp/ml.docx', 'maya@northwind-talent.com', 'ML Engineer', 'Hi,', ?, ?, ?, ?)`).run(id, status, t, t, t).lastInsertRowid;
  return emailView(db.prepare(`SELECT * FROM applications WHERE id = ?`).get(appId), db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(id));
}

test('a sent or skipped nvoids email opens its listing and keeps the saved description', () => {
  for (const status of ['sent', 'skipped']) {
    const html = email('nvoids', 'https://nvoids.com/job_details.jsp?id=5&uid=abc', status);
    assert.match(html, /<a class="btn btn--small" href="https:\/\/nvoids\.com\/job_details\.jsp\?id=5&amp;uid=abc" target="_blank"[^>]*>.*Open on Nvoids/);
    assert.match(html, /<pre class="jd">Python PyTorch<\/pre>/);
  }
});

test('a Dice email names Dice, a pasted job has no listing to open', () => {
  assert.match(email('dice', 'https://www.dice.com/job-detail/x'), /Open on Dice/);
  assert.doesNotMatch(email('manual', 'manual:1001'), /Open on /);
});
