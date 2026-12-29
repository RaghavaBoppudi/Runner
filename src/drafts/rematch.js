// Scoring drafts again against the resumes in your folder now: one at a time, or many in the background.
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../core/config.js';
import { db, getApp, getState, logEvent, setState, updateApp } from '../core/db.js';
import { shownDraftsSql } from '../core/listing-window.js';
import { rankResumes } from '../matching/rank.js';
import { rankingOf } from '../matching/ranking.js';
import { isUploadId, scoreUploadAt } from '../matching/uploads.js';
import { lockFor } from '../recruiters/locks.js';
import { bodyEdited, rewrittenText } from './draft-text.js';
import { draftById, jobOf } from './open-draft.js';
import { whereIs } from './status.js';

/** The resumes you uploaded for this email, scored again; one that can't be read keeps its old score. */
async function scoreUploads(app, job) {
  const uploads = [];
  for (const up of rankingOf(app).filter(r => r.uploaded)) {
    if (!existsSync(up.path)) continue;
    try { uploads.push(await scoreUploadAt(up.path, job.jd_text || job.title, job.title)); }
    catch (e) { logEvent('warn', 'rematch_upload_failed', app.job_id, `Could not re-score uploaded ${up.name}: ${e.message}`); uploads.push(up); }
  }
  return uploads;
}

// Score a draft again against every resume currently in the folders (new resumes, the current matcher).
// Unedited text: switch to the best resume and rewrite the text for it. Edited text: keep your text and
// your resume, only refresh the scores in the dropdown. A vendor lock still decides the resume.
export async function rematch(id) {
  const app = draftById(id);
  if (!['draft', 'failed'].includes(app.status)) throw new Error(`Can't re-match: this email is ${whereIs(app.status)}.`);
  const job = jobOf(app);
  const { ranked, method, jdSkills } = await rankResumes(job.jd_text || job.title, job.title);
  if (!ranked.length) throw new Error('No resumes found in your resume folder.');
  // Resumes you uploaded for this email are scored again too and stay in the menu, after the library ones.
  const uploads = await scoreUploads(app, job);
  const lock = lockFor(app.to_email);
  const best = (lock && ranked.find(r => r.folder === lock.resume_folder)) || ranked[0];
  if (lock && best !== ranked[0]) best.why = `vendor locked to folder ${lock.resume_folder}`;
  const ordered = [best, ...ranked.filter(r => r !== best), ...uploads];
  // Scoring takes a moment (longer with the embedding model). If you approved, skipped or edited the draft meanwhile,
  // its new state wins: an approved email must go out with the resume you approved, not one a background re-match
  // (Sync Resumes, bulk Re-match) picked a second later.
  const current = getApp(app.id);
  if (!current || ['status', 'updated_at', 'resume_folder', 'body'].some((field) => current[field] !== app[field])) {
    return { changed: false, folder: current?.resume_folder ?? app.resume_folder, edited: false };
  }
  const edited = bodyEdited(app);
  // An uploaded resume you picked is a deliberate choice, like edited text: keep it, refresh only its score.
  const keepUpload = isUploadId(app.resume_folder) && uploads.some(r => r.folder === app.resume_folder) && !(lock && lock.resume_folder !== app.resume_folder);
  const fields = { ranking_json: JSON.stringify(ordered), match_method: method, thin: jdSkills.length < config.minJdSkills ? 1 : 0 };
  if (keepUpload) {
    const mine = uploads.find(r => r.folder === app.resume_folder);
    fields.match_score = mine.score;
    if (!edited) Object.assign(fields, rewrittenText(app, job, mine, fields));
    updateApp(app.id, fields);
    logEvent('info', 'rematched', app.job_id, `Re-matched scores; kept your uploaded resume ${mine.name} (${mine.score}%; best in your folder: ${best.folder}, ${best.score}%)`);
    return { changed: false, folder: app.resume_folder, edited };
  }
  const useBest = { resume_folder: best.folder, resume_path: best.path, match_score: best.score };
  if (!edited) {
    Object.assign(fields, useBest, rewrittenText(app, job, best, fields));
  } else if (!isUploadId(app.resume_folder) && !ranked.some(r => r.folder === app.resume_folder)) {
    // Your text stays, but its resume was deleted from the folder: attach the best one instead of a missing file.
    Object.assign(fields, useBest);
  } else {
    fields.match_score = ordered.find(r => r.folder === app.resume_folder)?.score ?? app.match_score;
  }
  updateApp(app.id, fields);
  const changed = fields.resume_folder !== undefined && best.folder !== app.resume_folder;
  let message = `Re-matched: resume folder ${app.resume_folder} → ${best.folder} (${best.score}%, ${best.why})`;
  if (edited) message = changed
    ? `Re-matched scores; kept your edited text, resume folder ${app.resume_folder} is gone from your folder → ${best.folder} (${best.score}%)`
    : `Re-matched scores; kept your edited text and resume folder ${app.resume_folder} (best now: folder ${best.folder}, ${best.score}%)`;
  logEvent('info', 'rematched', app.job_id, message);
  return { changed, folder: fields.resume_folder ?? app.resume_folder, edited };
}

// Re-match drafts one at a time in the background (all of them, or the ones you ticked). Progress is kept
// in state so the dashboard can show it, and Stop ends the run after the draft in hand. "Running" is
// answered from memory, never from the saved progress, so a restart in the middle of a run cannot leave
// the dashboard re-matching forever.
let rematchRunning = false;
let rematchStopRequested = false;
const saveProgress = (p) => setState('rematch_progress', JSON.stringify(p));
const savedProgress = () => JSON.parse(getState('rematch_progress', '{}') || '{}');

export function rematchStatus() {
  return { done: 0, total: 0, changed: 0, ...savedProgress(), running: rematchRunning, stopping: rematchRunning && rematchStopRequested };
}

export function rematchSome(ids) {
  if (rematchRunning) throw new Error('A re-match is already running');
  rematchRunning = true;
  rematchStopRequested = false;
  saveProgress({ done: 0, total: ids.length, changed: 0, running: true });
  (async () => {
    let done = 0, changed = 0, stopped = false;
    try {
      for (const id of ids) {
        if (rematchStopRequested) { stopped = true; break; }
        try { if ((await rematch(id)).changed) changed++; } catch (e) { logEvent('warn', 'rematch_failed', null, `Draft ${id}: ${e.message}`); }
        done++;
        saveProgress({ done, total: ids.length, changed, running: true });
        await sleep(40);   // a turn for the dashboard between drafts
      }
    } finally {
      rematchRunning = false;
      saveProgress({ done, total: ids.length, changed, running: false, stopped });
      logEvent('info', stopped ? 'rematch_stopped' : 'rematched_all', null, stopped
        ? `Re-match stopped by you after ${done} of ${ids.length} draft(s); ${changed} switched to a better resume`
        : `Re-matched ${done} draft(s); ${changed} switched to a better resume`);
    }
  })();
  return { total: ids.length };
}

// Every draft waiting on you that a re-match can change (Ready and failed). Recent listings only leaves out the drafts
// it hides in the Queue (scraped postings older than its window): re-matching drafts you can't see made a rescan slow.
export function rematchAll() {
  const shown = shownDraftsSql();
  const ids = db.prepare(`SELECT a.id FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status IN ('draft','failed')
                          AND ${shown.sql} ORDER BY a.job_id DESC`).all(...shown.params).map(r => r.id);
  return rematchSome(ids);
}

export function stopRematch() {
  if (!rematchRunning) throw new Error('No re-match is running');
  rematchStopRequested = true;
}

// A restart in the middle of a run leaves "running" in the saved progress; clear it at startup.
export function clearStaleRematch() {
  const saved = savedProgress();
  if (saved.running) saveProgress({ ...saved, running: false, stopped: true });
}
