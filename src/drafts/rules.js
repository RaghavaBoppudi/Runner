// Vendor rules — which resume a vendor may get, and whether an email may go out NOW.
// Ported from the Python nvoids-resume-mailer. Checked twice:
//   • when you look at a draft  → shown as notices (notices.js)
//   • right before each send    → enforced as HOLDS (resolveForSend), one email at a time, so a backlog
//                                 is always judged against what has really gone out so far.
//
// Vendor identity = the exact address, split into name@domain (case-insensitive). abc@cdf.com and
// abc@cvb.com are different vendors; so are abc@cdf.com and abd@cdf.com. Subdomains are not merged.
//
// Order at send time (first that applies wins):
//   1. PERMANENT LOCK  vendor locked to resume folder N → that folder, always. Missing folder or poor fit → HOLD.
//   2. REPOST          same vendor already got this job (same title within the repeat window (Settings), or a JD
//                      ≥ 70% alike within 3 hours) → HOLD (you can "send anyway").
//   3. WEEKLY CAP      your weekly limit (Settings) of sends to this address since Monday 00:00 → HOLD (next week).
//   4. DAILY CAP       your daily limit (Settings) of sends to this address today → HOLD (tomorrow, or send anyway).
import { config } from '../core/config.js';
import { fmtLocal, startOfWeek, today } from '../core/time.js';
import { keywordFit, rankingOf } from '../matching/ranking.js';
import { listResumeFiles } from '../matching/resume-library.js';
import { blacklistHit } from '../recruiters/blocklist.js';
import { lockFor, lockLabel } from '../recruiters/locks.js';
import { weeklyLine } from './past-sends.js';
import { findRepost, sameJdAtVendor } from './repeats.js';
import { sentSince, todaysFolder } from './sent-counts.js';

export function resolveForSend(app, job) {
  let folder = app.resume_folder;
  let path = app.resume_path;
  let rebuild = false;

  const bl = blacklistHit({ ...job, recruiter_email: app.to_email });
  if (bl) return { action: 'hold', kind: 'blacklist', reason: `${app.to_email} is on your Blocked list (“${bl}”), so it was not sent. Skip it, or unblock them in Settings → Blocked and click Retry.` };

  const lock = lockFor(app.to_email);
  if (lock) {
    const file = listResumeFiles().find(f => f.folder === lock.resume_folder);
    if (!file) return { action: 'hold', kind: 'lock_missing', reason: `This recruiter is locked to the ${lock.resume_folder} resume (${lockLabel(lock)}, Settings → Resumes), but that resume file is missing. Put the file back or change the lock, then click Retry. No other resume will be sent.` };
    if (file.folder !== folder) {
      if (app.body !== app.auto_body) return { action: 'hold', kind: 'lock_edited', reason: `This recruiter is locked to the ${lock.resume_folder} resume (Settings → Resumes), but this email uses ${folder} and you edited its text. Click Switch to Locked Resume, then check the text.` };
      const fit = rankingOf(app).find(r => r.folder === file.folder);
      if (fit && keywordFit(fit) < config.minMatchScore) return { action: 'hold', kind: 'lock_low_fit', reason: `This recruiter is locked to the ${lock.resume_folder} resume (Settings → Resumes), which matches this job only ${keywordFit(fit)}% (your minimum is ${config.minMatchScore}%). It was not sent, and no other resume is used. Change the lock and click Retry, or skip it.` };
      folder = file.folder; path = file.path; rebuild = true;
    }
  }

  if (!app.override_repost) {
    const rp = findRepost(app, job);
    if (rp) return { action: 'hold', kind: 'repost', reason: rp.reason, todays_folder: rp.folder && rp.folder !== folder ? rp.folder : null };
  }

  // Same JD, same vendor company, new recruiter: send the resume that company already has for this job.
  const prior = !lock && sameJdAtVendor(app.to_email, job);
  if (prior && prior.folder !== folder) {
    const file = listResumeFiles().find(f => f.folder === prior.folder);
    if (file) {
      if (app.body !== app.auto_body) return { action: 'hold', kind: 'same_jd_edited', reason: `${prior.to_email} at the same company got this job (${prior.how}) on ${prior.sent_at} with the ${prior.folder} resume, but this email uses ${folder} and you edited its text. Click Back to Ready, pick ${prior.folder} in the Resume menu, and check the text.` };
      folder = file.folder; path = file.path; rebuild = true;
    }
  }

  const wk = sentSince(app.to_email, fmtLocal(startOfWeek()));
  if (wk >= config.maxPerRecipientPerWeek) {
    return { action: 'hold', kind: 'weekly_cap', reason: `${app.to_email} already got ${wk} emails from you this week (your limit is ${config.maxPerRecipientPerWeek}). Send Next Week sends it on Monday${weeklyLine(app.to_email)}` };
  }

  const day = sentSince(app.to_email, today());
  if (day >= config.maxPerRecipientPerDay && !app.override_same_day) {
    const tf = todaysFolder(app.to_email);
    return { action: 'hold', kind: 'same_day', todays_folder: tf,
      reason: `${app.to_email} already got ${day === 1 ? 'an email' : `${day} emails`} from you today${tf ? ` (with your ${tf} resume)` : ''}, and your limit is ${config.maxPerRecipientPerDay} a day. Send Tomorrow sends this one tomorrow; Send Anyway sends it now.` };
  }

  return { action: 'send', folder, path, rebuild };
}
