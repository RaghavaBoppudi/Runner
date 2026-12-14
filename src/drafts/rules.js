// Vendor rules — which resume a vendor may get, and whether an email may go out NOW.
// Ported from the Python nvoids-resume-mailer. Checked twice:
//   • when you look at a draft  → shown as notice boxes (draftNotices)
//   • right before each send    → enforced as HOLDS (resolveForSend), one email at a time, so a backlog
//                                 is always judged against what has really gone out so far.
//
// Vendor identity = the exact address, split into name@domain (case-insensitive). abc@cdf.com and
// abc@cvb.com are different vendors; so are abc@cdf.com and abd@cdf.com. Subdomains are not merged.
//
// Order at send time (first that applies wins):
//   1. PERMANENT LOCK  vendor locked to resume folder N → that folder, always. Missing folder or poor fit → HOLD.
//   2. REPOST          same vendor already got this job (same title within DUPLICATE_WINDOW_DAYS, or a JD
//                      ≥ REPOST_SIMILARITY alike within REPOST_COOLDOWN_HOURS) → HOLD (you can "send anyway").
//   3. WEEKLY CAP      MAX_PER_RECIPIENT_PER_WEEK sends to this address since Monday 00:00 → HOLD (next week).
//   4. DAILY CAP       MAX_PER_RECIPIENT_PER_DAY sends to this address today → HOLD (tomorrow, or send anyway).
import { domainToASCII } from 'node:url';
import { config } from '../core/config.js';
import { db, domainOf, fmtLocal, rankingOf, startOfWeek, today } from '../core/db.js';
import { listResumeFiles } from '../matching/resumes.js';
import { blacklistHit } from '../matching/filters.js';
import { cityState } from '../mail/email.js';

// ── Vendor identity ──────────────────────────────────────────────────────────

export function parseVendor(raw) {
  const m = /([^\s<>"'():;,]+)@([^\s<>"'():;,]+)/.exec(String(raw ?? '').replace(/^mailto:/i, ''));
  if (!m) return null;
  const local = m[1].toLowerCase();
  const domain = (domainToASCII(m[2].toLowerCase().replace(/\.$/, '')) || m[2].toLowerCase());
  if (!/\./.test(domain)) return null;
  return { local, domain, address: `${local}@${domain}` };
}

// ── Locks ────────────────────────────────────────────────────────────────────

// An address-level lock (abc@cdf.com) beats a domain-wide one (*@cdf.com).
export function lockFor(address) {
  const v = parseVendor(address);
  if (!v) return null;
  return db.prepare(`SELECT * FROM vendor_locks WHERE domain = ? AND local IN (?, '') ORDER BY local DESC LIMIT 1`).get(v.domain, v.local) ?? null;
}

export const lockLabel = (l) => `${l.local || '*'}@${l.domain}`;

// ── Repost similarity (same JD reposted under a new id) ──────────────────────

const NOISE = /https?:\/\/\S+|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\d+/gi;
const STOP = new Set(['the', 'and', 'for', 'with', 'you', 'will', 'this', 'that', 'from', 'are', 'job', 'role', 'opening',
  'position', 'please', 'send', 'resume', 'email', 'keywords', 'regards', 'thanks']);
// A draft's warning boxes compare its JD with dozens of earlier ones on every draw, and the same JDs come up again for
// the next draft, so each text's words are kept (the cache is emptied when it gets big). Callers never change a set.
const wordCache = new Map();
function coreWords(text, limit = 400) {
  const key = `${limit}:${text ?? ''}`;
  let set = wordCache.get(key);
  if (!set) {
    const words = (String(text ?? '').toLowerCase().replace(NOISE, ' ').match(/[a-z]{3,}/g) ?? []).filter(w => !STOP.has(w));
    set = new Set(words.slice(0, limit));
    if (wordCache.size >= 2000) wordCache.clear();
    wordCache.set(key, set);
  }
  return set;
}
// The core words two postings share, and how many each has.
function overlap(a, b) {
  const A = coreWords(a), B = coreWords(b);
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return { shared, sizeA: A.size, sizeB: B.size };
}
// Jaccard similarity of the two postings' core words (0–1).
export function similarity(a, b) {
  const { shared, sizeA, sizeB } = overlap(a, b);
  return sizeA && sizeB ? shared / (sizeA + sizeB - shared) : 0;
}
// How much of the shorter posting is inside the longer one (0–1). Catches the same job forwarded with a thread,
// a disclaimer or a candidate form wrapped around it, where similarity() drops because of the extra text.
function containment(a, b) {
  const { shared, sizeA, sizeB } = overlap(a, b);
  return sizeA && sizeB ? shared / Math.min(sizeA, sizeB) : 0;
}

// nvoids reposts a job under a new id, and each copy's text carries its own nvoids link and timestamp, so the exact
// JD hash differs and both would be drafted. An open email (draft, held, failed) to the same recruiter with a
// ≥ REPOST_SIMILARITY identical JD is the same requirement: only one of them belongs in the Queue.
const OPEN_ROW = `SELECT a.id, a.status, a.body, a.auto_body, a.to_email, j.id job_id, j.title, j.jd_text, j.source
                  FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status IN ('draft','held','failed')`;
export function openTwins(job) {
  const v = parseVendor(job.recruiter_email); if (!v) return [];
  return db.prepare(`${OPEN_ROW} AND lower(a.to_email) = ? AND j.id != ? ORDER BY j.id DESC LIMIT 50`).all(v.address, job.id)
    .filter(r => similarity(r.jd_text, job.jd_text) >= config.repostSimilarity);
}
// Where an email is, in the words on screen: the Queue's sections (New, Needs attention, Ready, Queued) and Sent.
export const WHERE = {
  draft: 'in Ready, waiting for you to approve', held: 'in Needs attention (held, not sent)', failed: 'in Needs attention (its send failed)',
  queued: 'approved and in Queued, waiting to send', sending: 'being sent right now', sent: 'already sent',
  skipped: 'skipped', expired: 'expired: approved but never sent',
};
export const whereIs = (status) => WHERE[status] ?? status;
// Open: waiting on you (Ready or Needs attention), so it can still be edited, approved or skipped.
const OPEN_STATUSES = new Set(['draft', 'held', 'failed']);
export const isOpen = (status) => OPEN_STATUSES.has(status);
// Something you did to it (pasted it, edited the text, a hold you still have to decide): never replaced by a repost.
export const touched = (r) => r.source === 'manual' || r.status !== 'draft' || r.body !== r.auto_body;
export const repostedAs = (jobId) => `Reposted on nvoids as #${jobId}; the newer posting replaced this draft`;
export const repostOf = (jobId) => `repost of #${jobId}, already in your Queue`;

// Once, at startup: collapse reposts already sitting in the Queue. Per recruiter, newest first, one email per
// requirement survives: the one you touched, else the newest posting. Two you both touched are left alone.
export function collapseOpenReposts() {
  const byTo = new Map();
  for (const r of db.prepare(`${OPEN_ROW} ORDER BY j.id DESC`).all()) {
    const k = String(r.to_email).toLowerCase();
    if (!byTo.has(k)) byTo.set(k, []);
    byTo.get(k).push(r);
  }
  const drop = [];   // [row, why]
  for (const rows of byTo.values()) {
    if (rows.length < 2) continue;
    const keep = [];
    for (const r of rows) {
      const i = keep.findIndex(k => similarity(k.jd_text, r.jd_text) >= config.repostSimilarity);
      if (i < 0) { keep.push(r); continue; }
      const k = keep[i];
      if (!touched(r)) drop.push([r, k.job_id > r.job_id ? repostedAs(k.job_id) : repostOf(k.job_id)]);
      else if (!touched(k)) { drop.push([k, repostOf(r.job_id)]); keep[i] = r; }
    }
  }
  const t = fmtLocal(new Date());
  for (const [r, why] of drop) {
    db.prepare(`UPDATE applications SET status = 'skipped', error = ?, updated_at = ? WHERE id = ?`).run(why, t, r.id);
    db.prepare(`UPDATE jobs SET status = 'filtered_out', status_reason = ?, updated_at = ? WHERE id = ?`).run(why, t, r.job_id);
  }
  return drop.map(([r, why]) => ({ id: r.id, job_id: r.job_id, title: r.title, why }));
}

// Title as a repost key: drop location/visa/contract noise so "AI Engineer - Dallas, TX" == "AI Engineer".
function normTitle(t) {
  return String(t ?? '').toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/\b(?:urgent(?:ly)?|immediate|hiring|need(?:ed)?|requirement|opening|for|job opportunity|looking for)\b/g, ' ')
    .replace(/\s*(?:[|:–-]|\bat\b|\bin\b)\s*(?:remote|hybrid|onsite|on-site|location|local|w2|c2c|contract|[a-z .]+,\s*[a-z]{2}\b).*$/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

// Same title AND the same posting underneath. A recruiter often has two different roles under one title ("AWS AI
// Engineer" for two clients), so the title alone never decides it. Returns '' (not the same job), 'text' (title and
// JD match) or 'title' (title matches and a JD is too short to compare, so the title is all there is to go on).
const MIN_WORDS = 30;
function sameJob(titleA, jdA, titleB, jdB) {
  const nt = normTitle(titleA);
  if (!nt || normTitle(titleB) !== nt) return '';
  if (Math.min(coreWords(jdA).size, coreWords(jdB).size) < MIN_WORDS) return 'title';
  return containment(jdA, jdB) >= config.sameJobContainment ? 'text' : '';
}
const sameJobWhy = (kind) => kind === 'title' ? 'same job title (the job description is too short to compare)' : 'same job title and job description';

// ── History lookups ──────────────────────────────────────────────────────────

const daysAgo = (n) => fmtLocal(new Date(Date.now() - n * 86_400_000));
const hoursAgo = (n) => fmtLocal(new Date(Date.now() - n * 3_600_000));

export function nextMonday() { const d = startOfWeek(); d.setDate(d.getDate() + 7); d.setMinutes(5); return fmtLocal(d); }
export function tomorrow() { const d = new Date(); d.setHours(24, 5, 0, 0); return fmtLocal(d); }

function sentTo(address) {
  return db.prepare(`SELECT a.*, j.title, j.jd_text FROM applications a JOIN jobs j ON j.id = a.job_id
                     WHERE a.status = 'sent' AND lower(a.to_email) = ? ORDER BY a.sent_at DESC`).all(address);
}

const fileOf = (s) => s.resume_path ? ` (${String(s.resume_path).split(/[\\/]/).pop()})` : '';

// Returns { reason, folder } — folder is the resume that recruiter already got, so you can resend the same one.
function findRepost(app, job, { anyTime = false } = {}) {
  const v = parseVendor(app.to_email); if (!v) return null;
  for (const s of sentTo(v.address)) {
    if (s.job_id === job.id) continue;
    const kind = s.sent_at >= daysAgo(config.duplicateWindowDays) ? sameJob(job.title, job.jd_text, s.title, s.jd_text) : '';
    if (kind) {
      const why = sameJobWhy(kind);
      return { id: s.id, folder: s.resume_folder, why: `${why[0].toUpperCase()}${why.slice(1)} within ${config.duplicateWindowDays} days`, reason: `${v.address} already got “${s.title}” on ${s.sent_at} with the ${s.resume_folder} resume${fileOf(s)} (${why} within ${config.duplicateWindowDays} days)` };
    }
    if (anyTime || s.sent_at >= hoursAgo(config.repostCooldownHours)) {
      const sim = similarity(job.jd_text, s.jd_text);
      if (sim >= config.repostSimilarity) {
        return { id: s.id, folder: s.resume_folder, why: `${Math.round(sim * 100)}% identical job description: likely the same job reposted`, reason: `${v.address} got a ${Math.round(sim * 100)}% identical job description on ${s.sent_at} (“${s.title}”) with the ${s.resume_folder} resume${fileOf(s)}: likely the same job posted again` };
      }
    }
  }
  return null;
}

// Free mailboxes are people, not companies: for these only the exact address counts as "the same vendor".
export const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'aol.com', 'icloud.com', 'me.com', 'protonmail.com', 'proton.me', 'zoho.com', 'rediffmail.com', 'gmx.com', 'yandex.com', 'mail.com', 'googlegroups.com']);
// Two parsed vendors are one recruiter: the same address, or the same company domain (never a free-mail domain).
const sameVendor = (a, b) => Boolean(a && b && (a.address === b.address || (a.domain === b.domain && !FREE_MAIL.has(a.domain))));

// The same JD already went to another recruiter at the same vendor company (same email domain): returns
// what was sent, so this one goes out with the same resume. Same JD = same title, or ≥ REPOST_SIMILARITY
// identical text, within DUPLICATE_WINDOW_DAYS. The same recruiter is handled by findRepost (held).
export function sameJdAtVendor(address, job) {
  const v = parseVendor(address); if (!v || FREE_MAIL.has(v.domain)) return null;
  const rows = db.prepare(`SELECT a.id, a.to_email, a.resume_folder, a.sent_at, j.id job_id, j.title, j.jd_text FROM applications a JOIN jobs j ON j.id = a.job_id
                           WHERE a.status = 'sent' AND ${domainOf('a.to_email')} = ? AND lower(a.to_email) != ? AND a.sent_at >= ? ORDER BY a.sent_at DESC LIMIT 200`)
    .all(v.domain, v.address, daysAgo(config.duplicateWindowDays));
  for (const s of rows) {
    if (s.job_id === job.id) continue;
    const kind = sameJob(job.title, job.jd_text, s.title, s.jd_text);
    const sim = kind ? 1 : similarity(job.jd_text, s.jd_text);
    if (kind || sim >= config.repostSimilarity)
      return { id: s.id, folder: s.resume_folder, to_email: s.to_email, sent_at: s.sent_at, title: s.title, how: kind ? sameJobWhy(kind) : `${Math.round(sim * 100)}% identical JD` };
  }
  return null;
}

// An nvoids posting you already applied to through a JD pasted on the Manual tab (#1001+): same title from
// the same vendor company, or ≥ REPOST_SIMILARITY identical text from anyone, within DUPLICATE_WINDOW_DAYS.
function manualMatch(job) {
  const v = parseVendor(job.recruiter_email);
  const rows = db.prepare(`SELECT a.id, a.status, a.to_email, a.resume_folder, a.sent_at, a.queued_at, j.id job_id, j.title, j.jd_text FROM applications a JOIN jobs j ON j.id = a.job_id
                           WHERE j.source = 'manual' AND a.status IN ('sent','queued','sending') AND coalesce(a.sent_at, a.queued_at) >= ?
                           ORDER BY coalesce(a.sent_at, a.queued_at) DESC LIMIT 300`).all(daysAgo(config.duplicateWindowDays));
  for (const m of rows) {
    const sim = similarity(job.jd_text, m.jd_text);
    const kind = sameVendor(v, parseVendor(m.to_email)) ? sameJob(job.title, job.jd_text, m.title, m.jd_text) : '';
    if (kind || sim >= config.repostSimilarity)
      return { ...m, how: sim >= config.repostSimilarity ? `${Math.round(sim * 100)}% identical JD` : `${sameJobWhy(kind)}, same vendor`, when: (m.sent_at ?? m.queued_at).slice(0, 10) };
  }
  return null;
}

function todaysFolder(address) {
  const v = parseVendor(address); if (!v) return null;
  return db.prepare(`SELECT resume_folder FROM applications WHERE status = 'sent' AND lower(to_email) = ? AND sent_at >= ? ORDER BY sent_at LIMIT 1`)
    .get(v.address, today())?.resume_folder ?? null;
}

function dailyCount(address) {
  const v = parseVendor(address); if (!v) return 0;
  return db.prepare(`SELECT COUNT(*) n FROM applications WHERE status = 'sent' AND lower(to_email) = ? AND sent_at >= ?`).get(v.address, today()).n;
}

function weeklyCount(address) {
  const v = parseVendor(address); if (!v) return 0;
  return db.prepare(`SELECT COUNT(*) n FROM applications WHERE status = 'sent' AND lower(to_email) = ? AND sent_at >= ?`)
    .get(v.address, fmtLocal(startOfWeek())).n;
}

// The emails this address got since Monday, oldest first, each named by the location in its subject plus
// the day it went out and the resume attached
// ("Austin, TX", "Remote"). The sent subject is the source of truth; if its location part can't be read,
// the location is worked out from the job the same way the subject is. No location → the role, marked
// "(no location)". Two emails to the same place → the role is added to each so they can be told apart.
const SEND_COLS = `a.id, a.status, a.to_email, a.subject, a.sent_at, a.queued_at, a.resume_folder, j.title, j.location_jd, j.location_listed, j.jd_text`;
// Place and role of a sent email, read from its subject ("<role> - <City, ST> - <name>"), falling back to the job.
function describeSend(r) {
  const tail = config.senderName ? ` - ${config.senderName}` : '';
  let subj = String(r.subject ?? '').trim();
  if (tail && subj.endsWith(tail)) subj = subj.slice(0, -tail.length);
  const cut = subj.lastIndexOf(' - ');
  const last = cut > 0 ? subj.slice(cut + 3).trim() : '';
  const fromJob = cityState(r);
  const looksLikePlace = last && (last === fromJob || /^remote$/i.test(last) || /,\s*[A-Z]{2}$/.test(last));
  const at = r.sent_at ?? r.queued_at ?? '';
  return { id: r.id, status: r.status, to: String(r.to_email ?? '').toLowerCase(), place: looksLikePlace ? last : fromJob,
    role: (looksLikePlace ? subj.slice(0, cut) : subj).trim() || String(r.title ?? '').trim() || 'untitled role',
    folder: r.resume_folder ?? '', sent_at: at, day: whenLabel(at) };
}
// "today", "Mon" within this week, else "Nov 24".
function whenLabel(at) {
  const day = String(at).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  if (day === today()) return 'today';
  const d = new Date(`${day}T12:00:00`);
  return d >= startOfWeek() ? d.toLocaleDateString('en-US', { weekday: 'short' }) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
function sendsById(ids) {
  const want = [...new Set(ids.filter(Boolean))]; if (!want.length) return [];
  return db.prepare(`SELECT ${SEND_COLS} FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id IN (${want.map(() => '?').join(',')}) ORDER BY COALESCE(a.sent_at, a.queued_at)`)
    .all(...want).map(describeSend);
}
function weeklySends(address) {
  const v = parseVendor(address); if (!v) return [];
  const rows = db.prepare(`SELECT ${SEND_COLS} FROM applications a JOIN jobs j ON j.id = a.job_id
                           WHERE a.status = 'sent' AND lower(a.to_email) = ? AND a.sent_at >= ? ORDER BY a.sent_at`)
    .all(v.address, fmtLocal(startOfWeek()));
  const items = rows.map(r => {
    const d = describeSend(r);
    return { ...d, meta: sendMeta(r) };
  });
  const seen = new Map();
  for (const i of items) if (i.place) seen.set(i.place.toLowerCase(), (seen.get(i.place.toLowerCase()) ?? 0) + 1);
  return items.map(i => ({ ...i, dup: Boolean(i.place && seen.get(i.place.toLowerCase()) > 1),
    text: !i.place ? `${i.role} (no location, ${i.meta})` : seen.get(i.place.toLowerCase()) > 1 ? `${i.place} (${i.role}, ${i.meta})` : `${i.place} (${i.meta})` }));
}
// "Mon, agentic resume": the day it went out (or "today") and the resume folder attached.
function sendDay(r) {
  const day = String(r.sent_at ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  return day === today() ? 'today' : new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short' });
}
function sendMeta(r) {
  return [sendDay(r), r.resume_folder ? `${r.resume_folder} resume` : ''].filter(Boolean).join(', ') || 'unknown send';
}
// Text form (held reason, log): one email per line.
function weeklyLine(address) {
  const sends = weeklySends(address);
  return sends.length ? `:\n${sends.map(x => `• ${x.text}`).join('\n')}\n` : '';
}

// Recent sends to others at this address's company, newest first. Looked up once per email (noticeFacts); which of
// them conflicts depends on the resume, so companyConflict picks per resume without asking the database again.
function colleagueSends(address) {
  const v = parseVendor(address); if (!v) return [];
  return db.prepare(`SELECT id, to_email, resume_folder, sent_at FROM applications
                     WHERE status = 'sent' AND ${domainOf('to_email')} = ? AND lower(to_email) != ? AND sent_at >= ?
                     ORDER BY sent_at DESC`).all(v.domain, v.address, daysAgo(config.companyConflictDays));
}
const companyConflict = (colleagues, folder) => colleagues.find(r => r.resume_folder !== folder) ?? null;

export function sentTodayCount() {
  return db.prepare(`SELECT COUNT(*) n FROM applications WHERE status = 'sent' AND sent_at >= ?`).get(today()).n;
}

export function dailyCapSentTodayCount() {
  return db.prepare(`SELECT COUNT(*) n FROM applications a JOIN jobs j ON j.id = a.job_id
                     WHERE a.status = 'sent' AND a.sent_at >= ? AND j.source IS NOT 'manual'`).get(today()).n;
}

// ── What a draft should know before it goes out (nothing blocked here) ──────
// Each notice is one box on the draft card: { key, tone, title, status, notes[], rows[], meter?, held }.
// rows are earlier emails (id, day, place, role, folder, to, tag). An email is listed in one box only: the first
// box that claims it, in the order below, so nothing shows twice. `held` marks the box that explains a hold.
const REUSED_FLAG = /^(?:Same job already sent to |This job already went to )/;   // pipeline note, now drawn from live data as the company box

// Everything the warning boxes need that doesn't depend on which resume the email uses, looked up once per email.
// The Queue builds the boxes for every resume from one set of facts (draftNotices(…, facts) per resume), so the
// Resume menu can swap them instantly; the slow parts (JD similarity) run once, not once per resume.
export function noticeFacts(app, job) {
  const held = app.status === 'held' ? app.hold_kind : null;
  // A draft already held as a repost keeps pointing at that email after the cooldown has passed.
  const rp = findRepost(app, job) ?? (held === 'repost' ? findRepost(app, job, { anyTime: true }) : null);
  const dups = job.jd_hash
    // CROSS JOIN keeps jobs first: the few postings with this hash, not every send checked against the hash.
    ? db.prepare(`SELECT a.id FROM jobs j CROSS JOIN applications a ON a.job_id = j.id
                  WHERE j.jd_hash = ? AND a.status = 'sent' AND a.job_id != ? AND lower(a.to_email) != lower(?) ORDER BY a.sent_at DESC LIMIT 5`)
      .all(job.jd_hash, job.id, app.to_email).map(r => r.id)
    : [];
  return { week: weeklySends(app.to_email), rp, mm: job.source !== 'manual' && manualMatch(job),
    prior: sameJdAtVendor(app.to_email, job), dups, lock: lockFor(app.to_email), colleagues: colleagueSends(app.to_email) };
}

export function draftNotices(app, job, facts = noticeFacts(app, job)) {
  const out = [], used = new Set();
  const held = app.status === 'held' ? app.hold_kind : null;
  const claim = (rows) => rows.filter(r => !used.has(r.id) && used.add(r.id));
  const draftFolder = app.resume_folder;
  const sameTag = (r) => r.folder && r.folder === draftFolder ? 'same resume' : '';
  const { week, rp, mm, prior, dups, lock, colleagues } = facts;

  // 1. This address, this week (also carries the daily limit and the in-week repost check).
  const limit = config.maxPerRecipientPerWeek, perDay = config.maxPerRecipientPerDay;
  const rpInWeek = Boolean(rp && week.some(w => w.id === rp.id));
  const todayN = week.filter(r => r.day === 'today').length;
  const dayFull = todayN >= perDay && !app.override_same_day;
  const repostNote = (r) => `${r.why}.${r.folder && r.folder !== draftFolder ? ` This email uses ${draftFolder}; pick ${r.folder} in the Resume menu to resend the same one.` : ''}${held === 'repost' ? '' : app.override_repost ? ' You chose to send it again, so approving sends it.' : ' If you approve it, it goes to Needs attention so you can choose.'}`;
  if (week.length) {
    const notes = [];
    if (week.length >= limit) notes.push(`Weekly limit reached. ${held === 'weekly_cap' ? 'Choose Send Next Week to send it on Monday.' : 'If you approve it, it goes to Needs attention, where Send Next Week sends it on Monday.'}`);
    else if (dayFull) notes.push(`Daily limit reached: they already got ${todayN === 1 ? 'an email' : `${todayN} emails`} from you today. ${held === 'same_day' ? 'Choose Send Tomorrow, or Send Anyway to send it now.' : 'If you approve it, it goes to Needs attention, where Send Tomorrow sends it tomorrow.'}`);
    if (rpInWeek) notes.push(`Marked “same job”: ${repostNote(rp)}`);
    out.push({ key: 'week', tone: notes.length ? 'bad' : 'info', title: 'Sent to this address this week', meter: { n: week.length, limit },
      status: `${todayN} of ${perDay} today · ${week.length} of ${limit} this week`, notes,
      rows: claim(week).map(r => ({ ...r, tag: rpInWeek && r.id === rp.id ? 'same job' : sameTag(r) })),
      held: held === 'same_day' || held === 'weekly_cap' || (held === 'repost' && rpInWeek) });
  }
  // 2. The same job, sent to this address before this week.
  if (rp && !rpInWeek) {
    out.push({ key: 'repost', tone: 'bad', title: 'Already sent this job to this address', notes: [repostNote(rp)],
      rows: claim(sendsById([rp.id])).map(r => ({ ...r, tag: 'same job' })), held: held === 'repost' });
  }
  // 3. Applied to through Manual.
  if (mm) {
    // Red only when it went to this same recruiter (address, or the same company domain). A different recruiter
    // is yellow: often the same requirement passed through two vendors, which risks a double submission, but not
    // always a mistake — ask who the end client is before approving.
    const sameRecruiter = sameVendor(parseVendor(app.to_email), parseVendor(mm.to_email));
    out.push({ key: 'manual', tone: sameRecruiter ? 'bad' : 'warn',
      title: sameRecruiter ? 'Already sent this job to this recruiter (pasted JD)' : 'Same role pasted earlier, different recruiter',
      notes: sameRecruiter ? [] : ['Two vendors submitting you to the same end client can cause a double submission. Ask this recruiter who the client is before approving.'],
      status: mm.how, rows: claim(sendsById([mm.id])).map(r => ({ ...r, tag: r.status === 'sent' ? 'manual' : 'queued' })) });
  }
  // 4. Others at the same company: the same job (resume reused) and a different resume recently.
  const cc = companyConflict(colleagues, draftFolder);
  const coRows = claim(sendsById([prior?.id, cc?.id])).map(r => ({ ...r, tag: prior && r.id === prior.id ? 'same job' : 'other resume' }));
  if (coRows.length) {
    const notes = [];
    if (prior && coRows.some(r => r.id === prior.id)) notes.push(`Same job (${prior.how}) went out with ${prior.folder}${prior.folder === draftFolder ? ', and this email uses it too' : `; this email uses ${draftFolder}`}.`);
    if (cc && coRows.some(r => r.id === cc.id)) notes.push(`A colleague got ${cc.resume_folder}, a different resume from this email's ${draftFolder}.`);
    out.push({ key: 'company', tone: 'warn', title: 'Sent to someone else at this company', notes, rows: coRows, held: held === 'same_jd_edited' });
  }
  // 5. The same JD through another vendor.
  if (dups.length) {
    const rows = claim(sendsById(dups)).map(r => ({ ...r, tag: 'same JD' }));
    if (rows.length) out.push({ key: 'jd', tone: 'warn', title: 'Same job description sent through another recruiter', notes: ['Two recruiting firms submitting you to the same job can cause a double submission. Ask this recruiter who the client is before approving.'], rows });
  }
  // 6. Lock.
  if (lock) out.push({ key: 'lock', tone: 'warn', title: `Locked to ${lock.resume_folder} (Settings → Resume locks)`, status: lockLabel(lock), notes: lock.reason ? [lock.reason] : [], held: ['lock_missing', 'lock_edited', 'lock_low_fit'].includes(held) });
  // 7. About the posting itself.
  const notes = JSON.parse(app.flags_json || '[]').filter(f => !REUSED_FLAG.test(f));
  if (app.thin) notes.push(`Thin posting: the job description names fewer than ${config.minJdSkills} known skills, so the resume picked is a guess. Check the Resume menu.`);
  if (notes.length) out.push({ key: 'post', tone: 'warn', title: 'Check the posting', status: `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`, notes });
  // A personal mailbox (Gmail and the like) is where most "profile marketing" comes from: they ask for your details,
  // book a "screening call", and the call is a pitch to market your profile. First box, right under a hold's.
  const pv = parseVendor(app.to_email);
  if (pv && FREE_MAIL.has(pv.domain) && pv.domain !== 'googlegroups.com') out.unshift({ key: 'personal', tone: 'warn',
    title: 'Personal email address: may be profile marketing', status: pv.domain,
    notes: [`${pv.address} is a personal ${pv.domain} address, not a company one. Posters on personal addresses often ask for your details and book a “screening call” that turns out to be a pitch to market your profile.`,
      'Before you send details or take the call, ask which client the role is for and which company they work for.'] });
  return out.sort((a, b) => Number(b.held) - Number(a.held));   // the box that explains a hold comes first (stable: the rest keep their order)
}


export function resolveForSend(app, job) {
  let folder = app.resume_folder;
  let path = app.resume_path;
  let rebuild = false;

  const bl = blacklistHit({ ...job, recruiter_email: app.to_email });
  if (bl) return { action: 'hold', kind: 'blacklist', reason: `${app.to_email} is on your Blocked list (“${bl}”), so it was not sent. Skip it, or unblock them in Settings → Blocked and click Retry.` };

  const lock = lockFor(app.to_email);
  if (lock) {
    const file = listResumeFiles().find(f => f.folder === lock.resume_folder);
    if (!file) return { action: 'hold', kind: 'lock_missing', reason: `This recruiter is locked to the ${lock.resume_folder} resume (${lockLabel(lock)}, Settings → Resume locks), but that resume file is missing. Put the file back or change the lock, then click Retry. No other resume will be sent.` };
    if (file.folder !== folder) {
      if (app.body !== app.auto_body) return { action: 'hold', kind: 'lock_edited', reason: `This recruiter is locked to the ${lock.resume_folder} resume (Settings → Resume locks), but this email uses ${folder} and you edited its text. Click Switch to Locked Resume, then check the text.` };
      const fit = rankingOf(app).find(r => r.folder === file.folder);
      if (fit && (fit.keyword ?? fit.score) < config.minMatchScore) return { action: 'hold', kind: 'lock_low_fit', reason: `This recruiter is locked to the ${lock.resume_folder} resume (Settings → Resume locks), which matches this job only ${fit.keyword ?? fit.score}% (your minimum is ${config.minMatchScore}%). It was not sent, and no other resume is used. Change the lock and click Retry, or skip it.` };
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

  const wk = weeklyCount(app.to_email);
  if (wk >= config.maxPerRecipientPerWeek) {
    return { action: 'hold', kind: 'weekly_cap', reason: `${app.to_email} already got ${wk} emails from you this week (your limit is ${config.maxPerRecipientPerWeek}). Send Next Week sends it on Monday${weeklyLine(app.to_email)}` };
  }

  const day = dailyCount(app.to_email);
  if (day >= config.maxPerRecipientPerDay && !app.override_same_day) {
    const tf = todaysFolder(app.to_email);
    return { action: 'hold', kind: 'same_day', todays_folder: tf,
      reason: `${app.to_email} already got ${day === 1 ? 'an email' : `${day} emails`} from you today${tf ? ` (with your ${tf} resume)` : ''}, and your limit is ${config.maxPerRecipientPerDay} a day. Send Tomorrow sends this one tomorrow; Send Anyway sends it now.` };
  }

  return { action: 'send', folder, path, rebuild };
}
