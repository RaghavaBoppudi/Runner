import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { load, resumeFolder } from './helpers.js';

resumeFolder('ml.docx', 'gone.docx');

const { db } = await load('core/db.js');
const { now } = await load('core/time.js');
const { approve } = await load('drafts/actions.js');
const { liveRanking } = await load('matching/ranking.js');
const { draftView } = await load('web/components/draft.js');

// A draft matched while gone.docx was in the folder: its saved ranking lists it, and it is the chosen resume.
const ranking = [{ folder: 'gone', name: 'gone', path: join(process.env.RESUMES_DIR, 'gone.docx'), score: 80, matched: [], missing: [] },
  { folder: 'ml', name: 'ml', path: join(process.env.RESUMES_DIR, 'ml.docx'), score: 70, matched: [], missing: [] }];
function draft() {
  const t = now(), id = 930000 + Math.floor(Math.random() * 10000);
  db.prepare(`INSERT INTO jobs (id, uid, url, title, status, source, recruiter_email, company, jd_text, scraped_at, updated_at)
              VALUES (?, 'u', 'https://example.com', 'ML Engineer', 'pending_approval', 'manual', 'maya@northwind-talent.com', 'Northwind', '', ?, ?)`).run(id, t, t);
  return db.prepare(`INSERT INTO applications (job_id, resume_folder, resume_path, ranking_json, to_email, subject, body, auto_body, status, created_at, updated_at)
                     VALUES (?, 'gone', ?, ?, 'maya@northwind-talent.com', 'ML Engineer', 'Hi', 'Hi', 'draft', ?, ?)`)
    .run(id, ranking[0].path, JSON.stringify(ranking), t, t).lastInsertRowid;
}
const app = (id) => db.prepare(`SELECT * FROM applications WHERE id = ?`).get(id);
const job = (a) => db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(a.job_id);

test('deleted resume: kept while the file is there, dropped from saved rankings once it is deleted', () => {
  assert.deepEqual(liveRanking(ranking).map(r => r.folder), ['gone', 'ml']);
  renameSync(join(process.env.RESUMES_DIR, 'gone.docx'), join(process.env.DATA_DIR, 'gone.docx'));
  assert.deepEqual(liveRanking(ranking).map(r => r.folder), ['ml']);
});

test('deleted resume: the Resume menu no longer offers it and says the draft needs another', () => {
  const a = app(draft());
  const html = draftView(a, job(a));
  assert.doesNotMatch(html, /<option value="gone"/);
  assert.match(html, /<option value="ml"/);
  assert.match(html, /<option value="" selected disabled>gone \(deleted from your resume folder/);
});

test('deleted resume: approving with it is refused instead of queuing an email whose attachment is missing', () => {
  const id = draft();
  assert.throws(() => approve(id, { recipient: 'maya@northwind-talent.com', cc_emails: '', resume_folder: '' }), /gone resume isn't in your resume folder/);
  assert.equal(app(id).status, 'draft');
  approve(id, { recipient: 'maya@northwind-talent.com', cc_emails: '', resume_folder: 'ml' });
  assert.equal(app(id).status, 'queued');
  assert.equal(app(id).resume_folder, 'ml');
});
