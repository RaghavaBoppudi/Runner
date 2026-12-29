// "Same job again" (Settings): how long an earlier email for the same job warns you, on the paste sheet and at send time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, resumeFolder } from './helpers.js';

resumeFolder('ml.docx');
const { config } = await load('core/config.js');
const { db } = await load('core/db.js');
const { fmtLocal, now } = await load('core/time.js');
await load('gmail/recruiter-audit.js');   // makes recruiter_contacts, and the conversations tables
const { resolveForSend } = await load('drafts/rules.js');
const { previewManualJob } = await load('sources/manual.js');
const { jdHash } = await load('text/posting.js');

const JD = `Role: GenAI Engineer. Location: Austin, TX. Build conversational assistants with Python, LangChain, retrieval pipelines,
vector databases, prompt evaluation, model monitoring, Kubernetes deployments, streaming ingestion, guardrails, observability dashboards,
agent orchestration, document parsing, search relevance tuning, stakeholder demos, mentoring juniors, and careful technical writing.`;
const at = (daysBack, hour) => { const d = new Date(); d.setDate(d.getDate() - daysBack); d.setHours(hour, 0, 0, 0); return fmtLocal(d); };

let n = 0;
function email(status, when, to = `lee${n}@vendor${n}.example`) {
  const id = 900000 + (++n);
  db.prepare(`INSERT INTO jobs (id, uid, url, title, recruiter_email, jd_text, jd_hash, status, source, scraped_at, updated_at) VALUES (?, 'u', '', 'GenAI Engineer', ?, ?, ?, 'drafted', 'manual', ?, ?)`)
    .run(id, to, JD, jdHash(`${JD}${id}`), when, when);
  const app = db.prepare(`INSERT INTO applications (job_id, resume_folder, resume_path, to_email, subject, body, auto_body, status, sent_at, created_at, updated_at)
                          VALUES (?, 'ml', '/tmp/ml.docx', ?, 'GenAI Engineer', 'Hi,', 'Hi,', ?, ?, ?, ?)`).run(id, to, status, status === 'sent' ? when : null, when, when).lastInsertRowid;
  return { to, app: db.prepare(`SELECT * FROM applications WHERE id = ?`).get(app), job: db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(id) };
}
const pasteWarns = (to) => Boolean(previewManualJob({ jd_text: JD, to_email: to }).duplicate);
const sendHolds = (to) => { const { app, job } = email('queued', now(), to); return resolveForSend(app, job).kind === 'repost'; };

for (const [days, back, hour, warns] of [[1, 1, 0, true], [1, 2, 23, false], [1, 12, 10, false], [2, 2, 0, true], [2, 3, 23, false]]) {
  test(`same job again, ${days} set: an email from ${back} days ago ${warns ? 'warns' : 'does not warn'}, pasting and sending`, () => {
    config.duplicateWindowDays = days;
    const { to } = email('sent', at(back, hour));
    assert.equal(pasteWarns(to), warns);
    assert.equal(sendHolds(to), warns);
  });
}

test('same job again: pasting the identical text follows the same window', () => {
  config.duplicateWindowDays = 1;
  const { job } = email('sent', at(12, 10));
  db.prepare(`UPDATE jobs SET jd_hash = ? WHERE id = ?`).run(jdHash(JD), job.id);
  assert.equal(pasteWarns('someone@else.example'), false);
  db.prepare(`UPDATE applications SET sent_at = ? WHERE job_id = ?`).run(at(1, 10), job.id);
  assert.equal(pasteWarns('someone@else.example'), true);
  db.prepare(`UPDATE jobs SET jd_hash = '' WHERE id = ?`).run(job.id);
});

test('same job again: one still waiting in the Queue warns however old; one skipped long ago does not', () => {
  assert.equal(pasteWarns(email('draft', at(12, 10)).to), true);
  assert.equal(pasteWarns(email('skipped', at(12, 10)).to), false);
});
