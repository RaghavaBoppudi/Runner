import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

const { db } = await load('core/db.js');
const { now, fmtLocal } = await load('core/time.js');
const { resolveForSend } = await load('drafts/rules.js');

// One recruiter address per test; a free-mail domain so the vendor-company checks stay out of the way.
let n = 0;
const titles = ['ML Engineer', 'Data Platform Lead', 'LLM Architect', 'Vision Scientist', 'Agent Developer', 'MLOps Specialist', 'NLP Researcher', 'Search Ranker', 'Speech Engineer'];
function email(to, status, sentAt, i) {
  const id = 800000 + (++n), t = now();
  const title = titles[i % titles.length];
  db.prepare(`INSERT INTO jobs (id, uid, url, title, jd_text, status, source, scraped_at, updated_at) VALUES (?, 'u', 'https://example.com', ?, ?, 'queued', 'manual', ?, ?)`)
    .run(id, title, `${title} role ${id} ${'x'.repeat(i * 7)} unique text ${Math.random()}`, t, t);
  const appId = db.prepare(`INSERT INTO applications (job_id, resume_folder, resume_path, to_email, subject, body, auto_body, status, sent_at, created_at, updated_at)
                            VALUES (?, 'ml', '/tmp/ml.docx', ?, ?, 'Hi,', 'Hi,', ?, ?, ?, ?)`).run(id, to, `${title} - Jane Doe`, status, sentAt, t, t).lastInsertRowid;
  return { app: db.prepare(`SELECT * FROM applications WHERE id = ?`).get(appId), job: db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(id) };
}
const earlierToday = () => fmtLocal(new Date(Date.now() - 60_000));

test('limits: the first email of the day to an address goes out', () => {
  const { app, job } = email('first.day@gmail.com', 'queued', null, 0);
  assert.equal(resolveForSend(app, job).action, 'send');
});

test('limits: a second email the same day is held, whatever the resume', () => {
  email('second.day@gmail.com', 'sent', earlierToday(), 1);
  const { app, job } = email('second.day@gmail.com', 'queued', null, 2);
  const r = resolveForSend(app, job);
  assert.equal(r.action, 'hold');
  assert.equal(r.kind, 'same_day');
});

test('limits: Send Anyway lets the second email of the day through', () => {
  email('anyway.day@gmail.com', 'sent', earlierToday(), 3);
  const { app, job } = email('anyway.day@gmail.com', 'queued', null, 4);
  assert.equal(resolveForSend({ ...app, override_same_day: 1 }, job).action, 'send');
});

test('limits: 7 this week holds an eighth until Monday, even with Send Anyway', () => {
  for (let i = 0; i < 7; i++) email('full.week@gmail.com', 'sent', earlierToday(), i);
  const { app, job } = email('full.week@gmail.com', 'queued', null, 8);
  const r = resolveForSend({ ...app, override_same_day: 1 }, job);
  assert.equal(r.action, 'hold');
  assert.equal(r.kind, 'weekly_cap');
});

const { draftNotices } = await load('drafts/notices.js');

test('notices: a personal Gmail address gets the profile-marketing warning first', () => {
  const { app, job } = email('poster@gmail.com', 'draft', null, 5);
  const boxes = draftNotices(app, job);
  assert.equal(boxes[0].key, 'personal');
  assert.match(boxes[0].title, /profile marketing/);
});

test('notices: a company address gets no profile-marketing warning', () => {
  const { app, job } = email('maya@northwind-talent.com', 'draft', null, 6);
  assert.ok(!draftNotices(app, job).some(b => b.key === 'personal'));
});
