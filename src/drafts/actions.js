// What you can do to a draft from the dashboard: approve, stop, skip, and the decisions on a held one. Approving only
// QUEUES the email — the paced mailer (mail/mailer.js) sends it, after re-checking the vendor rules.
import { audit, getApp, logEvent, setJobStatus, updateApp } from '../core/db.js';
import { fmtLocal, now, startOfWeek } from '../core/time.js';
import { normalizeCcEmails } from '../mail/cc.js';
import { assertNoJobDetails, assertNoSourceMention } from '../mail/email-checks.js';
import { cleanAddress, parseVendor } from '../recruiters/address.js';
import { blacklistHit, blockedAddress } from '../recruiters/blocklist.js';
import { lockFor, lockLabel } from '../recruiters/locks.js';
import { draftById, jobOf } from './open-draft.js';
import { resumeFileFor, switchResume } from './resume-choice.js';
import { isOpen, isSent, NO_HOLD, whereIs } from './status.js';

// edits: { recipient, cc_emails, subject, resume_folder, body } — the dashboard sends `body` only when you edited it,
// so switching resumes on an unedited draft gets text rewritten for the new resume.
// `recipient` and `cc_emails` are both required: the recruiter and the Cc you picked on the second screen (Next →
// Approve). `cc_emails` is '' for No Cc. Nothing falls back to the draft's own To address (the posting's, or a pasted
// JD's) or to your saved Cc list, so an email is only ever approved to the people you chose just now, and the Cc is
// stored exactly as picked (never NULL, which would mean "whatever the saved list says at send time").
export function approve(id, edits = {}) {
  let app = draftById(id);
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
    throw new Error(`${lockLabel(lock)} is locked to the ${lock.resume_folder} resume. Pick it in the Resume menu, or change the lock in Settings → Resumes.`);
  }
  resumeFileFor(app, wanted);   // throws if that resume was deleted from the folder since this draft was matched
  if (wanted !== app.resume_folder) app = switchResume(app, wanted);

  // A stopped email keeps its old queue time (stopQueued), so approving it again puts it back in its place in line.
  const fields = { to_email: to, status: 'queued', queued_at: app.status === 'draft' && app.queued_at ? app.queued_at : now(), approved_at: now(), ...NO_HOLD, error: null };
  if (edits.subject !== undefined) fields.subject = String(edits.subject);
  fields.cc_emails = cc.join(',');
  if (edits.body !== undefined) fields.body = String(edits.body);
  assertNoSourceMention(fields.subject ?? app.subject, fields.body ?? app.body);
  assertNoJobDetails(jobOf(app), fields.subject ?? app.subject, fields.body ?? app.body);
  updateApp(app.id, fields);
  setJobStatus(app.job_id, 'queued', `resume folder ${getApp(app.id).resume_folder}`);
  logEvent('info', 'approved', app.job_id, `Approved and queued: ${to}${to !== cleanAddress(app.to_email) ? ` (picked instead of ${app.to_email})` : ''}${cc.length ? `, cc ${cc.join(', ')}` : ', no Cc'}, with resume folder ${getApp(app.id).resume_folder}`);
  return getApp(app.id);
}

// Stop an approved email before it goes out: it leaves the send line and goes back to Ready, where everything can be
// edited. Its queue time is kept, so approving it again puts it back in its old place in line. The sender claims an
// email in one synchronous step, so a Stop either lands before that or is refused here.
export function stopQueued(id) {
  const app = draftById(id);
  if (app.status !== 'queued') throw new Error(isSent(app.status) ? 'Too late: this email has already gone out.' : `This email is ${whereIs(app.status)}, so there's nothing to stop.`);
  updateApp(app.id, { status: 'draft', send_after: null });
  setJobStatus(app.job_id, 'pending_approval', 'stopped by you');
  logEvent('info', 'stopped', app.job_id, 'You stopped this email before it went out; it is back in Ready');
}

// Only an open email (draft, held, failed) can be skipped. An approved one waiting in the queue is pulled back
// first, so a stale card, another tab or a leftover bulk selection can never quietly drop an email you approved.
export function skip(id) {
  const app = draftById(id);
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
  const app = draftById(id);
  if (app.status !== 'skipped') throw new Error(`Nothing to undo: this email is ${whereIs(app.status)}.`);
  if (jobOf(app)?.status_reason !== 'skipped by you') throw new Error('This email was skipped by Runner, not by you, so it stays skipped.');
  updateApp(app.id, { status: 'draft' });
  setJobStatus(app.job_id, 'pending_approval', 'skip undone');
  logEvent('info', 'unskipped', app.job_id, 'You undid a skip: back in Ready');
}

// When a held email you put off may go: a few minutes into that day.
function nextMonday() { const d = startOfWeek(); d.setDate(d.getDate() + 7); d.setMinutes(5); return fmtLocal(d); }
function tomorrow() { const d = new Date(); d.setHours(24, 5, 0, 0); return fmtLocal(d); }

function assertNotLocked(app, folder) {
  const lock = lockFor(app.to_email);
  if (lock && lock.resume_folder !== folder) throw new Error(`This recruiter is locked to the ${lock.resume_folder} resume (Settings → Resumes).`);
}

// Decisions on a HELD email.
// folder: the resume you picked in the held email's Resume menu (applied first, so the decision uses it).
export function resolveHold(id, decision, folder) {
  let app = draftById(id);
  if (app.status !== 'held') throw new Error(`This email is ${whereIs(app.status)}, not in Needs attention.`);
  if (folder && folder !== app.resume_folder && !['use_lock', 'send_same_resume'].includes(decision)) {
    assertNotLocked(app, folder);
    app = switchResume(app, folder);
    logEvent('info', 'resume_switched', app.job_id, `Held email: resume changed to ${folder}`);
  }
  const requeue = (extra = {}, why) => {
    updateApp(app.id, { status: 'queued', queued_at: now(), approved_at: now(), ...NO_HOLD, ...extra });   // approved_at: starts the 10 s grace (mailer.js)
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
      assertNotLocked(app, app.todays_folder);
      const prev = app.todays_folder;
      switchResume(app, prev);
      return requeue({ override_repost: 1 }, `send anyway with the same resume they already got (folder ${prev})`);
    }
    case 'send_anyway':  return requeue({ override_repost: 1 }, 'send anyway (you confirmed it is not a repost)');
    case 'send_anyway_today': return requeue({ override_same_day: 1 }, 'send anyway: over the daily limit for this recruiter');
    case 'retry':        return requeue({}, 'retry');
    case 'to_draft': {   // back to an editable draft (e.g. to remove a job ID/location you typed in)
      updateApp(app.id, { status: 'draft', queued_at: null, ...NO_HOLD });
      setJobStatus(app.job_id, 'pending_approval', 'back to draft for editing');
      logEvent('info', 'hold_resolved', app.job_id, `Held email (${app.hold_kind}): back to draft for editing`);
      return;
    }
    default: throw new Error(`Unknown decision: ${decision}`);
  }
}
