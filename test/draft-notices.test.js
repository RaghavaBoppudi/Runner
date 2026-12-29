import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

const { db } = await load('core/db.js');
const { now } = await load('core/time.js');
await load('gmail/conversations.js');   // creates the conversations table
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

// ── The summary: one card, the most important thing first ──
const { draftNotices, noticeFacts } = await load('drafts/notices.js');
const { resolveForSend } = await load('drafts/rules.js');
const { fmtLocal } = await load('core/time.js');
const levelOf = (html) => /check__item--(\w+) check__item--lead/.exec(html)?.[1];
const JD = 'Design retrieval services and agent workflows with Python, FastAPI, LangChain, Kubernetes, Terraform, vector databases, evaluation, streaming inference, observability, embeddings, governance, security, product discovery, documentation, mentoring, experimentation, analytics, dashboards, incident response, release planning, stakeholder communication and careful testing across manufacturing sites worldwide.';
function sentEarlier(to, minutes = 1) {
  const [app, job] = draft(to);
  db.prepare(`UPDATE jobs SET jd_text = ? WHERE id = ?`).run(JD, job.id);
  db.prepare(`UPDATE applications SET status = 'sent', sent_at = ? WHERE id = ?`).run(fmtLocal(new Date(Date.now() - minutes * 60_000)), app.id);
}
function waiting(to, jd = JD) {
  const [app, job] = draft(to);
  db.prepare(`UPDATE jobs SET jd_text = ? WHERE id = ?`).run(jd, job.id);
  return [app, { ...job, jd_text: jd }];
}

test('summary: nothing found says it is fine to send', () => {
  const html = draftView(...draft('quiet@calm-staffing.com'));
  assert.equal(levelOf(html), 'ok');
  assert.match(html, /Fine to send/);
});

test('summary: a personal address alone is a note under "Fine to send"', () => {
  const html = draftView(...draft('poster.calm@gmail.com'));
  assert.equal(levelOf(html), 'ok');
  assert.match(html, /data-notice="personal"/);
});

test('summary: the same job to the same address leads with stop, and it really would be held', () => {
  sentEarlier('repeat.calm@gmail.com');
  const [app, job] = waiting('repeat.calm@gmail.com');
  assert.equal(resolveForSend(app, job).kind, 'repost');
  const html = draftView(app, job);
  assert.equal(levelOf(html), 'stop');
  assert.match(html, /You already sent them this job/);
  // Sending it again by choice: past the repost check, the daily limit is what holds it.
  const again = { ...app, override_repost: 1 };
  assert.equal(resolveForSend(again, job).kind, 'same_day');
  assert.match(draftNotices(again, job).find((n) => n.level === 'stop').title, /emailed them today/);
});

test('summary: a blocked recruiter is stopped even though no other notice says so', () => {
  db.prepare(`INSERT INTO vendor_blacklist (term, note, created_at) VALUES ('blocked-calm.com', '', ?)`).run(now());
  const [app, job] = draft('x@blocked-calm.com');
  assert.equal(resolveForSend(app, job).kind, 'blacklist');
  assert.equal(levelOf(draftView(app, job)), 'stop');
});

// ── Which resume went out ──
const leadOf = (html) => /check__item--lead[\s\S]*?check__title">([\s\S]*?)<\/span><span class="check__next/.exec(html)?.[1].replace(/<[^>]+>/g, '');

test('resume: a warning about an earlier email names the file it carried', () => {
  sentEarlier('files.calm@gmail.com');
  assert.match(leadOf(draftView(...waiting('files.calm@gmail.com'))), /You already sent them this job today - ml\.docx$/);
});

test('resume: the same job through another recruiter names the file, even when that email is listed elsewhere', () => {
  const [app, job] = waiting('second@other-calm.com');
  sentEarlier('first@one-calm.com');
  db.prepare(`UPDATE jobs SET jd_hash = 'calm-hash' WHERE id IN (?, (SELECT max(id) FROM jobs))`).run(job.id);
  const notice = draftNotices(app, { ...job, jd_hash: 'calm-hash' }).find((n) => /through another recruiter/.test(n.title));
  assert.deepEqual(notice.resumes, ['ml.docx']);
});

test('resume: a personal address or a posting flag names no file', () => {
  const [app, job] = waiting('nobody.calm@gmail.com', 'Python');
  for (const n of draftNotices({ ...app, flags_json: '["Mentions W2"]' }, job)) assert.equal(n.resumes, undefined, n.key);
});

test('a pasted job already sent to this recruiter says when, using the latest send', () => {
  const to = 'dated@pasted-staffing.com';
  const jd = 'Maintain payroll ledgers, reconcile invoices, prepare quarterly tax filings, audit vendor contracts, forecast budgets, train clerks and present monthly close reports to the finance director in Boise.';
  const DAY = 1440, sentAt = [];
  for (const minutes of [2 * DAY, 1 * DAY - 60]) {
    sentEarlier(to, minutes);
    db.prepare(`UPDATE jobs SET jd_text = ? WHERE id = ?`).run(jd, 700000 + n);
    sentAt.push(new Date(Date.now() - minutes * 60_000));
  }
  const [app, job] = draft(to);
  const posting = { ...job, source: 'nvoids', recruiter_email: to, jd_text: jd };
  // repost off: a job this alike is otherwise explained by the repost notice.
  const notice = draftNotices(app, posting, { ...noticeFacts(app, posting), repost: null }).find((x) => x.key === 'manual');
  assert.equal(notice.title, 'You already sent this job to this recruiter');
  assert.equal(notice.next, `Sent on ${sentAt[1].toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}.`);
});
