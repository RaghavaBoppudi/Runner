// Which resume a draft goes out with: picking one from your folder, or uploading one for this email only.
import { existsSync } from 'node:fs';
import { getApp, logEvent, updateApp } from '../core/db.js';
import { buildDraft } from '../mail/compose.js';
import { rankingEntry, rankingOf } from '../matching/ranking.js';
import { listResumeFiles } from '../matching/resume-library.js';
import { isUploadId, scoreUploadedResume } from '../matching/uploads.js';
import { lockFor, lockLabel } from '../recruiters/locks.js';
import { draftById, jobOf } from './open-draft.js';
import { isOpen, whereIs } from './status.js';

// A resume this email can use: one in your resume folder, or one you uploaded for this email (kept in its ranking).
export function resumeFileFor(app, folder) {
  if (isUploadId(folder)) {
    const up = rankingOf(app).find(r => r.uploaded && r.folder === String(folder));
    if (!up) throw new Error('That uploaded resume belongs to another email. Upload it again on this one.');
    if (!existsSync(up.path)) throw new Error(`The uploaded file ${up.name} is missing from ${up.path}. Upload it again.`);
    return { folder: up.folder, path: up.path };
  }
  const file = listResumeFiles().find(f => f.folder === String(folder));
  if (!file) throw new Error(`The ${folder} resume isn't in your resume folder any more.`);
  return file;
}

function assertOpen(app) {
  if (!isOpen(app.status)) throw new Error(`Can't change the resume: this email is ${whereIs(app.status)}.`);
}

// Switch a draft to another resume folder. Rewrites the text unless you've edited it.
export function switchResume(app, folder) {
  const file = resumeFileFor(app, folder);
  if (file.folder === app.resume_folder) return app;
  const entry = rankingEntry(app, file.folder);
  const fields = { resume_folder: file.folder, resume_path: file.path, match_score: entry.score ?? null };
  if (app.body === app.auto_body) {
    const d = buildDraft(jobOf(app), entry, { thin: Boolean(app.thin) });
    fields.body = d.body; fields.auto_body = d.body;
  }
  updateApp(app.id, fields);
  return getApp(app.id);
}

// Picking a resume in the Queue saves it at once, so a reload or another device shows the same choice. Same rules as
// approving with it: only Ready / Needs attention / failed emails, and never against a resume lock. Unedited text is
// rewritten for the new resume (switchResume), matching what the page already shows.
export function setResume(id, folder) {
  const app = draftById(id);
  assertOpen(app);
  const lock = lockFor(app.to_email);
  if (lock && String(folder) !== lock.resume_folder) throw new Error(`${lockLabel(lock)} is locked to the ${lock.resume_folder} resume (Settings → Resumes).`);
  const before = app.resume_folder, after = switchResume(app, folder);
  if (after.resume_folder !== before) logEvent('info', 'resume_picked', app.job_id, `Resume folder ${before} → ${after.resume_folder} (picked in Drafts)`);
}

// Upload a resume for this one email: it is saved under DATA_DIR/uploads/<email id>/, scored against this job only,
// added to the Resume menu (below the library resumes) and picked, unless a resume lock says otherwise. Uploading a
// file with the same name again replaces it. Returns the new entry's score.
export async function uploadResume(id, fileName, bytes) {
  const app = draftById(id);
  assertOpen(app);
  const job = jobOf(app);
  const entry = await scoreUploadedResume({ appId: app.id, fileName, bytes, jdText: job.jd_text || job.title, title: job.title });
  const current = draftById(id);   // scoring takes a moment: start from the email as it is now
  const ranked = rankingOf(current).filter(r => r.folder !== entry.folder);
  updateApp(current.id, { ranking_json: JSON.stringify([...ranked, entry]) });
  logEvent('info', 'resume_uploaded', app.job_id, `Uploaded ${entry.name} for this email: ${entry.score}% match`, { path: entry.path });
  const lock = lockFor(current.to_email);
  if (lock) return { folder: entry.folder, score: entry.score, picked: false, locked: lock.resume_folder };
  if (isOpen(current.status)) {
    // Same folder (an upload replaced) still needs the new score and text: clear the pick so switchResume applies it.
    const fresh = getApp(current.id);
    const base = fresh.resume_folder === entry.folder ? { ...fresh, resume_folder: '' } : fresh;
    switchResume(base, entry.folder);
    logEvent('info', 'resume_picked', app.job_id, `Resume folder ${fresh.resume_folder} → ${entry.folder} (uploaded)`);
  }
  return { folder: entry.folder, score: entry.score, picked: true };
}
