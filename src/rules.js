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
//   3. SAME-DAY        same vendor already got a DIFFERENT resume today → HOLD (use today's resume / tomorrow).
//   4. WEEKLY CAP      MAX_PER_RECIPIENT_PER_WEEK sends to this address since Monday 00:00 → HOLD (next week).
import { domainToASCII } from 'node:url';
import { config } from './config.js';
import { db, fmtLocal, today } from './db.js';
import { listResumeFiles } from './resumes.js';
import { blacklistHit } from './filters.js';
import { cityState } from './email.js';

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
function coreWords(text, limit = 400) {
  const words = (String(text ?? '').toLowerCase().replace(NOISE, ' ').match(/[a-z]{3,}/g) ?? []).filter(w => !STOP.has(w));
  return new Set(words.slice(0, limit));
}
export function similarity(a, b) {
  const A = coreWords(a), B = coreWords(b);
  if (!A.size || !B.size) return 0;
  let inter = 0; for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

// Title as a repost key: drop location/visa/contract noise so "AI Engineer - Dallas, TX" == "AI Engineer".
function normTitle(t) {
  return String(t ?? '').toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/\b(?:urgent(?:ly)?|immediate|hiring|need(?:ed)?|requirement|opening|for|job opportunity|looking for)\b/g, ' ')
    .replace(/\s*(?:[|:–-]|\bat\b|\bin\b)\s*(?:remote|hybrid|onsite|on-site|location|local|w2|c2c|contract|[a-z .]+,\s*[a-z]{2}\b).*$/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

// ── History lookups ──────────────────────────────────────────────────────────

const daysAgo = (n) => fmtLocal(new Date(Date.now() - n * 86_400_000));
const hoursAgo = (n) => fmtLocal(new Date(Date.now() - n * 3_600_000));

function startOfWeek() {             // Monday 00:00 local
  const d = new Date(); d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}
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
  const nt = normTitle(job.title);
  for (const s of sentTo(v.address)) {
    if (s.job_id === job.id) continue;
    if (nt && normTitle(s.title) === nt && s.sent_at >= daysAgo(config.duplicateWindowDays)) {
      return { id: s.id, folder: s.resume_folder, why: `Same job title within ${config.duplicateWindowDays} days`, reason: `${v.address} already got “${s.title}” on ${s.sent_at} with resume folder ${s.resume_folder}${fileOf(s)} (same job title within ${config.duplicateWindowDays} days)` };
    }
    if (anyTime || s.sent_at >= hoursAgo(config.repostCooldownHours)) {
      const sim = similarity(job.jd_text, s.jd_text);
      if (sim >= config.repostSimilarity) {
        return { id: s.id, folder: s.resume_folder, why: `${Math.round(sim * 100)}% identical job description: likely the same job reposted`, reason: `${v.address} got a ${Math.round(sim * 100)}% identical job description on ${s.sent_at} (“${s.title}”) with resume folder ${s.resume_folder}${fileOf(s)} — likely the same job reposted` };
      }
    }
  }
  return null;
}

// Free mailboxes are people, not companies: for these only the exact address counts as "the same vendor".
const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'aol.com', 'icloud.com', 'me.com', 'protonmail.com', 'proton.me', 'zoho.com', 'rediffmail.com', 'gmx.com', 'yandex.com', 'mail.com', 'googlegroups.com']);

// The same JD already went to another recruiter at the same vendor company (same email domain): returns
// what was sent, so this one goes out with the same resume. Same JD = same title, or ≥ REPOST_SIMILARITY
// identical text, within DUPLICATE_WINDOW_DAYS. The same recruiter is handled by findRepost (held).
export function sameJdAtVendor(address, job) {
  const v = parseVendor(address); if (!v || FREE_MAIL.has(v.domain)) return null;
  const nt = normTitle(job.title);
  const rows = db.prepare(`SELECT a.id, a.to_email, a.resume_folder, a.sent_at, j.id job_id, j.title, j.jd_text FROM applications a JOIN jobs j ON j.id = a.job_id
                           WHERE a.status = 'sent' AND lower(a.to_email) LIKE ? AND lower(a.to_email) != ? AND a.sent_at >= ? ORDER BY a.sent_at DESC LIMIT 200`)
    .all(`%@${v.domain}`, v.address, daysAgo(config.duplicateWindowDays));
  for (const s of rows) {
    if (s.job_id === job.id) continue;
    const sameTitle = nt && normTitle(s.title) === nt;
    const sim = sameTitle ? 1 : similarity(job.jd_text, s.jd_text);
    if (sameTitle || sim >= config.repostSimilarity)
      return { id: s.id, folder: s.resume_folder, to_email: s.to_email, sent_at: s.sent_at, title: s.title, how: sameTitle ? 'same job title' : `${Math.round(sim * 100)}% identical JD` };
  }
  return null;
}

// An nvoids posting you already applied to through a JD pasted on the Manual tab (#1001+): same title from
// the same vendor company, or ≥ REPOST_SIMILARITY identical text from anyone, within DUPLICATE_WINDOW_DAYS.
function manualMatch(job) {
  const v = parseVendor(job.recruiter_email);
  const nt = normTitle(job.title);
  const rows = db.prepare(`SELECT a.id, a.status, a.to_email, a.resume_folder, a.sent_at, a.queued_at, j.id job_id, j.title, j.jd_text FROM applications a JOIN jobs j ON j.id = a.job_id
                           WHERE j.source = 'manual' AND a.status IN ('sent','queued','sending') AND coalesce(a.sent_at, a.queued_at) >= ?
                           ORDER BY coalesce(a.sent_at, a.queued_at) DESC LIMIT 300`).all(daysAgo(config.duplicateWindowDays));
  for (const m of rows) {
    const mv = parseVendor(m.to_email);
    const sameVendor = v && mv && (mv.address === v.address || (mv.domain === v.domain && !FREE_MAIL.has(v.domain)));
    const sim = similarity(job.jd_text, m.jd_text);
    if ((sameVendor && nt && normTitle(m.title) === nt) || sim >= config.repostSimilarity)
      return { ...m, how: sim >= config.repostSimilarity ? `${Math.round(sim * 100)}% identical JD` : 'same title, same vendor', when: (m.sent_at ?? m.queued_at).slice(0, 10) };
  }
  return null;
}

function todaysFolder(address) {
  const v = parseVendor(address); if (!v) return null;
  return db.prepare(`SELECT resume_folder FROM applications WHERE status = 'sent' AND lower(to_email) = ? AND sent_at >= ? ORDER BY sent_at LIMIT 1`)
    .get(v.address, today())?.resume_folder ?? null;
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

function companyConflict(address, folder) {
  const v = parseVendor(address); if (!v) return null;
  return db.prepare(`SELECT id, to_email, resume_folder, sent_at FROM applications
                     WHERE status = 'sent' AND lower(to_email) LIKE ? AND lower(to_email) != ? AND resume_folder != ? AND sent_at >= ?
                     ORDER BY sent_at DESC LIMIT 1`).get(`%@${v.domain}`, v.address, folder, daysAgo(config.companyConflictDays)) ?? null;
}

export function sentTodayCount() {
  return db.prepare(`SELECT COUNT(*) n FROM applications WHERE status = 'sent' AND sent_at >= ?`).get(today()).n;
}

export function dailyCapSentTodayCount() {
  return db.prepare(`SELECT COUNT(*) n FROM applications a JOIN jobs j ON j.id = a.job_id
                     WHERE a.status = 'sent' AND a.sent_at >= ? AND j.source IS NOT 'manual'`).get(today()).n;
}

// ── Warnings shown on a draft (nothing blocked here) ─────────────────────────

// ── What a draft should know before it goes out (nothing blocked here) ──────
// Each notice is one box on the draft card: { key, tone, title, status, notes[], rows[], meter?, held }.
// rows are earlier emails (id, day, place, role, folder, to, tag). An email is listed in one box only: the first
// box that claims it, in the order below, so nothing shows twice. `held` marks the box that explains a hold.
const REUSED_FLAG = /^Same job already sent to /;   // pipeline note, now drawn from live data as the company box

export function draftNotices(app, job) {
  const out = [], used = new Set();
  const held = app.status === 'held' ? app.hold_kind : null;
  const claim = (rows) => rows.filter(r => !used.has(r.id) && used.add(r.id));
  const draftFolder = app.resume_folder;
  const sameTag = (r) => r.folder && r.folder === draftFolder ? 'same resume' : '';

  // 1. This address, this week (also carries the same-day and in-week repost checks).
  const limit = config.maxPerRecipientPerWeek;
  const week = weeklySends(app.to_email);
  // A draft already held as a repost keeps pointing at that email after the cooldown has passed.
  const rp = findRepost(app, job) ?? (held === 'repost' ? findRepost(app, job, { anyTime: true }) : null);
  const rpInWeek = Boolean(rp && week.some(w => w.id === rp.id));
  const tf = todaysFolder(app.to_email);
  const sameDay = Boolean(tf && tf !== draftFolder && !app.override_same_day);
  const repostNote = (r) => `${r.why}.${r.folder && r.folder !== draftFolder ? ` This draft uses ${draftFolder}; pick ${r.folder} in the Resume menu to resend the same one.` : ''}${held === 'repost' ? '' : ' It will be held at send time.'}`;
  if (week.length) {
    const notes = [];
    if (sameDay) notes.push(`Got your ${tf} resume today and this draft uses ${draftFolder}. ${held === 'same_day' ? 'Choose' : 'It will be held so you can choose'}: Send Anyway, use the same resume, or send tomorrow.`);
    if (rpInWeek) notes.push(`Marked “same job”: ${repostNote(rp)}`);
    if (week.length >= limit) notes.push('Weekly limit reached: this one waits for next week.');
    out.push({ key: 'week', tone: notes.length ? 'bad' : 'info', title: 'Sent to this address this week', meter: { n: week.length, limit },
      status: `${week.length} of ${limit}${week.length >= limit ? ' · full' : ''}`, notes,
      rows: claim(week).map(r => ({ ...r, tag: rpInWeek && r.id === rp.id ? 'same job' : sameTag(r) })),
      held: held === 'same_day' || held === 'weekly_cap' || (held === 'repost' && rpInWeek) });
  }
  // 2. The same job, sent to this address before this week.
  if (rp && !rpInWeek) {
    out.push({ key: 'repost', tone: 'bad', title: 'Already sent this job to this address', notes: [repostNote(rp)],
      rows: claim(sendsById([rp.id])).map(r => ({ ...r, tag: 'same job' })), held: held === 'repost' });
  }
  // 3. Applied to through Manual.
  const mm = job.source !== 'manual' && manualMatch(job);
  if (mm) {
    out.push({ key: 'manual', tone: 'bad', title: 'Already applied through Manual', status: mm.how,
      rows: claim(sendsById([mm.id])).map(r => ({ ...r, tag: r.status === 'sent' ? 'manual' : 'queued' })), showTo: true });
  }
  // 4. Others at the same company: the same job (resume reused) and a different resume recently.
  const prior = sameJdAtVendor(app.to_email, job);
  const cc = companyConflict(app.to_email, draftFolder);
  const coRows = claim(sendsById([prior?.id, cc?.id])).map(r => ({ ...r, tag: prior && r.id === prior.id ? 'same job' : 'other resume' }));
  if (coRows.length) {
    const notes = [];
    if (prior && coRows.some(r => r.id === prior.id)) notes.push(`Same job (${prior.how}) went out with ${prior.folder}${prior.folder === draftFolder ? ', and this draft uses it too' : `; this draft uses ${draftFolder}`}.`);
    if (cc && coRows.some(r => r.id === cc.id)) notes.push(`A colleague got ${cc.resume_folder}, a different resume from this draft's ${draftFolder}.`);
    out.push({ key: 'company', tone: 'warn', title: 'Sent to someone else at this company', notes, rows: coRows, showTo: true, held: held === 'same_jd_edited' });
  }
  // 5. The same JD through another vendor.
  if (job.jd_hash) {
    const dups = db.prepare(`SELECT a.id FROM applications a JOIN jobs j ON j.id = a.job_id
                             WHERE j.jd_hash = ? AND a.status = 'sent' AND a.job_id != ? AND lower(a.to_email) != lower(?) ORDER BY a.sent_at DESC LIMIT 5`)
      .all(job.jd_hash, job.id, app.to_email).map(r => r.id);
    const rows = claim(sendsById(dups)).map(r => ({ ...r, tag: 'same JD' }));
    if (rows.length) out.push({ key: 'jd', tone: 'bad', title: 'Same job description sent through another vendor', notes: ['A second vendor submitting you to the same job can cause a double submission.'], rows, showTo: true });
  }
  // 6. Lock.
  const lock = lockFor(app.to_email);
  if (lock) out.push({ key: 'lock', tone: 'warn', title: `Locked to ${lock.resume_folder}`, status: lockLabel(lock), notes: lock.reason ? [lock.reason] : [], held: ['lock_missing', 'lock_edited', 'lock_low_fit'].includes(held) });
  // 7. About the posting itself.
  const notes = JSON.parse(app.flags_json || '[]').filter(f => !REUSED_FLAG.test(f));
  if (app.thin) notes.push(`Thin posting: the JD names fewer than ${config.minJdSkills} known skills, so the resume pick is a guess`);
  if (notes.length) out.push({ key: 'post', tone: 'warn', title: 'Check the posting', status: `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`, notes });
  return out.sort((a, b) => Number(b.held) - Number(a.held));   // the box that explains a hold comes first
}

export function weeklyLimit() { return config.maxPerRecipientPerWeek; }

export function resolveForSend(app, job) {
  let folder = app.resume_folder;
  let path = app.resume_path;
  let rebuild = false;

  const bl = blacklistHit({ ...job, recruiter_email: app.to_email });
  if (bl) return { action: 'hold', kind: 'blacklist', reason: `${app.to_email} matches your blacklist (“${bl}”). Not sent.` };

  const lock = lockFor(app.to_email);
  if (lock) {
    const file = listResumeFiles().find(f => f.folder === lock.resume_folder);
    if (!file) return { action: 'hold', kind: 'lock_missing', reason: `Vendor is LOCKED to resume folder ${lock.resume_folder} (${lockLabel(lock)}), but that folder/file is missing. Fix the lock or restore the file. No other resume will be sent.` };
    if (file.folder !== folder) {
      if (app.body !== app.auto_body) return { action: 'hold', kind: 'lock_edited', reason: `Vendor is LOCKED to resume folder ${lock.resume_folder}, but this draft uses folder ${folder} and you edited its text. Switch to the locked resume and re-check the text.` };
      const fit = JSON.parse(app.ranking_json || '[]').find(r => r.folder === file.folder);
      if (fit && (fit.keyword ?? fit.score) < config.minMatchScore) return { action: 'hold', kind: 'lock_low_fit', reason: `Vendor is LOCKED to resume folder ${lock.resume_folder}, which covers this job only ${fit.keyword ?? fit.score}% (minimum ${config.minMatchScore}). Not sent; no other resume is substituted.` };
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
      if (app.body !== app.auto_body) return { action: 'hold', kind: 'same_jd_edited', reason: `${prior.to_email} (same company) got this job (${prior.how}) on ${prior.sent_at} with resume folder ${prior.folder}, but this draft uses folder ${folder} and you edited its text. Switch to folder ${prior.folder} and re-check the text.` };
      folder = file.folder; path = file.path; rebuild = true;
    }
  }

  const tf = todaysFolder(app.to_email);
  if (tf && tf !== folder && !app.override_same_day) {
    return { action: 'hold', kind: 'same_day', todays_folder: tf,
      reason: `${app.to_email} already got your ${tf} resume today. Send this one anyway with ${folder} (a different requirement), use the same resume, or send it tomorrow.` };
  }

  const wk = weeklyCount(app.to_email);
  if (wk >= config.maxPerRecipientPerWeek) {
    return { action: 'hold', kind: 'weekly_cap', reason: `${app.to_email} already got ${wk} emails from you this week (the limit is ${config.maxPerRecipientPerWeek})${weeklyLine(app.to_email)}` };
  }

  return { action: 'send', folder, path, rebuild };
}
