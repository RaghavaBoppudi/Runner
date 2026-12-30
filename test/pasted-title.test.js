// The role a pasted posting is titled with, which is also what its subject and message say.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

const { titleOf } = await load('text/role.js');
const { db } = await load('core/db.js');
const { now } = await load('core/time.js');
const { draftText } = await load('drafts/draft-text.js');
const { refreshDrafts, renameMisread } = await load('drafts/upkeep.js');

const FROM = 'From:\nMaya Rao,\nNorthwind\nmaya@northwind-talent.com\nReply to:   maya@northwind-talent.com\n\n\n\n';

test('the sender\'s lines copied above a posting are never its title', () => {
  assert.equal(titleOf(`${FROM}Lead AI & ML Engineer – Microsoft Fabric & Agentic AI \n\nLocation: Seattle/Bellevue\n\nMust have: consulting`), 'Lead AI & ML Engineer');
  assert.equal(titleOf(`${FROM.slice(1)}Hi,\n\nPosition: Agentic AI SME\nType: Contract`), 'Agentic AI SME');
  assert.equal(titleOf('From: Maya <maya@northwind-talent.com>\nDate: Mon, Dec 28, 2026\nSubject: c2c\nTo:\n\nRole: Senior Azure AI Engineer\nLocation: Ewing, NJ'), 'Senior Azure AI Engineer');
});

test('without a headline, the role comes from a sentence, then from the kind of job', () => {
  assert.equal(titleOf(`${FROM}Hi, our client is currently hiring for a Lead AI Developer\n\nLocation: Remote\n\nIf interested, please provide the following info:`), 'Lead AI Developer');
  assert.equal(titleOf(`${FROM}Experience with generative AI platforms.\nGPU operations and performance tuning.`), 'AI/ML Engineer');
});

test('an ordinary posting still reads as before', () => {
  assert.equal(titleOf('Job Title: Senior AI Engineer\nLocation: Dallas, TX'), 'Senior AI Engineer');
  assert.equal(titleOf('ML Engineer\nAustin, TX\nPython and PyTorch'), 'ML Engineer');
});

let n = 0;
function pasted(title, jd) {
  const id = 1000 + (++n), t = now();
  db.prepare(`INSERT INTO jobs (id, uid, url, title, jd_text, recruiter_email, status, source, scraped_at, updated_at) VALUES (?, 'manual', ?, ?, ?, 'maya@northwind-talent.com', 'pending_approval', 'manual', ?, ?)`).run(id, `manual:${id}`, title, jd, t, t);
  const text = draftText({ id, title, jd_text: 'none' }, { folder: 'ml', name: 'ml' }, { thin: 0 });
  db.prepare(`INSERT INTO applications (job_id, resume_folder, resume_path, to_email, subject, auto_subject, body, auto_body, status, created_at, updated_at)
              VALUES (?, 'ml', '/tmp/ml.docx', 'maya@northwind-talent.com', ?, ?, ?, ?, 'draft', ?, ?)`).run(id, text.subject, text.auto_subject, text.body, text.auto_body, t, t);
  return id;
}
const titled = (id) => db.prepare(`SELECT j.title, a.subject, a.body FROM jobs j JOIN applications a ON a.job_id = j.id WHERE j.id = ?`).get(id);

test('restart: a waiting draft titled "From" gets its role, in the subject and the message too', () => {
  const id = pasted('From', `${FROM}Lead AI & ML Engineer – Microsoft Fabric & Agentic AI \n\nLocation: Seattle/Bellevue`);
  assert.match(titled(id).subject, /^From/);
  assert.equal(renameMisread(), 1);
  refreshDrafts();
  assert.equal(titled(id).title, 'Lead AI & ML Engineer');
  assert.match(titled(id).subject, /^Lead AI & ML Engineer/);
  assert.match(titled(id).body, /for a Lead AI & ML Engineer and/);
  assert.equal(renameMisread(), 0);
});

test('restart: a title you typed is kept', () => {
  const id = pasted('Prompt Wizard', `${FROM}ML Engineer\nLocation: Austin, TX`);
  renameMisread();
  assert.equal(titled(id).title, 'Prompt Wizard');
});
