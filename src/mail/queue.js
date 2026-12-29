// The send line: approved emails in the order they go out, and whether sending is paused. mailer.js takes from it.
import { config } from '../core/config.js';
import { db, getState, logEvent, setJobStatus, setState, updateApp } from '../core/db.js';
import { isDryRun } from '../core/delivery.js';
import { ago, MINUTE, now, today } from '../core/time.js';
import { dailyCapSentTodayCount, sentTodayCount } from '../drafts/sent-counts.js';

export function isPriority(job) {
  if (!job?.posted_utc) return false;
  return Date.now() - Date.parse(job.posted_utc) < config.priorityWindowMinutes * MINUTE;
}

export const sendingPaused = () => getState('send_paused', '0') === '1';
export function setSendingPaused(on) {
  setState('send_paused', on ? '1' : '0');
  logEvent('info', on ? 'sending_paused' : 'sending_resumed', null, on ? 'Sending paused by you' : 'Sending resumed');
}

// Approved emails that didn't go out on the day you approved them (daily cap, bot off) are old postings by
// the next day, so they expire instead of crowding out fresh ones. "Send tomorrow" / "Send next week"
// choices (send_after set) are kept: you picked that day on purpose.
let expiredCheckedAt = 0;
function expireStale() {
  if (Date.now() - expiredCheckedAt < 30_000) return;   // called on every page load; once per 30s is plenty
  expiredCheckedAt = Date.now();
  const stale = db.prepare(`SELECT id, job_id, to_email FROM applications
                            WHERE status = 'queued' AND send_after IS NULL AND queued_at < ?`).all(`${today()} 00:00:00`);
  for (const a of stale) {
    updateApp(a.id, { status: 'expired', error: 'Approved on an earlier day but not sent that day (daily cap reached, or Runner was off), so it expired unsent: the posting is old now' });
    setJobStatus(a.job_id, 'expired', 'approved but not sent the same day');
  }
  if (stale.length) logEvent('info', 'expired', null, `${stale.length} queued email(s) from an earlier day expired unsent; today's queue only has fresh approvals`);
}

export function queuedInOrder() {
  expireStale();
  const rows = db.prepare(`SELECT a.*, j.posted_utc, j.source, j.title, j.company, j.recruiter_name, j.scraped_at FROM applications a JOIN jobs j ON j.id = a.job_id
                           WHERE a.status = 'queued' AND (a.send_after IS NULL OR a.send_after <= ?) ORDER BY a.queued_at, a.id`).all(now());
  const manual = r => Number(r.source === 'manual');   // JDs you checked yourself jump the whole queue
  return rows.map(r => ({ ...r, priority: isPriority(r) })).sort((a, b) => manual(b) - manual(a) || Number(b.priority) - Number(a.priority) || (b.priority ? String(b.posted_utc ?? '').localeCompare(String(a.posted_utc ?? '')) : 0));
}

// Every approval waits at least this long before it can go out, so a wrong recruiter, resume or location can still be
// caught with Stop (the toast after Approve, or Stop and Edit in Queued). approved_at is set by Approve and by every
// hold decision that puts an email back in the line.
const APPROVE_GRACE_MS = 10_000;
const pastGrace = (row) => !row.approved_at || row.approved_at <= ago(APPROVE_GRACE_MS);
/** The queue the sender may take from now: in line, and approved at least APPROVE_GRACE_MS ago. */
export const readyToSend = () => queuedInOrder().filter(pastGrace);

export const queueStatus = () => ({
  paused: sendingPaused(), sentToday: sentTodayCount(), dailyCapSentToday: dailyCapSentTodayCount(), cap: config.dailySendCap, dryRun: isDryRun(),
});
