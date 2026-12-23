// Everything you can do to a draft from the dashboard. Approving only QUEUES the email — the paced
// mailer (mailer.js) sends it, after re-checking the vendor rules.
import { db, now, today, logEvent, audit, setJobStatus, getApp, getJob, updateApp, rankingOf, rankingEntry, getState, setState } from '../core/db.js';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { isUploadId, listResumeFiles, rankResumes, scoreUploadAt, scoreUploadedResume } from '../matching/resumes.js';
import { config } from '../core/config.js';
import { recentSql } from '../core/listing-window.js';
import { normalizeCcEmails } from '../mail/cc.js';
import { assertNoJobDetails, assertNoSourceMention, buildDraft } from '../mail/compose.js';
import { isOpen, lockFor, lockLabel, parseVendor, tomorrow, nextMonday, whereIs } from './rules.js';
import { blacklistHit, blockedAddress, classify } from '../matching/filters.js';

const jobOf = (app) => getJob(app.job_id);

function mustGet(id) {
  const app = getApp(Number(id));
  if (!app) throw new Error('This email no longer exists.');
  return app;
}

// A resume this email can use: one in your resume folder, or one you uploaded for this email (kept in its ranking).
function resumeFileFor(app, folder) {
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

// Switch a draft to another resume folder. Rewrites the text unless you've edited it.
function switchResume(app, folder) {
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
  const app = mustGet(id);
  if (!isOpen(app.status)) throw new Error(`Can't change the resume: this email is ${whereIs(app.status)}.`);
  const lock = lockFor(app.to_email);
  if (lock && String(folder) !== lock.resume_folder) throw new Error(`${lockLabel(lock)} is locked to the ${lock.resume_folder} resume (Settings → Resume locks).`);
  const before = app.resume_folder, after = switchResume(app, folder);
  if (after.resume_folder !== before) logEvent('info', 'resume_picked', app.job_id, `Resume folder ${before} → ${after.resume_folder} (picked in the Queue)`);
}

// Upload a resume for this one email: it is saved under DATA_DIR/uploads/<email id>/, scored against this job only,
// added to the Resume menu (below the library resumes) and picked, unless a resume lock says otherwise. Uploading a
// file with the same name again replaces it. Returns the new entry's score.
export async function uploadResume(id, fileName, bytes) {
  const app = mustGet(id);
  if (!isOpen(app.status)) throw new Error(`Can't change the resume: this email is ${whereIs(app.status)}.`);
  const job = jobOf(app);
  const entry = await scoreUploadedResume({ appId: app.id, fileName, bytes, jdText: job.jd_text || job.title, title: job.title });
  const now_ = mustGet(id);   // scoring takes a moment: start from the email as it is now
  const ranked = rankingOf(now_).filter(r => r.folder !== entry.folder);
  updateApp(now_.id, { ranking_json: JSON.stringify([...ranked, entry]) });
  logEvent('info', 'resume_uploaded', app.job_id, `Uploaded ${entry.name} for this email: ${entry.score}% match`, { path: entry.path });
  const lock = lockFor(now_.to_email);
  if (lock) return { folder: entry.folder, score: entry.score, picked: false, locked: lock.resume_folder };
  if (isOpen(now_.status)) {
    // Same folder (an upload replaced) still needs the new score and text: clear the pick so switchResume applies it.
    const fresh = getApp(now_.id);
    const base = fresh.resume_folder === entry.folder ? { ...fresh, resume_folder: '' } : fresh;
    switchResume(base, entry.folder);
    logEvent('info', 'resume_picked', app.job_id, `Resume folder ${fresh.resume_folder} → ${entry.folder} (uploaded)`);
  }
  return { folder: entry.folder, score: entry.score, picked: true };
}

// edits: { recipient, cc_emails, subject, resume_folder, body } — the dashboard sends `body` only when you edited it,
// so switching resumes on an unedited draft gets text rewritten for the new resume.
// `recipient` and `cc_emails` are both required: the recruiter and the Cc you picked on the second screen (Next →
// Approve). `cc_emails` is '' for No Cc. Nothing falls back to the draft's own To address (the posting's, or a pasted
// JD's) or to your saved Cc list, so an email is only ever approved to the people you chose just now, and the Cc is
// stored exactly as picked (never NULL, which would mean "whatever the saved list says at send time").
export function approve(id, edits = {}) {
  let app = mustGet(id);
  if (!isOpen(app.status)) throw new Error(`Can't approve: this email is ${whereIs(app.status)}.`);
  const picked = String(edits.recipient ?? '').trim();
  if (!picked) throw new Error('Pick the recruiter this email goes to before approving.');
  const to = parseVendor(picked)?.address;
  if (!to || /[\s,;]/.test(picked)) throw new Error(`“${picked}” isn't a single valid email address.`);
  if (edits.cc_emails === undefined || edits.cc_emails === null) throw new Error('Choose a Cc, or No Cc, before approving.');
  const cc = normalizeCcEmails(String(edits.cc_emails)).filter(c => c.toLowerCase() !== to);
  const blockedCc = cc.find(c => blockedAddress(c));
  if (blockedCc) throw new Error(`${blockedCc} is on your Blocked list, so it can't be CC'd.`);
  const bl = blacklistHit({ ...jobOf(app), recruiter_email: to });
  if (bl) throw new Error(`${to} is on your Blocked list (“${bl}”). It can't be approved; skip it instead.`);

  const lock = lockFor(to);
  const wanted = String(edits.resume_folder || app.resume_folder);
  if (lock && wanted !== lock.resume_folder) {
    throw new Error(`${lockLabel(lock)} is locked to the ${lock.resume_folder} resume. Pick it in the Resume menu, or change the lock in Settings → Resume locks.`);
  }
  resumeFileFor(app, wanted);   // throws if that resume was deleted from the folder since this draft was matched
  if (wanted !== app.resume_folder) app = switchResume(app, wanted);

  // A stopped email keeps its old queue time (stopQueued), so approving it again puts it back in its place in line.
  const fields = { to_email: to, status: 'queued', queued_at: app.status === 'draft' && app.queued_at ? app.queued_at : now(), approved_at: now(), hold_kind: null, hold_reason: null, todays_folder: null, error: null };
  if (edits.subject !== undefined) fields.subject = String(edits.subject);
  fields.cc_emails = cc.join(',');
  if (edits.body !== undefined) fields.body = String(edits.body);
  assertNoSourceMention(fields.subject ?? app.subject, fields.body ?? app.body);
  assertNoJobDetails(jobOf(app), fields.subject ?? app.subject, fields.body ?? app.body);
  updateApp(app.id, fields);
  setJobStatus(app.job_id, 'queued', `resume folder ${getApp(app.id).resume_folder}`);
  logEvent('info', 'approved', app.job_id, `Approved and queued: ${to}${to !== String(app.to_email).trim().toLowerCase() ? ` (picked instead of ${app.to_email})` : ''}${cc.length ? `, cc ${cc.join(', ')}` : ', no Cc'}, with resume folder ${getApp(app.id).resume_folder}`);
  return getApp(app.id);
}

// Your status with a vendor: RTR given, submitted, interview, offer, placed, not interested.
export const VENDOR_STATUSES = { rtr: 'RTR given', submitted: 'Submitted', interview: 'Interview', offer: 'Offer', placed: 'Placed', not_interested: 'Not interested' };
export function setVendorStatus({ address, status, on_date = '', note = '' }) {
  const v = parseVendor(address);
  if (!v) throw new Error(`"${address}" is not an email address`);
  if (status === '' || status === 'clear') {
    db.prepare(`DELETE FROM vendor_status WHERE address = ?`).run(v.address);
    audit('vendor_status_cleared', { address: v.address });
    logEvent('info', 'vendor_status', null, `Cleared status for ${v.address}`);
    return;
  }
  if (!VENDOR_STATUSES[status]) throw new Error(`Unknown status: ${status}`);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(on_date) ? on_date : today();
  db.prepare(`INSERT INTO vendor_status (address, status, on_date, note, updated_at) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(address) DO UPDATE SET status = excluded.status, on_date = excluded.on_date, note = excluded.note, updated_at = excluded.updated_at`)
    .run(v.address, status, d, String(note).slice(0, 500), now());
  audit('vendor_status', { address: v.address, status, on_date: d, note });
  logEvent('info', 'vendor_status', null, `${v.address}: ${VENDOR_STATUSES[status]} (${d})${note ? ` — ${note}` : ''}`);
}

// Blacklist: a domain, an address or a company name. Matching postings are skipped when scraped, and any
// draft/queued email to them is held at send time. Existing drafts from them are skipped now.
export function addBlacklist({ term, note = '' }) {
  const t = String(term ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');
  if (t.length < 3) throw new Error('Type a domain (cdf.com), an address or a company name (3+ characters)');
  db.prepare(`INSERT INTO vendor_blacklist (term, note, created_at) VALUES (?, ?, ?) ON CONFLICT(term) DO UPDATE SET note = excluded.note`).run(t, String(note).slice(0, 300), now());
  audit('blacklist_added', { term: t, note });
  let skipped = 0;
  const open = db.prepare(`SELECT a.id, a.job_id, a.to_email, j.title, j.jd_text, j.company FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status IN ('draft','held','failed','queued')`).all();
  for (const a of open) {
    if (blacklistHit({ ...a, recruiter_email: a.to_email })) {
      updateApp(a.id, { status: 'skipped', error: `blacklisted vendor: ${t}` });
      setJobStatus(a.job_id, 'skipped', `blacklisted vendor: ${t}`);
      skipped++;
    }
  }
  logEvent('info', 'blacklist', null, `Blacklisted “${t}”${skipped ? `; skipped ${skipped} open draft(s) from them` : ''}`);
  return { skipped };
}
export function removeBlacklist(id) {
  const row = db.prepare(`SELECT * FROM vendor_blacklist WHERE id = ?`).get(Number(id));
  if (!row) throw new Error('Not found');
  db.prepare(`DELETE FROM vendor_blacklist WHERE id = ?`).run(row.id);
  audit('blacklist_removed', { term: row.term });
  logEvent('info', 'blacklist', null, `Removed “${row.term}” from the blacklist`);
}

// Stop an approved email before it goes out: it leaves the send line and goes back to Ready, where everything can be
// edited. Its queue time is kept, so approving it again puts it back in its old place in line. The sender claims an
// email in one synchronous step, so a Stop either lands before that or is refused here.
export function stopQueued(id) {
  const app = mustGet(id);
  if (app.status !== 'queued') throw new Error(app.status === 'sending' || app.status === 'sent' ? 'Too late: this email has already gone out.' : `This email is ${whereIs(app.status)}, so there's nothing to stop.`);
  updateApp(app.id, { status: 'draft', send_after: null });
  setJobStatus(app.job_id, 'pending_approval', 'stopped by you');
  logEvent('info', 'stopped', app.job_id, 'You stopped this email before it went out; it is back in Ready');
}

// Only an open email (draft, held, failed) can be skipped. An approved one waiting in the queue is pulled back
// first, so a stale card, another tab or a leftover bulk selection can never quietly drop an email you approved.
export function skip(id) {
  const app = mustGet(id);
  if (app.status === 'skipped') return;
  if (app.status === 'queued') throw new Error('This email is approved and in Queued, waiting to send. Click Stop and Edit first if you want to skip it.');
  if (!isOpen(app.status)) throw new Error(`Can't skip: this email is ${whereIs(app.status)}.`);
  updateApp(app.id, { status: 'skipped' });
  setJobStatus(app.job_id, 'skipped', 'skipped by you');
  logEvent('info', 'skipped', app.job_id, 'You skipped this draft');
}

// Undo a skip you just made: the email goes back to Ready (a held one is checked again when you approve it).
// Only your own skips: one retired by a filter, the Blocked list or a repost stays skipped.
export function unskip(id) {
  const app = mustGet(id);
  if (app.status !== 'skipped') throw new Error(`Nothing to undo: this email is ${whereIs(app.status)}.`);
  if (jobOf(app)?.status_reason !== 'skipped by you') throw new Error('This email was skipped by Runner, not by you, so it stays skipped.');
  updateApp(app.id, { status: 'draft' });
  setJobStatus(app.job_id, 'pending_approval', 'skip undone');
  logEvent('info', 'unskipped', app.job_id, 'You undid a skip: back in Ready');
}

// Decisions on a HELD email.
// folder: the resume you picked in the held email's Resume menu (applied first, so the decision uses it).
export function resolveHold(id, decision, folder) {
  let app = mustGet(id);
  if (app.status !== 'held') throw new Error(`This email is ${whereIs(app.status)}, not in Needs attention.`);
  if (folder && folder !== app.resume_folder && !['use_lock', 'send_same_resume'].includes(decision)) {
    const lock = lockFor(app.to_email);
    if (lock && lock.resume_folder !== folder) throw new Error(`This recruiter is locked to the ${lock.resume_folder} resume (Settings → Resume locks).`);
    app = switchResume(app, folder);
    logEvent('info', 'resume_switched', app.job_id, `Held email: resume changed to ${folder}`);
  }
  const requeue = (extra = {}, why) => {
    updateApp(app.id, { status: 'queued', queued_at: now(), approved_at: now(), hold_kind: null, hold_reason: null, todays_folder: null, ...extra });   // approved_at: starts the 10 s grace (mailer.js)
    setJobStatus(app.job_id, 'queued', why);
    audit('hold_resolved', { job_id: app.job_id, kind: app.hold_kind, decision });
    logEvent('info', 'hold_resolved', app.job_id, `Held email (${app.hold_kind}): ${why}`);
  };
  switch (decision) {
    case 'use_lock': {
      const lock = lockFor(app.to_email);
      if (!lock) throw new Error('This recruiter is not locked any more.');
      const a = getApp(app.id);
      updateApp(a.id, { body: a.auto_body });      // drop your edits: they were written for the other resume
      switchResume(getApp(a.id), lock.resume_folder);
      return requeue({}, `switched to locked resume folder ${lock.resume_folder}`);
    }
    case 'tomorrow':     return requeue({ send_after: tomorrow() }, `send tomorrow (${tomorrow()})`);
    case 'next_week':    return requeue({ send_after: nextMonday() }, `send next week (${nextMonday()})`);
    case 'send_same_resume': {   // repost hold: resend exactly the resume this recruiter already has
      if (!app.todays_folder) throw new Error('No earlier resume is recorded for this recruiter.');
      const lock = lockFor(app.to_email);
      if (lock && lock.resume_folder !== app.todays_folder) throw new Error(`This recruiter is locked to the ${lock.resume_folder} resume (Settings → Resume locks).`);
      const prev = app.todays_folder;
      switchResume(app, prev);
      return requeue({ override_repost: 1 }, `send anyway with the same resume they already got (folder ${prev})`);
    }
    case 'send_anyway':  return requeue({ override_repost: 1 }, 'send anyway (you confirmed it is not a repost)');
    case 'send_anyway_today': return requeue({ override_same_day: 1 }, 'send anyway: over the daily limit for this recruiter');
    case 'retry':        return requeue({}, 'retry');
    case 'to_draft': {   // back to an editable draft (e.g. to remove a job ID/location you typed in)
      updateApp(app.id, { status: 'draft', queued_at: null, hold_kind: null, hold_reason: null, todays_folder: null });
      setJobStatus(app.job_id, 'pending_approval', 'back to draft for editing');
      logEvent('info', 'hold_resolved', app.job_id, `Held email (${app.hold_kind}): back to draft for editing`);
      return;
    }
    default: throw new Error(`Unknown decision: ${decision}`);
  }
}

// ── Re-match ─────────────────────────────────────────────────────────────────
// Score a draft again against every resume currently in the folders (new resumes, the current matcher).
// Unedited text: switch to the best resume and rewrite the text for it. Edited text: keep your text and
// your resume, only refresh the scores in the dropdown. A vendor lock still decides the resume.
export async function rematch(id) {
  const app = mustGet(id);
  if (!['draft', 'failed'].includes(app.status)) throw new Error(`Can't re-match: this email is ${whereIs(app.status)}.`);
  const job = jobOf(app);
  const { ranked, method, jdSkills } = await rankResumes(job.jd_text || job.title, job.title);
  if (!ranked.length) throw new Error('No resumes found in your resume folder.');
  // Resumes you uploaded for this email are scored again too and stay in the menu, after the library ones.
  const uploads = [];
  for (const up of rankingOf(app).filter(r => r.uploaded)) {
    if (!existsSync(up.path)) continue;
    try { uploads.push(await scoreUploadAt(up.path, job.jd_text || job.title, job.title)); }
    catch (e) { logEvent('warn', 'rematch_upload_failed', app.job_id, `Could not re-score uploaded ${up.name}: ${e.message}`); uploads.push(up); }
  }
  const lock = lockFor(app.to_email);
  const best = (lock && ranked.find(r => r.folder === lock.resume_folder)) || ranked[0];
  if (lock && best !== ranked[0]) best.why = `vendor locked to folder ${lock.resume_folder}`;
  const ordered = [best, ...ranked.filter(r => r !== best), ...uploads];
  // Scoring takes a moment (longer with the embedding model). If you approved, skipped or edited the draft meanwhile,
  // its new state wins: an approved email must go out with the resume you approved, not one a background re-match
  // (Sync Resumes, bulk Re-match) picked a second later.
  const now_ = getApp(app.id);
  if (!now_ || now_.status !== app.status || now_.updated_at !== app.updated_at || now_.resume_folder !== app.resume_folder || now_.body !== app.body) {
    return { changed: false, folder: now_?.resume_folder ?? app.resume_folder, edited: false };
  }
  const edited = app.body !== app.auto_body;
  // An uploaded resume you picked is a deliberate choice, like edited text: keep it, refresh only its score.
  const keepUpload = isUploadId(app.resume_folder) && uploads.some(r => r.folder === app.resume_folder) && !(lock && lock.resume_folder !== app.resume_folder);
  const fields = { ranking_json: JSON.stringify(ordered), match_method: method, thin: jdSkills.length < config.minJdSkills ? 1 : 0 };
  if (keepUpload) {
    const mine = uploads.find(r => r.folder === app.resume_folder);
    fields.match_score = mine.score;
    if (!edited) { const d = buildDraft(job, mine, { thin: Boolean(fields.thin) }); Object.assign(fields, { subject: d.subject, body: d.body, auto_body: d.body }); }
    updateApp(app.id, fields);
    logEvent('info', 'rematched', app.job_id, `Re-matched scores; kept your uploaded resume ${mine.name} (${mine.score}%; best in your folder: ${best.folder}, ${best.score}%)`);
    return { changed: false, folder: app.resume_folder, edited };
  }
  if (!edited) {
    const d = buildDraft(job, best, { thin: Boolean(fields.thin) });
    Object.assign(fields, { resume_folder: best.folder, resume_path: best.path, match_score: best.score, subject: d.subject, body: d.body, auto_body: d.body });
  } else if (!isUploadId(app.resume_folder) && !ranked.some(r => r.folder === app.resume_folder)) {
    // Your text stays, but its resume was deleted from the folder: attach the best one instead of a missing file.
    Object.assign(fields, { resume_folder: best.folder, resume_path: best.path, match_score: best.score });
  } else {
    fields.match_score = ordered.find(r => r.folder === app.resume_folder)?.score ?? app.match_score;
  }
  updateApp(app.id, fields);
  const changed = fields.resume_folder !== undefined && best.folder !== app.resume_folder;
  logEvent('info', 'rematched', app.job_id, edited && changed
    ? `Re-matched scores; kept your edited text, resume folder ${app.resume_folder} is gone from your folder → ${best.folder} (${best.score}%)`
    : edited
    ? `Re-matched scores; kept your edited text and resume folder ${app.resume_folder} (best now: folder ${best.folder}, ${best.score}%)`
    : `Re-matched: resume folder ${app.resume_folder} → ${best.folder} (${best.score}%, ${best.why})`);
  return { changed, folder: fields.resume_folder ?? app.resume_folder, edited };
}

// Re-match drafts one at a time in the background (all of them, or the ones you ticked). Progress is kept
// in state so the dashboard can show it, and Stop ends the run after the draft in hand. "Running" is
// answered from memory, never from the saved progress, so a restart in the middle of a run cannot leave
// the dashboard re-matching forever.
let rematchRunning = false;
let rematchStopRequested = false;
const saveProgress = (p) => setState('rematch_progress', JSON.stringify(p));

export function rematchStatus() {
  const saved = JSON.parse(getState('rematch_progress', '{}') || '{}');
  return { done: 0, total: 0, changed: 0, ...saved, running: rematchRunning, stopping: rematchRunning && rematchStopRequested };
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
  const recent = recentSql('j.');
  const ids = db.prepare(`SELECT a.id FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status IN ('draft','failed')
                          AND (a.status != 'draft' OR j.source = 'manual' OR ${recent.sql}) ORDER BY a.job_id DESC`).all(...recent.params).map(r => r.id);
  return rematchSome(ids);
}

export function stopRematch() {
  if (!rematchRunning) throw new Error('No re-match is running');
  rematchStopRequested = true;
}

// A restart in the middle of a run leaves "running" in the saved progress; clear it at startup.
export function clearStaleRematch() {
  const saved = JSON.parse(getState('rematch_progress', '{}') || '{}');
  if (saved.running) saveProgress({ ...saved, running: false, stopped: true });
}

// Drafts you haven't approved yet carry no edits (edits are saved on approve), so after the template
// changes they are simply rebuilt with the current wording. Called at startup.
export function refreshDrafts({ keepEdited = false } = {}) {
  let n = 0;
  for (const app of db.prepare(`SELECT * FROM applications WHERE status = 'draft'`).all()) {
    if (keepEdited && app.body !== app.auto_body) continue;
    const entry = rankingEntry(app, app.resume_folder);
    const d = buildDraft(jobOf(app), entry, { thin: Boolean(app.thin) });
    if (d.body === app.body && d.subject === app.subject) continue;
    updateApp(app.id, { subject: d.subject, body: d.body, auto_body: d.body });
    n++;
  }
  if (n) logEvent('info', 'drafts_refreshed', null, `Rewrote ${n} unapproved draft(s) with the current email template`);
  return n;
}

// Unapproved nvoids drafts made under older filters: re-run today's filters and skip the ones that no
// longer qualify (e.g. Java/DevOps drafts left over from before the AI/ML-only filter). Called at startup.
// Approved, held and pasted-by-you emails are left alone.
export function purgeOffTargetDrafts() {
  let n = 0;
  for (const app of db.prepare(`SELECT a.id, a.job_id FROM applications a JOIN jobs j ON j.id = a.job_id
                                WHERE a.status = 'draft' AND j.id >= 1000000`).all()) {
    const v = classify(jobOf(app));
    if (v.keep) continue;
    updateApp(app.id, { status: 'skipped', error: `filters changed: ${v.reason}` });
    setJobStatus(app.job_id, 'filtered_out', v.reason);
    logEvent('info', 'skipped', app.job_id, `Draft skipped: no longer passes the filters (${v.reason})`);
    n++;
  }
  if (n) logEvent('info', 'drafts_purged', null, `Skipped ${n} unapproved draft(s) that no longer pass the AI/ML filters`);
  return n;
}

// ── Locks ────────────────────────────────────────────────────────────────────

export function setLock({ domain, local = '', resume_folder, reason = '' }) {
  const d = String(domain ?? '').trim().toLowerCase().replace(/^\*?@/, '');
  const l = String(local ?? '').trim().toLowerCase().replace(/@.*$/, '');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) throw new Error(`"${domain}" is not a domain like cdf.com`);
  if (!listResumeFiles().some(f => f.folder === String(resume_folder))) throw new Error(`The ${resume_folder} resume isn't in your resume folder.`);
  const before = db.prepare(`SELECT * FROM vendor_locks WHERE domain = ? AND local = ?`).get(d, l);
  db.prepare(`INSERT INTO vendor_locks (domain, local, resume_folder, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(domain, local) DO UPDATE SET resume_folder = excluded.resume_folder, reason = excluded.reason, updated_at = excluded.updated_at`)
    .run(d, l, String(resume_folder), reason, now(), now());
  audit(before ? 'lock_changed' : 'lock_added', { lock: `${l || '*'}@${d}`, before: before ? { folder: before.resume_folder, reason: before.reason } : null, after: { folder: String(resume_folder), reason } });
  logEvent('info', 'lock', null, `${before ? 'Changed' : 'Added'} lock ${l || '*'}@${d} → resume folder ${resume_folder}`);
}

export function removeLock(id) {
  const before = db.prepare(`SELECT * FROM vendor_locks WHERE id = ?`).get(Number(id));
  if (!before) throw new Error('Lock not found');
  db.prepare(`DELETE FROM vendor_locks WHERE id = ?`).run(before.id);
  audit('lock_removed', { lock: `${before.local || '*'}@${before.domain}`, before: { folder: before.resume_folder, reason: before.reason } });
  logEvent('info', 'lock', null, `Removed lock ${before.local || '*'}@${before.domain}`);
}
