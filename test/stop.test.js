import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, resumeFolder } from './helpers.js';

resumeFolder('ml.docx');

const { db } = await load('core/db.js');
const { now } = await load('core/time.js');
const { approve, stopQueued } = await load('drafts/actions.js');

let n = 0;
function queued(queuedAt) {
  const id = 900000 + (++n), t = now();
  db.prepare(`INSERT INTO jobs (id, uid, url, title, status, source, scraped_at, updated_at) VALUES (?, 'u', 'https://example.com', 'ML Engineer', 'queued', 'manual', ?, ?)`).run(id, t, t);
  return db.prepare(`INSERT INTO applications (job_id, resume_folder, resume_path, to_email, subject, body, status, queued_at, created_at, updated_at)
                     VALUES (?, 'ml', '/tmp/ml.docx', 'maya@northwind-talent.com', 'ML Engineer - Jane Doe', 'Hi Maya,\n\nTypo here.', 'queued', ?, ?, ?)`)
    .run(id, queuedAt, t, t).lastInsertRowid;
}
const app = (id) => db.prepare(`SELECT * FROM applications WHERE id = ?`).get(id);

test('stop: a queued email goes back to Ready, keeping its queue time', () => {
  const id = queued('2026-12-04 08:00:00');
  stopQueued(id);
  assert.equal(app(id).status, 'draft');
  assert.equal(app(id).queued_at, '2026-12-04 08:00:00');
});

test('stop: approving the corrected email puts it back in its old place in line', () => {
  const id = queued('2026-12-04 08:00:00');
  stopQueued(id);
  approve(id, { recipient: 'maya@northwind-talent.com', cc_emails: '', body: 'Hi Maya,\n\nFixed.' });
  assert.equal(app(id).status, 'queued');
  assert.equal(app(id).queued_at, '2026-12-04 08:00:00');
  assert.equal(app(id).body, 'Hi Maya,\n\nFixed.');
});

test('stop: an email that already went out cannot be stopped', () => {
  const id = queued('2026-12-04 08:00:00');
  db.prepare(`UPDATE applications SET status = 'sent' WHERE id = ?`).run(id);
  assert.throws(() => stopQueued(id), /already gone out/);
  assert.equal(app(id).status, 'sent');
});
