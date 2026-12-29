// Whether a job already went out: to the same recruiter, to someone else at their company, or from a JD you pasted.
import { config } from '../core/config.js';
import { db, domainOf } from '../core/db.js';
import { fileName } from '../core/paths.js';
import { ago, fmtLocal, HOUR } from '../core/time.js';
import { FREE_MAIL, parseVendor, sameVendor } from '../recruiters/address.js';
import { sameJob, sameJobWhy, similarity } from './similarity.js';

/** Where "Same job again" (Settings) starts, in calendar days: 1 covers today and yesterday, whatever the hour. 0 turns it off. */
export function repeatWindowStart() {
  const d = new Date();
  if (config.duplicateWindowDays) { d.setDate(d.getDate() - config.duplicateWindowDays); d.setHours(0, 0, 0, 0); }
  return fmtLocal(d);
}
const withinWindow = () => `within ${config.duplicateWindowDays} ${config.duplicateWindowDays === 1 ? 'day' : 'days'}`;
function sentTo(address) {
  return db.prepare(`SELECT a.*, j.title, j.jd_text FROM applications a JOIN jobs j ON j.id = a.job_id
                     WHERE a.status = 'sent' AND lower(a.to_email) = ? ORDER BY a.sent_at DESC`).all(address);
}

const fileOf = (s) => s.resume_path ? ` (${fileName(s.resume_path)})` : '';

// Returns { reason, folder } — folder is the resume that recruiter already got, so you can resend the same one.
export function findRepost(app, job, { anyTime = false } = {}) {
  const v = parseVendor(app.to_email); if (!v) return null;
  for (const s of sentTo(v.address)) {
    if (s.job_id === job.id) continue;
    const kind = s.sent_at >= repeatWindowStart() ? sameJob(job.title, job.jd_text, s.title, s.jd_text) : '';
    if (kind) {
      const why = sameJobWhy(kind);
      return { id: s.id, folder: s.resume_folder, why: `${why[0].toUpperCase()}${why.slice(1)} ${withinWindow()}`, reason: `${v.address} already got “${s.title}” on ${s.sent_at} with the ${s.resume_folder} resume${fileOf(s)} (${why} ${withinWindow()})` };
    }
    if (anyTime || s.sent_at >= ago(config.repostCooldownHours * HOUR)) {
      const sim = similarity(job.jd_text, s.jd_text);
      if (sim >= config.repostSimilarity) {
        return { id: s.id, folder: s.resume_folder, why: `${Math.round(sim * 100)}% identical job description: likely the same job reposted`, reason: `${v.address} got a ${Math.round(sim * 100)}% identical job description on ${s.sent_at} (“${s.title}”) with the ${s.resume_folder} resume${fileOf(s)}: likely the same job posted again` };
      }
    }
  }
  return null;
}

// The same JD already went to another recruiter at the same vendor company (same email domain): returns
// what was sent, so this one goes out with the same resume. Same JD = same title, or ≥ 70%
// identical text, within the repeat window (Settings). The same recruiter is handled by findRepost (held).
export function sameJdAtVendor(address, job) {
  const v = parseVendor(address); if (!v || FREE_MAIL.has(v.domain)) return null;
  const rows = db.prepare(`SELECT a.id, a.to_email, a.resume_folder, a.sent_at, j.id job_id, j.title, j.jd_text FROM applications a JOIN jobs j ON j.id = a.job_id
                           WHERE a.status = 'sent' AND ${domainOf('a.to_email')} = ? AND lower(a.to_email) != ? AND a.sent_at >= ? ORDER BY a.sent_at DESC LIMIT 200`)
    .all(v.domain, v.address, repeatWindowStart());
  for (const s of rows) {
    if (s.job_id === job.id) continue;
    const kind = sameJob(job.title, job.jd_text, s.title, s.jd_text);
    const sim = kind ? 1 : similarity(job.jd_text, s.jd_text);
    if (kind || sim >= config.repostSimilarity)
      return { id: s.id, folder: s.resume_folder, to_email: s.to_email, sent_at: s.sent_at, how: kind ? sameJobWhy(kind) : `${Math.round(sim * 100)}% identical JD` };
  }
  return null;
}

// An nvoids posting you already applied to through a JD you pasted (#1001+): same title from
// the same vendor company, or ≥ 70% identical text from anyone, within the repeat window (Settings).
export function manualMatch(job) {
  const v = parseVendor(job.recruiter_email);
  const rows = db.prepare(`SELECT a.id, a.status, a.to_email, a.resume_folder, a.sent_at, a.queued_at, j.id job_id, j.title, j.jd_text FROM applications a JOIN jobs j ON j.id = a.job_id
                           WHERE j.source = 'manual' AND a.status IN ('sent','queued','sending') AND coalesce(a.sent_at, a.queued_at) >= ?
                           ORDER BY coalesce(a.sent_at, a.queued_at) DESC LIMIT 300`).all(repeatWindowStart());
  for (const m of rows) {
    const sim = similarity(job.jd_text, m.jd_text);
    const kind = sameVendor(v, parseVendor(m.to_email)) ? sameJob(job.title, job.jd_text, m.title, m.jd_text) : '';
    if (kind || sim >= config.repostSimilarity)
      return { ...m, how: sim >= config.repostSimilarity ? `${Math.round(sim * 100)}% identical JD` : `${sameJobWhy(kind)}, same vendor` };
  }
  return null;
}
