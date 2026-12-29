import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, resumeFolder } from './helpers.js';

resumeFolder('ml.docx');

const { db, updateApp } = await load('core/db.js');
const { approve, stopQueued } = await load('drafts/actions.js');
const { draftText } = await load('drafts/draft-text.js');
const { collapseOpenReposts } = await load('drafts/open-reposts.js');
const { refreshDrafts } = await load('drafts/upkeep.js');
const { now } = await load('core/time.js');

const JD = 'We need an ML Engineer with Python, PyTorch, LangChain, RAG, Kubernetes and vector databases for a long project in Austin, TX.';
let n = 0;
/** A waiting nvoids draft, written with the current template. */
function draft(to = `maya${n}@northwind-talent.com`) {
  const id = 3000000 + (++n), t = now();
  db.prepare(`INSERT INTO jobs (id, uid, url, title, jd_text, recruiter_email, status, source, scraped_at, updated_at) VALUES (?, 'u', 'https://example.com', 'ML Engineer', ?, ?, 'pending_approval', 'nvoids', ?, ?)`).run(id, JD, to, t, t);
  const text = draftText(db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(id), { folder: 'ml', name: 'ml' }, { thin: 0 });
  return db.prepare(`INSERT INTO applications (job_id, resume_folder, resume_path, to_email, subject, auto_subject, body, auto_body, status, created_at, updated_at)
                     VALUES (?, 'ml', '/tmp/ml.docx', ?, ?, ?, ?, ?, 'draft', ?, ?)`).run(id, to, text.subject, text.auto_subject, text.body, text.auto_body, t, t).lastInsertRowid;
}
const app = (id) => db.prepare(`SELECT * FROM applications WHERE id = ?`).get(id);
function approveThenStop(id, edits) {
  approve(id, { recipient: app(id).to_email, cc_emails: '', ...edits });
  stopQueued(id);
}

test('restart: a message you edited, approved and stopped is kept', () => {
  const id = draft();
  const body = `${app(id).body}\nMy own line.`;
  approveThenStop(id, { subject: app(id).subject, body });
  refreshDrafts();
  assert.equal(app(id).body, body);
});

test('restart: a subject you edited is kept, while the message still follows the template', () => {
  const id = draft();
  const written = app(id).body;
  approveThenStop(id, { subject: 'My subject' });
  updateApp(id, { body: 'Old wording', auto_body: 'Old wording' });
  refreshDrafts();
  assert.equal(app(id).subject, 'My subject');
  assert.equal(app(id).body, written);
});

test('restart: an untouched draft gets the current wording, and one from before auto_subject is filled in', () => {
  const id = draft();
  const { subject, body } = app(id);
  updateApp(id, { subject: 'Old subject', auto_subject: null, body: 'Old wording', auto_body: 'Old wording' });
  assert.equal(refreshDrafts(), 1);
  assert.deepEqual([app(id).subject, app(id).auto_subject, app(id).body], [subject, subject, body]);
  assert.equal(refreshDrafts(), 0);
});

test('restart: a newer repost never replaces a draft whose subject you edited', () => {
  const edited = draft('sam@calm-staffing.com');
  approveThenStop(edited, { subject: 'My subject' });
  const repost = draft('sam@calm-staffing.com');
  collapseOpenReposts();
  assert.equal(app(edited).status, 'draft');
  assert.equal(app(repost).status, 'skipped');
});
