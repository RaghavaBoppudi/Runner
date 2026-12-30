// Formatting shared by every page: dates in this Mac's local time, numbers, and the quieter display version of a
// posting's title. Nothing here queries the database.
import { fmtLocal, parseLocal, startOfWeek } from '../core/time.js';

/** A local date as YYYY-MM-DD. */
export const ymd = (d) => fmtLocal(d).slice(0, 10);

/** The Monday that starts this calendar week, as YYYY-MM-DD. */
export const mondayYmd = () => ymd(startOfWeek());

// One formatter each, made once: toLocaleString with options builds a new Intl formatter on every call, which made
// date formatting the costliest part of drawing long lists (2,000 Sent rows, the heatmap's days).
const SHORT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const MONTH_DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const NUMBER = new Intl.NumberFormat('en-US');

/** "Dec 3, 1:32 PM", or '' for a missing or unreadable time. */
export function shortWhen(ts) {
  const d = parseLocal(ts);
  return Number.isNaN(d.getTime()) ? '' : SHORT.format(d);
}

/** "Dec 3, 1:32 PM · 2 days ago" (with the year once it is another one), or '' for a missing or unreadable time. */
export function whenAgo(ts) {
  const d = parseLocal(ts), today = new Date();
  if (Number.isNaN(d.getTime())) return '';
  const days = Math.max(0, Math.round((new Date(today).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86_400_000));
  const since = days === 0 ? 'today' : days === 1 ? 'yesterday' : days < 60 ? `${days} days ago` : `${Math.round(days / 30.4)} months ago`;
  return `${d.getFullYear() === today.getFullYear() ? SHORT.format(d) : DAY.format(d)} · ${since}`;
}

/** "Dec 3" for a local timestamp or a Date. */
export const monthDay = (when) => MONTH_DAY.format(when instanceof Date ? when : parseLocal(when));

/** "Dec 3, 2026" for a YYYY-MM-DD day. */
export const dayLabel = (iso) => DAY.format(new Date(`${iso}T00:00:00`));

export const fmtN = (n) => NUMBER.format(Number(n));

/** Whole minutes since a local timestamp, or null when there is none. */
export const minutesSince = (ts) => (ts ? Math.round((Date.now() - parseLocal(ts).getTime()) / 60_000) : null);

/**
 * When a posting went up, in this Mac's time ("posted Dec 3, 1:32 PM"). nvoids' own text ("03:02 AM 04-Dec-26") is in
 * India time, so it can read as tomorrow; it is only the fallback.
 */
export function postedWhen(job) {
  const t = job.posted_utc ? Date.parse(job.posted_utc) : NaN;
  if (Number.isFinite(t)) return `posted ${SHORT.format(new Date(t))}`;
  return job.posted_raw ? `posted ${String(job.posted_raw).replace(/\s+/g, ' ').trim()}` : '';
}

/** "5m", "3h", "2d": how long a draft's posting has been up (or since the draft was made). */
export function age(row) {
  const t = row.posted_utc ? Date.parse(row.posted_utc) : parseLocal(row.created_at).getTime();
  if (!t) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60_000));
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

/** Where the job is: as its description says, else as the site listed it. */
export const jobLocation = (job) => job.location_jd || job.location_listed;

/** When a listing appeared: nvoids' posting time, or when it was pasted / scraped. */
export const listedAt = (row) => (row.posted_utc && Date.parse(row.posted_utc)) || parseLocal(row.scraped_at).getTime() || 0;

/** A tel: link for a US number written "(212) 555-0123" or "(212) 555-0123 ext. 45", or one with its own country code ("+91 …"). */
export function telHref(phone) {
  const [num, ext] = String(phone).split(' ext. ');
  return `tel:+${num.startsWith('+') ? '' : '1'}${num.replace(/\D/g, '')}${ext ? `,${ext}` : ''}`;
}

export const capitalize = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// ── Display titles ──────────────────────────────────────────────────────────
// nvoids titles carry separators and shouting ("|| Hot Requirement || ASAP"); lists and cards show a quieter version.
// Search, the subject line, links and the job description keep the original.
const TITLE_NOISE = /\b(?:high\s+priority|hot\s+requirement|urgent\s+(?:requirement|need|opening)|immediate\s+(?:need|requirement|joiners?)|urgent|asap|share\s+(?:suitable\s+)?profiles?|we\s+are\s+hiring|hiring\s+for|hiring|requirement\s+for)\b/gi;

export function cleanTitle(title) {
  const raw = String(title ?? '').replace(/\s+/g, ' ').trim();
  const s = raw.replace(/\s*(?:\|\||\||::|•|\s_\s|\s[-–—]\s|\s:\s)\s*/g, ' · ')
    .replace(/(^|·)\s*location\s*[-:–]\s*/gi, '$1 ')        // "· Location- Wilmington" → "· Wilmington"
    .replace(/\(([^)]{36,})\)/g, '')                        // long parentheticals are requirements, not the role
    .replace(/\bvisa\s*:\s*\/?\s*(?=·|$)/gi, '')
    .replace(TITLE_NOISE, '')
    .replace(/!+/g, '')
    .replace(/\s*:\s*(?=·|$)/g, '')
    .replace(/(?:\s*·\s*){2,}/g, ' · ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s·:,\-–]+|[\s·:,\-–]+$/g, '');
  return s.length >= 3 ? s : raw;
}

const placeKey = (t) => String(t ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * The title without the place, when the line under it already names that place ("Lead AI Engineer · Columbus, OH ·
 * Hybrid" over "Columbus, OH · …" reads "Lead AI Engineer · Hybrid"). The role itself, the first part, always stays.
 */
export function titleWithoutPlace(title, location) {
  const where = placeKey(location);
  if (!where) return title;
  return title.split(' · ').filter((part, i) => i === 0 || !placeKey(part) || !where.includes(placeKey(part))).join(' · ');
}
