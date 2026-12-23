// The JSON API the dashboard's scripts call. Every POST passes the guard (guard.js) first. Handlers wrapped in
// handle() answer { ok: true, ...result } or { ok: false, error }.
import express, { Router } from 'express';
import { config } from '../../core/config.js';
import { getApp, getJob, logEvent, setDryRun } from '../../core/db.js';
import { openInFirefox } from '../../core/mac.js';
import { applyUpdate, checkForUpdate } from '../../core/updates.js';
import { approve, resolveHold, skip, stopQueued, unskip } from '../../drafts/actions.js';
import { rematch, rematchAll, rematchSome, rematchStatus, stopRematch } from '../../drafts/rematch.js';
import { setResume, uploadResume } from '../../drafts/resume-choice.js';
import { isOpen } from '../../drafts/rules.js';
import { rescanRecruiters } from '../../gmail/recruiter-audit.js';
import { rescanSubmissions } from '../../gmail/submissions/scanner.js';
import { setSubmissionClient } from '../../gmail/submissions/store.js';
import { sweepNow } from '../../gmail/told/scanner.js';
import { setToldManually } from '../../gmail/told/store.js';
import { setSendingPaused } from '../../mail/mailer.js';
import { sendTestToSelf, verifyEmail } from '../../mail/send.js';
import { listResumeFiles } from '../../matching/resume-library.js';
import { UPLOAD_MAX_BYTES } from '../../matching/uploads.js';
import { addBlacklist, removeBlacklist } from '../../recruiters/blocked.js';
import { removeLock, setLock } from '../../recruiters/locks.js';
import { setTypedPhone } from '../../recruiters/phones.js';
import { setVendorStatus } from '../../recruiters/status.js';
import { markDice, openDiceJob, resyncDiceMatches, revealDiceResume } from '../../sources/dice/apply.js';
import { pollDice } from '../../sources/dice/watcher.js';
import { addManualJob, previewManualJob } from '../../sources/manual.js';
import { applyAnyway, pollOnce, startBackfill } from '../../sources/pipeline.js';
import { draftView, queuedView } from '../components/draft.js';
import { emailView } from '../components/email.js';
import { notFound } from '../layout.js';
import { boardLink } from '../pages/boards.js';
import { freshItems } from '../pages/queue.js';
import { saveSettingsForm, setWatcherPaused } from '../settings-form.js';

/** Wrap a handler: its return value (an object or nothing) is the answer; a thrown error becomes { ok: false }. */
const handle = (fn) => async (req, res) => {
  try {
    const result = await fn(req);
    res.json({ ok: true, ...(result && typeof result === 'object' ? result : {}) });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  }
};
const body = (req) => req.body ?? {};
const text = (v) => String(v ?? '');
const on = (req) => Boolean(req.body?.on);

export const apiRoutes = Router();

// ── Reads ───────────────────────────────────────────────────────────────────

// An email loaded into a page: a draft or queued email in the Queue, a sent one in Sent (view=sent).
apiRoutes.get('/api/card/:id', (req, res) => {
  const app = getApp(req.params.id);
  if (!app) return res.json({ ok: false, html: notFound('This email no longer exists.') });
  const job = getJob(app.job_id);
  const html = isOpen(app.status) ? draftView(app, job)
    : app.status === 'queued' && req.query.view !== 'sent' ? queuedView(app, job) : emailView(app, job);
  res.json({ ok: true, html });
});
// Where an email stands now: the Queue checks one you just approved, so a hold or failure is shown, not missed.
apiRoutes.get('/api/status/:id', (req, res) => {
  const app = getApp(req.params.id);
  if (!app) return res.json({ ok: false, error: 'Not found' });
  res.json({ ok: true, id: app.id, status: app.status, hold_kind: app.hold_kind, hold_reason: app.hold_reason, error: app.error, title: getJob(app.job_id)?.title ?? '', to_email: app.to_email });
});
apiRoutes.get('/api/resumes', (_req, res) => res.json({ resumes: listResumeFiles().map((r) => ({ folder: r.folder, name: r.name })) }));
apiRoutes.get('/api/fresh', (req, res) => res.json({ ok: true, items: freshItems(Number(req.query.after) || 0) }));
apiRoutes.get('/api/rematch-progress', (_req, res) => res.json(rematchStatus()));

// ── Sources ─────────────────────────────────────────────────────────────────

// Refresh: checks nvoids and Dice together for new postings. It never re-matches what is already waiting.
apiRoutes.post('/api/poll', handle(async () => {
  const [nvoids, dice] = await Promise.all([
    pollOnce({ force: true }),
    config.diceWatch ? pollDice({ force: true }) : Promise.resolve({ off: true }),
  ]);
  return { nvoids, dice };
}));
// Rescan resumes: the only thing that re-matches every waiting draft (in the background, with progress and Stop)
// and every Apply on Dice / Low resume fit posting against the resume folder as it is now.
apiRoutes.post('/api/rescan-resumes', handle(async () => {
  const n = listResumeFiles().length;
  if (!n) throw new Error('No resumes found in your resume folder.');
  const rematched = rematchAll();   // throws "already running" if one is
  return { resumes: n, ...rematched, dice: await resyncDiceMatches() };
}));
// Board searches open in Firefox; only a fixed board search can be opened, by its index.
apiRoutes.post('/api/open-board', handle(async (req) => {
  const url = boardLink(Number(req.body?.i));
  if (!url) throw new Error('Unknown board search');
  await openInFirefox(url);
}));
// Apply on Dice: open the job in Firefox, show the picked resume in Finder, mark applied / skip / undo.
apiRoutes.post('/api/dice/:id/:what', handle(async (req) => {
  const { id, what } = req.params;
  if (what === 'open') return openDiceJob(id);
  if (what === 'resume') return revealDiceResume(id);
  if (!['applied', 'skip', 'undo'].includes(what)) throw new Error('Unknown action');
  markDice(id, what);
}));
apiRoutes.post('/api/manual', handle((req) => addManualJob(body(req))));
apiRoutes.post('/api/manual/preview', handle((req) => previewManualJob(body(req))));
apiRoutes.post('/api/apply-anyway/:id', handle((req) => applyAnyway(req.params.id)));

// ── Drafts ──────────────────────────────────────────────────────────────────

apiRoutes.post('/api/approve/:id', handle((req) => { approve(req.params.id, body(req)); }));
apiRoutes.post('/api/skip/:id', handle((req) => { skip(req.params.id); }));
apiRoutes.post('/api/unskip/:id', handle((req) => { unskip(req.params.id); }));
apiRoutes.post('/api/stop/:id', handle((req) => { stopQueued(req.params.id); }));
apiRoutes.post('/api/rematch/:id', handle((req) => rematch(req.params.id)));
apiRoutes.post('/api/resume/:id', handle((req) => { setResume(req.params.id, text(req.body?.resume_folder)); }));
// The file itself is the request body (any content type, read as bytes); its name comes in X-Filename, URI-encoded.
const rawResume = express.raw({ type: () => true, limit: UPLOAD_MAX_BYTES });
apiRoutes.post('/api/resume-upload/:id', (req, res, next) => rawResume(req, res, (e) => {
  if (e) return res.json({ ok: false, error: e.type === 'entity.too.large' ? `That file is over ${UPLOAD_MAX_BYTES / 1024 / 1024} MB.` : e.message });
  next();
}), handle(async (req) => {
  let name;
  try { name = decodeURIComponent(text(req.headers['x-filename'])); } catch { throw new Error('Bad file name.'); }
  return uploadResume(req.params.id, name, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
}));
apiRoutes.post('/api/hold/:id', handle((req) => {
  resolveHold(req.params.id, text(req.body?.decision), req.body?.resume_folder ? text(req.body.resume_folder) : undefined);
}));
apiRoutes.post('/api/rematch-stop', handle(() => { stopRematch(); }));
apiRoutes.post('/api/bulk', handle(async (req) => {
  const ids = (req.body?.ids ?? []).map(Number).filter(Boolean).slice(0, 500);
  const what = text(req.body?.action);
  if (what === 'rematch') return rematchSome(ids);   // runs in the background, so Stop works and the page stays usable
  if (what !== 'skip') throw new Error('Unknown action');
  let done = 0;
  const errors = [];
  for (const id of ids) {
    try { skip(id); done++; } catch (e) { errors.push(`${id}: ${e.message}`); }
  }
  logEvent('info', 'bulk', null, `Bulk ${what}: ${done} of ${ids.length} done${errors.length ? `, ${errors.length} failed` : ''}`);
  return { done, errors };
}));

// ── Recruiters ──────────────────────────────────────────────────────────────

apiRoutes.post('/api/locks', handle((req) => { setLock(body(req)); }));
apiRoutes.post('/api/locks/:id/delete', handle((req) => { removeLock(req.params.id); }));
apiRoutes.post('/api/vendor-status', handle((req) => { setVendorStatus(body(req)); }));
apiRoutes.post('/api/told-location', handle((req) => { setToldManually(req.body?.address, req.body?.place); }));
apiRoutes.post('/api/recruiter-phone', handle((req) => ({ phone: setTypedPhone(req.body?.address, req.body?.phone) })));
apiRoutes.post('/api/told-sweep', handle(() => { sweepNow(); }));
apiRoutes.post('/api/submissions/rescan', handle(() => rescanSubmissions()));
apiRoutes.post('/api/recruiters/rescan', handle(() => rescanRecruiters()));
apiRoutes.post('/api/submissions/:id/client', handle((req) => setSubmissionClient(req.params.id, req.body?.client)));
apiRoutes.post('/api/blacklist', handle((req) => addBlacklist(body(req))));
apiRoutes.post('/api/blacklist/:id/delete', handle((req) => { removeBlacklist(req.params.id); }));

// ── Switches and settings ───────────────────────────────────────────────────

// Save on the Settings page: { changes: { name: value } }.
apiRoutes.post('/api/settings', handle((req) => saveSettingsForm(req.body?.changes ?? {})));
// The same three switches, one at a time, from ⌘K.
apiRoutes.post('/api/dry-run', handle((req) => { setDryRun(on(req)); }));
apiRoutes.post('/api/pause-sending', handle((req) => { setSendingPaused(on(req)); }));
apiRoutes.post('/api/pause-watcher', handle((req) => { setWatcherPaused(on(req)); }));
apiRoutes.post('/api/backfill', handle(() => startBackfill()));
apiRoutes.post('/api/update-check', handle(() => checkForUpdate()));
apiRoutes.post('/api/update', handle(() => applyUpdate()));
apiRoutes.post('/api/verify-email', handle(async () => {
  const r = await verifyEmail();
  if (!r.ok) throw new Error(r.error);
}));
apiRoutes.post('/api/test-send', handle(async (req) => {
  const resumes = listResumeFiles();
  const wanted = text(req.body?.folder ?? resumes[0]?.folder);
  const file = resumes.find((f) => f.folder === wanted || f.name === wanted);
  if (!file) throw new Error(`Resume “${wanted}” not found`);
  await sendTestToSelf(file.path);
  logEvent('info', 'test_send', null, `Test email sent to ${config.mailUser} with resume ${file.name}`);
}));
