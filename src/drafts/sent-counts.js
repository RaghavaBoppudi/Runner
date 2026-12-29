// How much has gone out: today in all, and lately to one recruiter or their company.
import { config } from '../core/config.js';
import { db, domainOf } from '../core/db.js';
import { ago, DAY, today } from '../core/time.js';
import { FREE_MAIL, parseVendor } from '../recruiters/address.js';

/** Emails this address got since a local time (or a day). */
export function sentSince(address, since) {
  const v = parseVendor(address); if (!v) return 0;
  return db.prepare(`SELECT COUNT(*) n FROM applications WHERE status = 'sent' AND lower(to_email) = ? AND sent_at >= ?`).get(v.address, since).n;
}

/** The resume this address got first today, or null. */
export function todaysFolder(address) {
  const v = parseVendor(address); if (!v) return null;
  return db.prepare(`SELECT resume_folder FROM applications WHERE status = 'sent' AND lower(to_email) = ? AND sent_at >= ? ORDER BY sent_at LIMIT 1`)
    .get(v.address, today())?.resume_folder ?? null;
}

// Recent sends to others at this address's company, newest first. Looked up once per email (noticeFacts); which of
// them conflicts depends on the resume, so companyConflict picks per resume without asking the database again.
export function colleagueSends(address) {
  const v = parseVendor(address); if (!v || FREE_MAIL.has(v.domain)) return [];   // two Gmail addresses aren't colleagues
  return db.prepare(`SELECT id, to_email, resume_folder, sent_at FROM applications
                     WHERE status = 'sent' AND ${domainOf('to_email')} = ? AND lower(to_email) != ? AND sent_at >= ?
                     ORDER BY sent_at DESC`).all(v.domain, v.address, ago(config.companyConflictDays * DAY));
}
export const companyConflict = (colleagues, folder) => colleagues.find(r => r.resume_folder !== folder) ?? null;

export function sentTodayCount() {
  return db.prepare(`SELECT COUNT(*) n FROM applications WHERE status = 'sent' AND sent_at >= ?`).get(today()).n;
}

export function dailyCapSentTodayCount() {
  return db.prepare(`SELECT COUNT(*) n FROM applications a JOIN jobs j ON j.id = a.job_id
                     WHERE a.status = 'sent' AND a.sent_at >= ? AND j.source IS NOT 'manual'`).get(today()).n;
}
