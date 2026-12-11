// Read-only queries shared by several dashboard pages. Page-specific queries live with their page.
import { config } from '../core/config.js';
import { db } from '../core/db.js';
import { queueStatus } from '../mail/mailer.js';
import { auditedRecruiters } from '../mail/recruiter-audit.js';
import { gmailPhones, toldPlaces } from '../mail/told.js';
import { expireStaleDrafts } from '../sources/pipeline.js';
import { mondayYmd } from './format.js';

/** One number from a `SELECT COUNT(*) n …` query. */
export const count = (sql, ...params) => db.prepare(sql).get(...params).n;

/** A LIKE pattern that matches the term literally anywhere (use with ESCAPE '\'). */
export const likeTerm = (term) => `%${term.replace(/[\\%_]/g, '\\$&')}%`;

/** Search words from a query string: lower-cased, at most `max`. */
export const searchTerms = (q, max = 8) => String(q ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, max);

// ── Counts ──────────────────────────────────────────────────────────────────
// Every page asks for these, so they are cached for 2 s. Any POST through the dashboard drops the cache (see guard.js),
// so the page that reloads after a button shows the new state.
let cached = null;
let cachedAt = 0;

export function invalidateCounts() { cached = null; }

export function counts() {
  if (cached && Date.now() - cachedAt < 2_000) return cached;
  expireStaleDrafts();
  const cutoff = new Date(Date.now() - config.priorityWindowMinutes * 60_000).toISOString();
  const scraped = db.prepare(`
    SELECT SUM(a.status = 'draft' AND j.posted_utc >= ?) priority,
           SUM(a.status = 'draft' AND NOT coalesce(j.posted_utc >= ?, 0)) standard,
           SUM(a.status IN ('held','failed')) attention
    FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE a.status IN ('draft','held','failed') AND j.source IS NOT 'manual'`).get(cutoff, cutoff);
  cached = {
    queue: queueStatus(),
    newPostings: scraped.priority ?? 0,
    waiting: scraped.standard ?? 0,
    attention: scraped.attention ?? 0,
    manual: count(`SELECT COUNT(*) n FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status IN ('draft','held','failed') AND j.source = 'manual'`),
    held: count(`SELECT COUNT(*) n FROM applications WHERE status = 'held'`),
    failed: count(`SELECT COUNT(*) n FROM applications WHERE status = 'failed'`),
    week: count(`SELECT COUNT(*) n FROM applications WHERE status = 'sent' AND sent_at >= ?`, mondayYmd()),
    total: count(`SELECT COUNT(*) n FROM applications WHERE status = 'sent'`),
  };
  cachedAt = Date.now();
  return cached;
}

/** Drafts waiting on you, from every source. */
export const pendingCount = (c = counts()) => c.newPostings + c.waiting + c.attention + c.manual;

// ── Recruiters ──────────────────────────────────────────────────────────────

/**
 * Every recruiter Runner knows, as { people: [address…], statuses: Map(address → vendor_status row) }. In order:
 * those you set a status for, then everyone you emailed through Runner (newest first), then anyone you told where you
 * live, then the rest of the recruiters the Gmail audit found in your mail (newest contact first).
 */
export function recruiterRoster() {
  const statuses = new Map(db.prepare(`SELECT * FROM vendor_status`).all().map((s) => [s.address, s]));
  const people = new Set(statuses.keys());
  for (const { addr } of db.prepare(`SELECT lower(to_email) addr FROM applications WHERE status = 'sent' GROUP BY lower(to_email) ORDER BY MAX(sent_at) DESC`).all()) people.add(addr);
  for (const addr of toldPlaces().keys()) people.add(addr);
  for (const { address } of auditedRecruiters()) people.add(address);
  return { statuses, people: [...people] };
}

/** The name a recruiter signs with: from their newest posting that has one, else the name on their emails in Gmail. */
export const recruiterName = (address) =>
  db.prepare(`SELECT recruiter_name FROM jobs WHERE lower(recruiter_email) = ? AND coalesce(recruiter_name, '') != '' ORDER BY id DESC LIMIT 1`)
    .get(address)?.recruiter_name
  ?? db.prepare(`SELECT name FROM recruiter_contacts WHERE address = ? AND coalesce(name, '') != ''`).get(address)?.name
  ?? '';

/** Every recruiter's name at once, the same way as recruiterName: Map(address → name). */
export function recruiterNames() {
  const names = new Map(db.prepare(`SELECT address, name FROM recruiter_contacts WHERE coalesce(name, '') != ''`).all().map((r) => [r.address, r.name]));
  // SQLite returns the name from the row holding MAX(id): the newest posting with one. Postings win over Gmail.
  for (const r of db.prepare(`SELECT lower(recruiter_email) addr, recruiter_name name, MAX(id) FROM jobs WHERE coalesce(recruiter_name, '') != '' GROUP BY 1`).all()) names.set(r.addr, r.name);
  return names;
}

/**
 * Each recruiter's phone: their own Gmail signature if Runner has read one, otherwise the newest of their postings that
 * has one (stored per posting when it is read).
 */
export function recruiterPhones() {
  // SQLite returns the phone from the row holding MAX(id): the newest posting with a number.
  const phones = new Map(db.prepare(`SELECT lower(recruiter_email) addr, recruiter_phone phone, MAX(id) FROM jobs WHERE recruiter_phone != '' GROUP BY 1`)
    .all().map((r) => [r.addr, r.phone]));
  for (const [addr, phone] of gmailPhones()) phones.set(addr, phone);
  return phones;
}
