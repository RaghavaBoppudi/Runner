import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from './helpers.js';

// A library of one resume, in the throwaway data folder.
process.env.RESUMES_DIR = join(process.env.DATA_DIR, 'resumes');
mkdirSync(process.env.RESUMES_DIR, { recursive: true });
copyFileSync(new URL('./fixtures/resume.pdf', import.meta.url), join(process.env.RESUMES_DIR, 'Library_AI.pdf'));

const { db } = await load('core/db.js');
const { now } = await load('core/time.js');
const { config } = await load('core/config.js');
const { setResume, uploadResume } = await load('drafts/resume-choice.js');
const { rematch } = await load('drafts/rematch.js');
const { safeUploadName, UPLOAD_PREFIX } = await load('matching/uploads.js');

let hasUnpdf = true;
try { await import('unpdf'); } catch { hasUnpdf = false; }
const pdf = readFileSync(new URL('./fixtures/resume.pdf', import.meta.url));
const JD = 'Senior ML Engineer\nRequired: Python, PyTorch, machine learning, MLOps, AWS, Docker, Kubernetes.';

let n = 0;
function draft(to = 'maya@northwind-talent.com') {
  const id = 910000 + (++n), t = now();
  db.prepare(`INSERT INTO jobs (id, uid, url, title, jd_text, status, source, scraped_at, updated_at) VALUES (?, ?, 'https://example.com', 'Senior ML Engineer', ?, 'drafted', 'manual', ?, ?)`).run(id, `u${id}`, JD, t, t);
  return db.prepare(`INSERT INTO applications (job_id, resume_folder, resume_path, ranking_json, to_email, subject, body, auto_body, status, created_at, updated_at)
                     VALUES (?, 'Library_AI', '/tmp/Library_AI.docx', ?, ?, 'ML Engineer - Jane Doe', 'Hi,\n\nAuto.', 'Hi,\n\nAuto.', 'draft', ?, ?)`)
    .run(id, JSON.stringify([{ folder: 'Library_AI', name: 'Library_AI', path: '/tmp/Library_AI.docx', score: 70, matched: [], missing: [] }]), to, t, t).lastInsertRowid;
}
const app = (id) => db.prepare(`SELECT * FROM applications WHERE id = ?`).get(id);
const ranking = (id) => JSON.parse(app(id).ranking_json);

test('upload names: only .docx/.pdf, no path parts, odd characters replaced', () => {
  assert.equal(safeUploadName('../../etc/My Resume (v2).PDF'), 'My Resume _v2_.pdf');
  assert.equal(safeUploadName('C:\\Users\\me\\AI_ML.docx'), 'AI_ML.docx');
  assert.throws(() => safeUploadName('resume.exe'), /\.docx or \.pdf/);
  assert.throws(() => safeUploadName('resume'), /\.docx or \.pdf/);
});

test('upload: saved for this email only, scored against its job, added to the menu and picked', { skip: !hasUnpdf && 'run npm install first' }, async () => {
  const id = draft();
  const reply = await uploadResume(id, 'Tailored ML.pdf', pdf);
  assert.equal(reply.picked, true);
  assert.equal(reply.folder, `${UPLOAD_PREFIX}Tailored ML.pdf`);
  const a = app(id);
  assert.equal(a.resume_folder, reply.folder);
  assert.equal(a.resume_path, join(config.dataDir, 'uploads', String(id), 'Tailored ML.pdf'));
  assert.ok(existsSync(a.resume_path));
  assert.equal(a.match_score, reply.score);
  const r = ranking(id);
  assert.equal(r[0].folder, 'Library_AI', 'library resumes keep their place; the upload goes after them');
  const up = r.find((x) => x.uploaded);
  assert.ok(up && up.matched.length > 0, 'the uploaded resume is scored on its skills');

  // Uploading the same name again replaces it rather than adding a second entry.
  await uploadResume(id, 'Tailored ML.pdf', pdf);
  assert.equal(ranking(id).filter((x) => x.uploaded).length, 1);

  // You can switch back to a library resume and to the upload again.
  setResume(id, 'Library_AI');
  assert.equal(app(id).resume_folder, 'Library_AI');
  setResume(id, reply.folder);
  assert.equal(app(id).resume_folder, reply.folder);
  assert.equal(app(id).resume_path, join(config.dataDir, 'uploads', String(id), 'Tailored ML.pdf'));
});

test('upload: refused when empty or for an email that already went out', { skip: !hasUnpdf && 'run npm install first' }, async () => {
  const id = draft();
  await assert.rejects(uploadResume(id, 'x.pdf', Buffer.alloc(0)), /empty/);
  db.prepare(`UPDATE applications SET status = 'sent' WHERE id = ?`).run(id);
  await assert.rejects(uploadResume(id, 'x.pdf', pdf), /Can't change the resume/);
});

test('upload: another email cannot pick this email\'s upload', { skip: !hasUnpdf && 'run npm install first' }, async () => {
  const a = draft(), b = draft();
  const { folder } = await uploadResume(a, 'Mine.pdf', pdf);
  assert.throws(() => setResume(b, folder), /belongs to another email/);
});

test('upload: a resume lock wins; the upload is scored but not picked', { skip: !hasUnpdf && 'run npm install first' }, async () => {
  const id = draft('lee@locked-vendor.com');
  const t = now();
  db.prepare(`INSERT INTO vendor_locks (domain, local, resume_folder, reason, created_at, updated_at) VALUES ('locked-vendor.com', '', 'Library_AI', 'test', ?, ?)`).run(t, t);
  const reply = await uploadResume(id, 'Other.pdf', pdf);
  assert.equal(reply.picked, false);
  assert.equal(reply.locked, 'Library_AI');
  assert.equal(app(id).resume_folder, 'Library_AI');
  assert.ok(ranking(id).some((x) => x.uploaded));
});

test('re-match keeps an uploaded resume you picked and refreshes its score', { skip: !hasUnpdf && 'run npm install first' }, async () => {
  const id = draft();
  const { folder } = await uploadResume(id, 'Keep.pdf', pdf);
  const result = await rematch(id);
  assert.equal(result.changed, false);
  assert.equal(app(id).resume_folder, folder);
  const r = ranking(id);
  assert.equal(r[0].folder, 'Library_AI');
  assert.ok(r.some((x) => x.folder === folder && x.uploaded), 'the upload stays in the menu');
});

test('re-match of an email on a library resume still moves to the best one, keeping uploads in the menu', { skip: !hasUnpdf && 'run npm install first' }, async () => {
  const id = draft();
  const { folder } = await uploadResume(id, 'Extra.pdf', pdf);
  setResume(id, 'Library_AI');
  await rematch(id);
  assert.equal(app(id).resume_folder, 'Library_AI');
  assert.ok(ranking(id).some((x) => x.folder === folder));
});

test('re-match of an edited email whose resume was deleted from the folder attaches the best one and keeps your text', async () => {
  const id = draft();
  db.prepare(`UPDATE applications SET resume_folder = 'Deleted_Old', resume_path = '/tmp/Deleted_Old.docx', body = 'Hi,\n\nMy own words.' WHERE id = ?`).run(id);
  const result = await rematch(id);
  assert.equal(result.changed, true);
  assert.equal(app(id).resume_folder, 'Library_AI');
  assert.equal(app(id).body, 'Hi,\n\nMy own words.');
  assert.ok(!JSON.parse(app(id).ranking_json).some(r => r.folder === 'Deleted_Old'));
});
