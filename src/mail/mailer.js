// The mailer: takes APPROVED emails from the queue and sends them ONE AT A TIME, paced like a person.
//
//   queue → re-check vendor rules (rules.js) → send → record → Sent_History.md → wait → next
//
// After each REAL send it waits a random 60–120 s. A posting still
// within 10 minutes of its nvoids posting time is "priority": it goes first and only waits
// 50–70 s, because a fresh C2C posting is worth answering fast. There is no wait
// after a held or failed email, and none before the first send after idle.
import { existsSync } from 'node:fs';
import { config } from '../core/config.js';
import { audit, getApp, getJob, getState, logEvent, setJobStatus, setState, updateApp } from '../core/db.js';
import { deliveryMode, isDryRun } from '../core/delivery.js';
import { now, today } from '../core/time.js';
import { resolveForSend } from '../drafts/rules.js';
import { dailyCapSentTodayCount } from '../drafts/sent-counts.js';
import { rankingEntry } from '../matching/ranking.js';
import { ccOf } from './cc.js';
import { buildDraft } from './compose.js';
import { assertNoJobDetails } from './email-checks.js';
import { appendHistory } from './history.js';
import { readyToSend, sendingPaused } from './queue.js';
import { deliver, snapshotResume } from './send.js';

const rand = (min, max) => Math.round((min + Math.random() * Math.max(0, max - min)) * 1000);

// When may the next email go? (epoch ms; 0 = now)
// Manual JDs: a fixed short gap between them so a batch of approvals doesn't go out as one burst.
const MANUAL_GAP_MS = 20_000;
const gate = (row) => Number(getState(row.source === 'manual' ? 'pace_manual_after' : row.priority ? 'pace_priority_after' : 'pace_normal_after', '0'));
/** Pick the next gaps now, so the dashboard can count down. Manual sends don't touch the nvoids pacing. */
function startGaps(source) {
  if (source === 'manual') return setState('pace_manual_after', Date.now() + MANUAL_GAP_MS);
  setState('pace_normal_after', Date.now() + rand(config.paceMinSeconds, config.paceMaxSeconds));
  setState('pace_priority_after', Date.now() + rand(config.priorityPaceMinSeconds, config.priorityPaceMaxSeconds));
}

function nextForCap(queue, sent, cap) {
  const first = queue[0];
  if (sent < cap || first?.source === 'manual') return first;
  return queue.find(row => row.source === 'manual') ?? first;
}

// The daily cap applies to scraped jobs, not JDs you added yourself; a fresh posting may go a little past it.
let capLoggedFor = '';
function overCap(next, sent, cap) {
  const day = today();
  const buffer = config.freshBufferMin + (Number(day.replace(/-/g, '')) % (config.freshBufferMax - config.freshBufferMin + 1));
  if (sent < cap || next.source === 'manual' || (next.priority && sent < cap + buffer)) return false;
  if (capLoggedFor !== day) {
    capLoggedFor = day;
    logEvent('warn', 'daily_cap', null, `Daily cap of ${cap} scraped-job sends reached; manual entries are exempt`);
  }
  return true;
}

/** Take an email out of the line and into Needs attention. jobReason: what the posting's status says. */
function hold(app, kind, reason, { jobReason = reason, ...fields } = {}) {
  updateApp(app.id, { status: 'held', hold_kind: kind, hold_reason: reason, ...fields });
  setJobStatus(app.job_id, 'held', jobReason);
}

async function sendNext() {
  if (sendingPaused()) return;
  const sent = dailyCapSentTodayCount();
  const cap = config.dailySendCap;
  const next = nextForCap(readyToSend(), sent, cap);
  if (!next || overCap(next, sent, cap)) return;
  if (Date.now() < gate(next)) return;   // still inside the pacing gap

  const app = getApp(next.id);
  const job = getJob(app.job_id);
  const res = resolveForSend(app, job);

  if (res.action === 'hold') {
    hold(app, res.kind, res.reason, { todays_folder: res.todays_folder ?? null });
    audit('hold', { job_id: app.job_id, kind: res.kind, reason: res.reason });
    logEvent('warn', 'held', app.job_id, `Held (${res.kind}): ${res.reason}`);
    return;
  }

  if (res.rebuild) {       // a vendor lock switched the resume: rewrite the text for that resume
    const entry = rankingEntry(app, res.folder);
    const d = buildDraft(job, entry, { thin: Boolean(app.thin) });
    updateApp(app.id, { resume_folder: res.folder, resume_path: res.path, body: d.body, auto_body: d.body, match_score: entry.score ?? null, locked: 1 });
    logEvent('info', 'lock_applied', app.job_id, `Vendor lock: switched to resume folder ${res.folder} and rebuilt the email text`);
  }

  const a = getApp(app.id);
  if (isDryRun()) {
    hold(a, 'dry_run', `Dry run is on, so this was not sent (it would have gone to ${a.to_email} with the ${a.resume_folder} resume). To send it, choose “Send it” in Settings → Sending, then click Queue Again here.`, { jobReason: 'dry run' });
    logEvent('info', 'dry_run', a.job_id, `DRY RUN: would send to ${a.to_email} with resume folder ${a.resume_folder}`);
    return;
  }

  try { assertNoJobDetails(job, a.subject, a.body); }
  catch (e) {
    hold(a, 'job_details', e.message);
    logEvent('warn', 'held', a.job_id, `Held: ${e.message}`);
    return;
  }
  await send(a, job, next);
}

/** The send itself, and the record of it. next: its row in the line. */
async function send(a, job, next) {
  updateApp(a.id, { status: 'sending' });
  try {
    // Attach the saved copy, so what the Sent view opens later is byte-for-byte what the recruiter got.
    const sentResume = existsSync(a.resume_path) ? snapshotResume(a.resume_path) : a.resume_path;
    const asDraft = deliveryMode() === 'drafts';
    const { messageId, cc } = await deliver({ to: a.to_email, subject: a.subject, body: a.body, resumePath: sentResume, job, cc: ccOf(a), asDraft });
    // A draft counts like a send (caps, repeat checks, Sent): you're expected to send it from your mailbox.
    updateApp(a.id, { status: 'sent', sent_at: now(), message_id: messageId, sent_cc: cc.join(','), sent_resume: sentResume, error: null, hold_kind: null, hold_reason: null, delivered_as: asDraft ? 'draft' : 'send' });
    setJobStatus(a.job_id, 'sent', `resume folder ${a.resume_folder}`);
    logEvent('info', 'sent', a.job_id, `${asDraft ? 'Saved to Drafts' : 'Sent'}: ${a.to_email} with resume folder ${a.resume_folder}${next.priority ? ' (priority)' : ''}`, { messageId });
    try { appendHistory(getApp(a.id), job); }
    catch (e) { logEvent('error', 'history_failed', a.job_id, `Sent, but could not write Sent_History.md: ${e.message}`); }
    startGaps(next.source);
  } catch (e) {
    updateApp(a.id, { status: 'failed', error: e.message });
    setJobStatus(a.job_id, 'failed', e.message);
    logEvent('error', 'send_failed', a.job_id, `Send to ${a.to_email} failed: ${e.message}`);
  }
}

let busy = false;
export function startMailer() {
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { await sendNext(); }
    catch (e) { logEvent('error', 'mailer_error', null, e.message); }
    finally { busy = false; }
  };
  const timer = setInterval(tick, 2_000);
  logEvent('info', 'mailer', null, `Mailer started${isDryRun() ? ' in DRY RUN mode (nothing will be sent)' : ''}${sendingPaused() ? ' — sending is PAUSED' : ''}`);
  // Stopping waits for a send in progress (up to a minute), so a restart never cuts one off halfway.
  return () => {
    clearInterval(timer);
    const t0 = Date.now();
    return new Promise(done => { const wait = () => (!busy || Date.now() - t0 > 60_000 ? done() : setTimeout(wait, 200)); wait(); });
  };
}
