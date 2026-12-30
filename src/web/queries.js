// Read-only queries shared by several dashboard pages. Page-specific queries live with their page.
import { db } from '../core/db.js';
import { queueStatus } from '../mail/queue.js';
import '../recruiters/phones.js';   // makes recruiter_phones_typed, read below
import '../gmail/recruiter-audit.js';   // makes recruiter_contacts, read below
import { shownDraftsSql } from '../core/listing-window.js';
import { toldPlaces } from '../gmail/told/store.js';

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

/** { queue: the mailer's status, pending: emails waiting on you (what the Queue lists), failed: sends that failed }. */
export function counts() {
  if (cached && Date.now() - cachedAt < 2_000) return cached;
  const shown = shownDraftsSql();
  const open = db.prepare(`
    SELECT COUNT(*) pending, coalesce(SUM(a.status = 'failed'), 0) failed
    FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE a.status IN ('draft','held','failed') AND ${shown.sql}`).get(...shown.params);
  cached = { queue: queueStatus(), pending: open.pending, failed: open.failed };
  cachedAt = Date.now();
  return cached;
}

// ── Recruiters ──────────────────────────────────────────────────────────────

/**
 * Every recruiter Runner knows, as { people: [address…], statuses: Map(address → vendor_status row) }. In order:
 * those you set a status for, then everyone you emailed through Runner (newest first), then anyone you told where you
 * live or typed a phone number for, then the rest of the recruiters the Gmail audit found in your mail (newest contact first).
 */
export function recruiterRoster() {
  const statuses = new Map(db.prepare(`SELECT * FROM vendor_status`).all().map((s) => [s.address, s]));
  const people = new Set(statuses.keys());
  for (const { addr } of db.prepare(`SELECT lower(to_email) addr FROM applications WHERE status = 'sent' GROUP BY lower(to_email) ORDER BY MAX(sent_at) DESC`).all()) people.add(addr);
  for (const addr of toldPlaces().keys()) people.add(addr);
  for (const { address } of db.prepare(`SELECT address FROM recruiter_phones_typed ORDER BY updated_at DESC`).all()) people.add(address);
  for (const { address } of db.prepare(`SELECT address FROM recruiter_contacts ORDER BY last_at DESC`).all()) people.add(address);
  return { statuses, people: [...people] };
}

// Names and phones are looked up one address at a time through idx_jobs_recruiter_lower and idx_jobs_phone_lower
// (src/core/db.js): for the recruiters on the list that is far cheaper than grouping every posting Runner has ever read
// by address. A name is from their newest posting that has one, else the name on their emails in Gmail; a phone is
// the one you typed, else their own Gmail signature if Runner has read one, else the newest of their postings that has one.
const NAME = `coalesce((SELECT recruiter_name FROM jobs WHERE lower(recruiter_email) = e.value AND coalesce(recruiter_name, '') != '' ORDER BY id DESC LIMIT 1),
  (SELECT name FROM recruiter_contacts c WHERE c.address = e.value AND coalesce(c.name, '') != ''), '')`;
const PHONE = `coalesce((SELECT phone FROM recruiter_phones_typed t WHERE t.address = e.value),
  (SELECT phone FROM recruiter_phones p WHERE p.address = e.value),
  (SELECT recruiter_phone FROM jobs WHERE lower(recruiter_email) = e.value AND recruiter_phone != '' ORDER BY id DESC LIMIT 1), '')`;
const DETAILS = db.prepare(`SELECT e.value address, ${NAME} name, ${PHONE} phone FROM json_each(?) e`);

/** Name and phone of each of these recruiters (lower-cased addresses), in one query: Map(address → { name, phone }). */
export const recruiterDetails = (addresses) => new Map(DETAILS.all(JSON.stringify(addresses)).map((r) => [r.address, { name: r.name, phone: r.phone }]));

/** One recruiter's name and phone, as recruiterDetails. */
export const recruiterDetail = (address) => recruiterDetails([address]).get(address);

/** The name a recruiter signs with, or ''. */
/** The email that went out last: its posting's title and when. */
export const lastSent = () => db.prepare(`SELECT j.title, a.sent_at FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status = 'sent' ORDER BY a.sent_at DESC LIMIT 1`).get() ?? null;

export const recruiterName = (address) => recruiterDetail(address).name;
