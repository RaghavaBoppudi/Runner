// Submissions: every RTR (right to represent) a recruiter has emailed you, and what you sent back.
//
// Read from Gmail, read-only, the same way as the recruiter audit: the first pass reads your whole history a few
// hundred emails at a time and keeps its place by IMAP UID; later passes read only what's new.
//
// An email counts as an RTR when it is to you, from someone who isn't you or on your Cc list (your own recruiters
// send RTRs too, and those aren't submissions), isn't automated or a mailing list, and says "RTR" or "right to
// represent" in its subject or text. One row per sender and role: the same role from the same sender again (a new
// thread) adds to its count; the same role from a different sender is its own row, flagged on the page, since two
// vendors submitting you to one job can get you rejected.
//
// For each RTR, Runner then reads everything that belongs to it: the thread, and separate emails between you and that
// sender's company from 3 days before to 2 weeks after. Your emails with attachments (other than a lone resume) are
// "docs sent". Theirs give the Status: whether they asked for your I-94 or said they couldn't pull it, and whether you
// then sent an I-94 copy ("RTR sent - unable to pull i94 - sent i94 copies"). From that reply it reads where you told them you live (the email's own text,
// or the skill matrix you attached: .docx, .xlsx or a text PDF), and, from a scanned picture or PDF of your driver's
// licence, the state it was issued in (core/ocr.js: on this Mac only, nothing is uploaded).
import { createHash } from 'node:crypto';
import mammoth from 'mammoth';
import { config, emailConfigured } from '../core/config.js';
import { db, fmtLocal, getState, logEvent, now, setState } from '../core/db.js';
import { OCR_TYPES, ocrText } from '../core/ocr.js';
import { xlsxTables } from '../core/xlsx.js';
import { extractPhone } from '../sources/nvoids.js';
import { FREE_MAIL } from '../drafts/rules.js';
import { getCcEmails } from './cc.js';
import { bodyOf, gmailAfter, htmlToText, withAllMail } from './gmail.js';
import { licenseState } from './license.js';
import { cityState } from './place.js';
import { headerMap, isAutomated, isBulk } from './recruiter-audit.js';
import { NAMES_ROLE, findRole } from './role.js';
import { escapeRegExp } from '../core/text.js';
import { findStatement, gmailPhoneFor, ownHtml, ownText, toldHistory } from './told.js';
import { aiRead } from './submissions-ai.js';

db.exec(`
CREATE TABLE IF NOT EXISTS submissions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  sender          TEXT NOT NULL,                  -- lowercase address the RTR came from
  sender_name     TEXT,
  origin          TEXT,                           -- an RTR one of your recruiters passed on: who it really came from (the quote's "… wrote:")
  origin_name     TEXT,
  role            TEXT NOT NULL,
  role_key        TEXT NOT NULL,                  -- role, lowercase, letters and digits only: what "same role" means
  client          TEXT,                           -- "Client: …" in the RTR, when it names one
  vendor_company  TEXT,                           -- the sender's company, from their signature (else their email domain)
  prime_vendor    TEXT,                           -- "Implementation Partner: …" / "Prime Vendor: …" in the RTR
  resume_used     TEXT,                           -- the resume file you sent them
  pp_asked        INTEGER,                        -- they asked for your passport number
  diploma_sent_at TEXT,                           -- you sent a diploma / degree copy
  job_location    TEXT,                           -- where the job is, when the RTR says
  subject         TEXT,
  phone           TEXT,                           -- from the sender's signature in the RTR
  first_at        TEXT NOT NULL,                  -- local time of the first RTR for this role from this sender
  last_at         TEXT NOT NULL,                  -- … and of the newest
  rtr_count       INTEGER NOT NULL DEFAULT 1,     -- threads with an RTR for this role from this sender
  thread_id       TEXT,                           -- Gmail thread of the newest RTR
  thread_at       TEXT,                           -- when that thread's RTR came
  message_id      TEXT,                           -- Message-ID of the newest RTR, for the Gmail link
  docs_at         TEXT,                           -- your reply with attachments: when
  docs_message_id TEXT,
  docs_files      TEXT,                           -- its attachment names, comma-separated
  told            TEXT,                           -- where you told them you live, from that reply or its skill matrix
  told_quote      TEXT,
  told_source     TEXT,                           -- email | <attachment name>
  dl_state        TEXT,                           -- state on the licence you attached (OCR), 'TX'
  dl_city         TEXT,
  dl_file         TEXT,
  dl_quote        TEXT,                           -- the licence lines the state and city were read from
  i94             TEXT,                           -- they asked for your I-94 ('asked') or couldn't pull it ('unable')
  i94_sent_at     TEXT,                           -- you sent an I-94 copy
  status          TEXT,                           -- "RTR sent - unable to pull i94 - DL, visa and i94 copy sent"
  role_found      TEXT,                           -- the role from the email the RTR replied to, or Claude, when the RTR doesn't name it
  role_location   TEXT,                           -- where the job is: "Location:" in the RTR or the email it replied to
  docs_kinds      TEXT,                           -- what you sent: 'dl,visa,i94,diploma,passport,matrix,resume,details,other'
  ai              TEXT,                           -- Claude's reading (submissions-ai.js), as JSON, when it's on
  no_rtr          INTEGER,                        -- found from your sent mail: you sent them documents, and no RTR came
  checked_at      TEXT,                           -- last look for your reply
  updated_at      TEXT NOT NULL,
  UNIQUE(sender, role_key)
);
CREATE TABLE IF NOT EXISTS submission_files (
  key    TEXT PRIMARY KEY,                        -- <Message-ID>#<part>: one attachment already read
  result TEXT NOT NULL                            -- what it told, as JSON (readAttachment)
);
-- Your Notes, by Gmail thread, so they survive Runner reading your mail again with new rules (rows are rebuilt then).
CREATE TABLE IF NOT EXISTS submission_notes (
  thread_id  TEXT PRIMARY KEY,
  notes      TEXT NOT NULL,
  ip_client  TEXT,                                -- the IP / client you typed in
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS submission_threads (
  thread_id     TEXT PRIMARY KEY,                 -- one row per Gmail thread already counted
  submission_id INTEGER NOT NULL
);`);
// Columns added after the table first shipped.
for (const [col, type] of [['i94', 'TEXT'], ['i94_sent_at', 'TEXT'], ['status', 'TEXT'], ['dl_quote', 'TEXT'], ['origin', 'TEXT'], ['origin_name', 'TEXT'],
  ['vendor_company', 'TEXT'], ['prime_vendor', 'TEXT'], ['resume_used', 'TEXT'], ['pp_asked', 'INTEGER'], ['diploma_sent_at', 'TEXT'],
  ['role_found', 'TEXT'], ['role_location', 'TEXT'], ['docs_kinds', 'TEXT'], ['ai', 'TEXT'], ['no_rtr', 'INTEGER']]) {
  if (!db.prepare(`PRAGMA table_info(submissions)`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE submissions ADD COLUMN ${col} ${type}`);
}
if (!db.prepare(`PRAGMA table_info(submission_notes)`).all().some((c) => c.name === 'ip_client')) db.exec(`ALTER TABLE submission_notes ADD COLUMN ip_client TEXT`);

// Gmail's search, wide; isRtr below decides. Your own mail is left out here and again by address.
const QUERY = '{rtr "right to represent" "right-to-represent"} -from:me -in:chats -category:social -category:forums';
const RTR = /\brtr\b|right[\s-]+to[\s-]+represent/i;
// Bump when the rules change, so the next pass reads all your mail again with them.
const RULES_VERSION = 10;

const BATCH = 100, PER_PASS = 500, LOOKUPS_PER_PASS = 20;
const CATCH_UP_SECONDS = 5, IDLE_MINUTES = 15;   // short waits while the first read is still going
const DOCS_BEFORE_DAYS = 3;        // separate emails count from this long before the RTR (documents sometimes go first)…
const DOCS_WITHIN_DAYS = 14;       // …to this long after it
const KEEP_LOOKING_DAYS = 14;      // an RTR is looked at again (documents, I-94 back and forth) for this long
const RECHECK_MINUTES = 30;
const MAX_ATTACHMENT = 15 << 20;   // bytes; bigger files are listed but not read
const MAX_TEXT = 20_000;

export const isRtr = (subject, text) => RTR.test(String(subject ?? '')) || RTR.test(String(text ?? '').slice(0, MAX_TEXT));

// Words in an RTR subject that aren't the role: the RTR itself and what comes with it.
const SUBJECT_NOISE = /\b(?:rtr|rto|right[\s-]+to[\s-]+represent(?:ation)?|rate\s+confirmation|pay\s+rate|confirm(?:ation)?(?:\s+of)?|declaration|request(?:ed)?|needed|required|urgent|as\s+discussed|please|the)\b/gi;
const tidyRole = (r) => String(r ?? '').replace(/[*_#>]+/g, ' ').replace(/^(?:[\s:\-–|,.&]|\b(?:for|of|and|with|at|in)\b)+|[\s:\-–|,.&]+$/gi, '').replace(/\s+/g, ' ').trim();
const ROLE_ISH = /\b(?:eng|engineer|developer|scientist|architect|analyst|lead|manager|consultant|fde|specialist|programmer|admin(?:istrator)?)\b/i;

/**
 * The role an RTR is for: the posting parser on the subject (without "RTR", "Rate confirmation" and your own name),
 * then on the email's text (quote marks and bold stars taken out), else 'Role not named'. Never your name, never "( )".
 */
export function rtrRole(subject, text, me = config.senderName) {
  return shortRole(rawRole(subject, text, me));
}
// A subject used whole as the role ("Coforge / American Airlines - Final Round In Person Interview Senior AI Engineer"):
// keep the job title at its end. Short roles pass through.
const ROLE_NOUN = String.raw`(?:engineer|developer|scientist|architect|analyst|consultant|manager|lead|specialist|programmer|administrator|fde)s?`;
const NOT_ROLE_WORDS = /\b(?:final|round|in[\s-]+person|interview|virtual|onsite|f2f|submission|update|urgent|immediate|need|needed|requirement)\b/gi;
export function shortRole(raw) {
  // "AI/ML Developer Location: Philadelphia PA": the next label ran into the role.
  const role = raw.replace(/\s+(?:job\s+)?(?:location|client|duration|rate|visa|type)\s*[:\-–].*$/i, '').trim() || raw;
  if (role.split(/\s+/).length <= 6) return role;
  const t = role.replace(NOT_ROLE_WORDS, ' ').replace(/\s+/g, ' ');
  const senior = [...t.matchAll(new RegExp(String.raw`(?:sr|jr|senior|junior|lead|staff|principal|chief|head)\.?\s+(?:[\w/+&.-]+\s+){0,3}?${ROLE_NOUN}\b`, 'gi'))].at(-1);
  const plain = [...t.matchAll(new RegExp(String.raw`(?:[A-Za-z][\w/+&.-]*\s+){0,2}${ROLE_NOUN}\b`, 'gi'))].at(-1);
  return tidyRole((senior ?? plain)?.[0] ?? role);
}
function rawRole(subject, text, me) {
  const names = [me, ...String(me ?? '').split(/\s+/)].filter((n) => n && n.length > 2).map(escapeRegExp);
  const meRe = names.length ? new RegExp(`\\b(?:${names.join('|')})\\b`, 'gi') : null;
  const isMe = (r) => Boolean(meRe && r.replace(meRe, '').replace(/[^a-z]/gi, '').length === 0);
  let title = String(subject ?? '').replace(/^(?:\s*(?:re|fwd?|fw)\s*:\s*)+/i, '');
  if (meRe) title = title.replace(meRe, ' ');
  title = title.replace(SUBJECT_NOISE, ' ').replace(/\(\s*\)|\[\s*\]/g, ' ').replace(/[*#]+/g, ' ')
    .replace(/\s*(?:\|\||::|\s(?:ll|II)\s|[|_]|#{2,})\s*/g, ' - ').replace(/(?:\s*-\s*){2,}/g, ' - ');
  title = tidyRole(title);
  const body = String(text ?? '').slice(0, MAX_TEXT).replace(/^[ \t]*(?:>[ \t]?)+/gm, '').replace(/\*+/g, '');
  // A role starts with a capital ("based access controls" is a sentence's tail) and isn't you or the RTR itself.
  const ok = (r) => r && /^[A-Z0-9]/.test(r) && /[a-z]/i.test(r) && !isMe(r) && !RTR.test(r) ? r : '';
  const subjectRole = ok(tidyRole(findRole({ title, jd_text: '' })));
  if (subjectRole) return subjectRole;
  // "Job Title: Senior AI Engineer", or the RTR form's own sentence: "… to represent you … for the position of X".
  const named = ok(tidyRole(labelled(body, ROLE_LABEL).replace(/\s+(?:at|with|for)\s+.*$|\s*[(,].*$/i, '')))
    || ok(tidyRole(/represent\s+(?:me|you)\b[^\n]{0,160}?\b(?:position|role|job|opening)\s+(?:of|as|for|titled)\s+(?:an?\s+|the\s+)?([^,.;\n()]{3,60})/i.exec(body)?.[1]));
  if (named) return named;
  const bodyRole = ok(tidyRole(findRole({ title: '', jd_text: body })));
  if (bodyRole) return bodyRole;
  const head = tidyRole(title.split(/\s+-\s+/)[0]);
  if (head && (NAMES_ROLE(head) || ROLE_ISH.test(head)) && !isMe(head)) return head;
  return 'Role not named';
}
export const roleKey = (role) => String(role).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// A labelled value in the RTR: "End Client: Delta Airlines", "Implementation Partner - Xebia", "for CLIENT: T-Mobile".
const labelled = (text, label) => {
  const m = new RegExp(String.raw`(?:^|[\s(|,;])(?:${label})\s*(?:name)?\s*[:\-–]+\s*([^\n|;]{2,80})`, 'im').exec(String(text ?? '').replace(/[*_]+/g, '').slice(0, MAX_TEXT));
  return m ? m[1].replace(/\s{2,}.*$|\s+(?:location|rate|duration|role|position|job)\s*[:\-–].*$/i, '').replace(/[.,\s]+$/, '').trim() : '';
};
const CLIENT_LABEL = String.raw`end\s+client|client`;
const ROLE_LABEL = String.raw`job\s+title|position\s+title|title\s+of\s+the\s+(?:position|role)|position|role|job\s+role`;
const LOCATION_LABEL = String.raw`job\s+location|work\s+location|location`;
/** Where the job is, from a "Location:" line: "Tampa, FL and Colorado". '' when there's none. */
export function roleLocationIn(text) {
  const t = String(text ?? '').replace(/^[ \t]*(?:>[ \t]?)+/gm, '');
  const place = labelled(t, LOCATION_LABEL).replace(/\s+(?:client|duration|rate|role|position|job\s+title|visa|type)\b.*$/i, '').trim();
  // Not a place: "TBD", or the next label run in ("Exp:", "Duration: 12 months").
  const clean = place.replace(/\s*\b[A-Za-z][\w ]{0,15}:.*$/, '').trim();
  return clean && !/^(?:tbd|n\/?a|-+)$/i.test(clean) ? clean.slice(0, 60) : '';
}
const PRIME_LABEL = String.raw`prime\s+vendor|implementation\s+partner|implementing\s+partner|implementation\s+vendor|\bIP\b|prime`;
/** { client, prime } from an RTR: labels first; "Client: Tech Mahindra / Cisco" is partner / client. */
export function partiesIn(text) {
  let client = labelled(text, CLIENT_LABEL), prime = labelled(text, PRIME_LABEL);
  const both = /^(.{2,40}?)\s*\/\s*(.{2,40})$/.exec(client);
  if (both && !prime) [prime, client] = [both[1].trim(), both[2].trim()];
  return { client: client.slice(0, 60), prime: prime.slice(0, 60) };
}
export const clientIn = (text) => partiesIn(text).client;

const COMPANY_WORD = /\b(?:inc|llc|l\.l\.c|corp(?:oration)?|ltd|limited|technologies|technology|tech|solutions|systems|consulting|consultants|group|global|software|services|infotech|infosystems|labs|staffing|partners|enterprises)\b\.?/i;
const NOT_COMPANY = /@|https?:|www\.|\d{3}.*\d{4}|client|implementation|position|role\b|c2c|w2|rate|duration|location|confidential|disclaimer|unsubscribe|recruit(?:er|ing)\s*$/i;
/**
 * The sender's company: the line in their signature that reads like one ("GTech LLC", "Brillas Technologies Inc"),
 * else their email domain ("greattechglobal.com" → "Greattechglobal"). Free-mail senders have no company.
 */
export function companyOf(ownWordsText, address) {
  const lines = String(ownWordsText ?? '').split('\n').map((l) => l.replace(/^[\s|•\-–]+|[\s|•]+$/g, '').trim()).filter(Boolean);
  for (const line of lines.slice(-15)) {
    if (line.length <= 60 && COMPANY_WORD.test(line) && !NOT_COMPANY.test(line) && line.split(/\s+/).length <= 7) return line.replace(/\s*\|.*$/, '');
  }
  const domain = String(address ?? '').split('@')[1] ?? '';
  if (!domain || FREE_MAIL.has(domain)) return '';
  const label = domain.split('.').slice(-2, -1)[0] ?? '';
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : '';
}

const people = (list) => (list ?? []).map((p) => ({ address: String(p.address ?? '').trim().toLowerCase(), name: String(p.name ?? '').trim() }))
  .filter((p) => p.address.includes('@'));

// Your own addresses: mailbox, sender, and other addresses of yours the recruiter audit learned. Not the Cc list: RTRs
// from your recruiters are kept too, and sorted at read time (submissionRows), so adding or removing someone in
// Settings → Cc re-sorts the page at once, with nothing to re-read.
const selves = () => new Set([config.mailUser, config.senderEmail, ...JSON.parse(getState('recruiter_audit_aliases', '[]'))]
  .map((a) => String(a ?? '').trim().toLowerCase()).filter(Boolean));
const ccSet = () => new Set(getCcEmails().map((a) => a.trim().toLowerCase()));

/**
 * Who an RTR passed along really came from: the newest quoted header ("On Tue, Dec 15 at 8:49 PM Sachin L <s@x.com>
 * wrote:" or "From: Sachin L <s@x.com>") whose address isn't the forwarder's, yours, or automated. { address, name } or null.
 */
export function quotedOrigin(text, skip = new Set()) {
  const re = /^[ \t>]*(?:On\s[^\n]{4,200}?\s([^<>\n]*?)\s*<([^<>\s@]+@[^<>\s]+)>\s*wrote:|From:\s*([^<>\n]*?)\s*[<\[](?:mailto:)?([^<>\s@\]]+@[^<>\s\]]+)[>\]])/gim;
  // Gmail wraps a long "On … <address> wrote:" line; put it back on one line first.
  const t = String(text ?? '').replace(/<\s*\n[ \t>]*/g, '<');
  for (const m of t.matchAll(re)) {
    const address = (m[2] ?? m[4]).toLowerCase();
    if (skip.has(address) || isAutomated(address)) continue;
    const name = (m[1] ?? m[3] ?? '').replace(/^.*\b(?:AM|PM|\d{1,2}:\d{2})\s*,?\s*/i, '').replace(/["']/g, '').trim();
    return { address, name };
  }
  return null;
}

// ── Recording an RTR ────────────────────────────────────────────────────────

const threadSeen = db.prepare(`SELECT submission_id FROM submission_threads WHERE thread_id = ?`);
const bySenderRole = db.prepare(`SELECT * FROM submissions WHERE sender = ? AND role_key = ?`);

/**
 * Adds one RTR email (already known to be one) to the table. rtr: { sender, name, subject, text, at, messageId,
 * threadId, phone }. Returns 'new' | 'repeat' | 'seen'.
 */
export function recordRtr(rtr) {
  if (rtr.threadId && threadSeen.get(rtr.threadId)) return 'seen';   // another email in a thread already counted
  const role = rtrRole(rtr.subject, rtr.text);
  // A passed-along RTR is keyed by who it came from too, so two vendors' RTRs relayed by one recruiter stay apart.
  // An RTR that doesn't name its role is its own row (its role is looked for later, in the email it replied to).
  const unnamed = role === 'Role not named';
  const key = `${rtr.noRtr ? 'no rtr: ' : ''}${unnamed ? `role not named${rtr.threadId ? ` #${rtr.threadId}` : ''}` : roleKey(role)}${rtr.origin ? ` via ${rtr.origin}` : ''}`;
  const existing = bySenderRole.get(rtr.sender, key);
  const parties = partiesIn(rtr.text);
  let id, result;
  if (existing) {
    const newer = rtr.at >= existing.last_at;
    db.prepare(`UPDATE submissions SET rtr_count = rtr_count + 1, first_at = min(first_at, :at), last_at = max(last_at, :at),
                thread_id = CASE WHEN :newer THEN :threadId ELSE thread_id END, thread_at = CASE WHEN :newer THEN :at ELSE thread_at END,
                message_id = CASE WHEN :newer THEN :messageId ELSE message_id END, subject = CASE WHEN :newer THEN :subject ELSE subject END,
                phone = coalesce(phone, :phone), client = coalesce(nullif(client, ''), :client), job_location = coalesce(nullif(job_location, ''), :place),
                prime_vendor = coalesce(nullif(prime_vendor, ''), :prime), vendor_company = coalesce(nullif(vendor_company, ''), :company),
                sender_name = CASE WHEN :newer AND :name != '' THEN :name ELSE sender_name END, checked_at = CASE WHEN :newer THEN NULL ELSE checked_at END,
                updated_at = :now WHERE id = :id`)
      .run({ at: rtr.at, newer: newer ? 1 : 0, threadId: rtr.threadId ?? null, messageId: rtr.messageId ?? null, subject: rtr.subject ?? '',
        phone: rtr.phone || null, client: parties.client, prime: parties.prime, company: rtr.company ?? '', place: cityState({ title: rtr.subject, jd_text: rtr.text }) || '', name: rtr.name ?? '', now: now(), id: existing.id });
    id = existing.id; result = 'repeat';
  } else {
    id = db.prepare(`INSERT INTO submissions (sender, sender_name, origin, origin_name, role, role_key, client, prime_vendor, vendor_company, job_location, subject, phone, first_at, last_at, thread_id, thread_at, message_id, no_rtr, updated_at)
                     VALUES (:sender, :name, :origin, :originName, :role, :key, :client, :prime, :company, :place, :subject, :phone, :at, :at, :threadId, :at, :messageId, :noRtr, :now)`)
      .run({ sender: rtr.sender, name: rtr.name ?? '', origin: rtr.origin ?? null, originName: rtr.originName ?? null, role, key, client: parties.client, prime: parties.prime, company: rtr.company ?? '', place: cityState({ title: rtr.subject, jd_text: rtr.text }) || '',
        subject: rtr.subject ?? '', phone: rtr.phone || null, at: rtr.at, threadId: rtr.threadId ?? null, messageId: rtr.messageId ?? null, noRtr: rtr.noRtr ? 1 : null, now: now() }).lastInsertRowid;
    result = 'new';
  }
  if (rtr.threadId) db.prepare(`INSERT OR IGNORE INTO submission_threads (thread_id, submission_id) VALUES (?, ?)`).run(rtr.threadId, id);
  return result;
}

// ── Attachments ─────────────────────────────────────────────────────────────

/** A message's attachments from its bodyStructure: [{ part, name, type, size }]. */
export function attachmentsOf(node, out = []) {
  if (!node) return out;
  const name = node.dispositionParameters?.filename ?? node.parameters?.name ?? '';
  if (!node.childNodes?.length && (node.disposition === 'attachment' || (name && !/^text\//.test(node.type ?? ''))))
    out.push({ part: node.part ?? '1', name: name || 'attachment', type: node.type ?? '', size: node.size ?? 0 });
  for (const c of node.childNodes ?? []) attachmentsOf(c, out);
  return out;
}

// Files that read like a skill matrix or candidate form come first, a resume last: its location line is weaker.
const formFirst = (a) => (/skill|matrix|\bsm\b|candidate|detail|form|submission/i.test(a.name) ? 0 : /resume|\bcv\b/i.test(a.name) ? 2 : 1);

async function download(client, uid, part) {
  const { content } = await client.download(uid, part, { uid: true });
  const chunks = [];
  for await (const c of content) chunks.push(c);
  return Buffer.concat(chunks);
}

async function pdfText(bytes) {
  try {
    const unpdf = await import('unpdf');
    const { text } = await unpdf.extractText(await unpdf.getDocumentProxy(new Uint8Array(bytes)), { mergePages: true });
    return Array.isArray(text) ? text.join('\n') : text;
  } catch { return ''; }
}

/**
 * What one attachment tells: { told: { place, quote } } from a form, { dl: { state, city } } from a licence scan,
 * { i94: true } from an I-94 record (a scan or a printed PDF).
 */
export async function readAttachment(name, bytes, { ocr = ocrText } = {}) {
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
  const out = {};
  let form = null, scan = false;
  if (ext === 'docx') {
    try {
      const [html, raw] = await Promise.all([mammoth.convertToHtml({ buffer: bytes }), mammoth.extractRawText({ buffer: bytes })]);
      form = { plain: raw.value, html: html.value };
    } catch { /* not a readable .docx */ }
  } else if (ext === 'xlsx') {
    form = xlsxTables(bytes);
  } else if (ext === 'pdf') {
    const text = await pdfText(bytes);
    if (text.replace(/\s+/g, '').length > 40) form = { plain: text };
    else scan = true;                  // a scan: a picture inside a PDF
  } else if (OCR_TYPES.test(name)) {
    scan = true;
  }
  const text = form ? form.plain ?? '' : scan ? await ocr(bytes, name) : '';
  if (form) {
    const st = findStatement(form);
    if (st) out.told = st;
  }
  if (!out.told) {
    const dl = licenseState(text);   // a scan, or a licence saved as a text PDF
    if (dl) out.dl = dl;
  }
  if ((scan || ext === 'pdf') && !out.dl && I94_DOCUMENT.test(text)) out.i94 = true;
  if ((scan || ext === 'pdf') && !out.dl && !out.i94 && DIPLOMA_DOCUMENT.test(text)) out.diploma = true;
  if ((scan || ext === 'pdf') && !out.dl && !out.i94 && !out.diploma && VISA_DOCUMENT.test(text)) out.visa = true;
  if ((scan || ext === 'pdf') && !out.dl && !out.i94 && !out.diploma && !out.visa && PASSPORT_DOCUMENT.test(text)) out.passport = true;
  return out;
}

// ── Finding what you sent back, and what they asked ─────────────────────────

const localTime = (m) => fmtLocal(new Date(m.internalDate ?? Date.now()));
const fromMe = (m, mine) => mine.has(people(m.envelope?.from)[0]?.address ?? '');
const ownWords = (body) => ownText(body.plain || htmlToText(ownHtml(body.html)));

// An email carries your documents unless all it carries is a resume (an application, not a submission): a lone .doc/.docx,
// or a file called resume/CV, with no word in its name that says ID, visa, licence or form. Pictures always count.
const DOC_WORD = /skill|matrix|\bsm\b|candidate|detail|form|\bdl\b|driv|licen|visa|i[\s_-]?94|\bead\b|\bgc\b|green|passport|h-?1b|i-?797|rtr|\bid\b|scan|document|stamp|approval/i;
const isResume = (f) => !DOC_WORD.test(f.name) && (/\.docx?$/i.test(f.name) || (/\.pdf$/i.test(f.name) && /resume|\bcv\b/i.test(f.name)));
// A logo or signature picture ("image001.png", a small inline image): not something you sent.
export const isSignatureImage = (f) => /^image\//i.test(f.type ?? '') || /\.(png|jpe?g|gif)$/i.test(f.name)
  ? (/^(image|logo|outlook|signature)[\w-]*\.(png|jpe?g|gif)$/i.test(f.name) && (f.size ?? 0) < 120_000) || (f.size > 0 && f.size < 15_000)
  : false;
export const carriesDocs = (files) => files.some((f) => !isResume(f) && !isSignatureImage(f));

// I-94: their asking for it, their saying they can't pull it, and you sending a copy.
// "I-94", or the CBP site's own words for it ("travel history", "arrival record").
const I94_WORD = String.raw`(?:\bi[\s_-]?94\b|travel\s+history|arrival\s+record)`;
const I94 = new RegExp(I94_WORD, 'i');
const I94_UNABLE = new RegExp(String.raw`(?:unable|not\s+able|couldn'?t|could\s+not|can'?t|cannot|cant|failed|not\s+getting|no\s+luck|issue|problem|trouble)[^.\n]{0,60}${I94_WORD}|${I94_WORD}[^.\n]{0,60}(?:not\s+(?:found|pulling|available|coming|showing|able|getting)|unable|no\s+record|doesn'?t\s+(?:show|exist|come)|error|issue|problem|mismatch)`, 'i');
// An I-94 record itself (the CBP printout, scanned or saved as PDF), not a form that merely mentions one.
const I94_DOCUMENT = /most\s+recent\s+i-?94|arrival\s*\/\s*departure|i-?94\s+record\s+number|admission\s*\(?\s*i-?94\s*\)?\s*record|class\s+of\s+admission/i;
// Your email sends a copy: it talks about the I-94 and says it's attached ("Here's a copy I pulled").
const SENDS_COPY = /\b(?:attach\w*|enclos\w*|pfa|please\s+find|find\s+(?:the\s+)?(?:attached|below)|sharing|here'?s|here\s+(?:is|are)|a\s+copy|pulled)\b/i;
const sendsI94 = (text) => I94.test(text) && SENDS_COPY.test(text);
// Your own details typed into the email (a filled-in candidate form): "Full Name: …", "DOB: …", "Visa: …".
const DETAIL_LABELS = /^\s*\W*(?:full\s+(?:legal\s+)?name|date\s+of\s+birth|dob|contact\s+(?:number|no)|cell\s+phone|phone|email|visa(?:\s+status)?|current\s+location|linkedin|last\s+4|ssn|passport|availability|rate|work\s+authori[sz]ation)\b[^:\n]{0,40}[:\-–]/gim;
const hasDetails = (text) => (String(text).match(DETAIL_LABELS) ?? []).length >= 3;
// An ID typed into your own words: "Passport Number: P123…", "DOB: …", "Last 4 SSN", "DL No …". Your signature never has these.
const TYPED_ID = /\b(?:passport\s*(?:number|no\.?|#)|pp\s*(?:number|no\.?|#)|date\s+of\s+birth|d\.?o\.?b\b|ssn\b|last\s*4|(?:dl|driver'?s?\s+licen[cs]e)\s*(?:number|no\.?|#)|i-?94\s*(?:number|no\.?|#))\s*[:\-–#]?\s*\S/i;
export const typedIds = (text) => TYPED_ID.test(String(text ?? ''));
// Which IDs you typed out, for the Status column.
const TYPED_NAMES = { ppnumber: 'passport number', dob: 'date of birth', ssn: 'SSN', dlnumber: 'DL number', i94number: 'i94 number' };
const TYPED_KIND = {
  ppnumber: /\b(?:passport|pp)\s*(?:number|no\.?|#)\s*[:\-–#]?\s*[A-Z0-9]/i,
  dob: /\b(?:date\s+of\s+birth|d\.?o\.?b)\b\s*[:\-–]?\s*\S/i,
  ssn: /\b(?:ssn|last\s*4)\b/i,
  dlnumber: /\b(?:dl|driver'?s?\s+licen[cs]e)\s*(?:number|no\.?|#)\s*[:\-–#]?\s*[A-Z0-9]/i,
  i94number: /\bi-?94\s*(?:number|no\.?|#)\s*[:\-–#]?\s*[A-Z0-9]/i,
};
export const typedKinds = (text) => Object.keys(TYPED_KIND).filter((k) => TYPED_KIND[k].test(String(text ?? '')));
/** What their own words (quotes cut) say about the I-94: 'unable' | 'asked' | ''. */
export function i94Ask(text) {
  const t = String(text ?? '');
  return I94_UNABLE.test(t) ? 'unable' : I94.test(t) ? 'asked' : '';
}
const COPY_NAMES = { dl: 'DL', visa: 'visa', i94: 'i94', passport: 'passport', diploma: 'diploma' };
const andList = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a.at(-1)}` : a[0] ?? '');
/**
 * The Status column, in your sheet's words: "RTR sent - unable to pull i94 - PP number requested - DL, visa and i94
 * copy sent - skill matrix sent". kinds: what you sent (docs_kinds).
 */
export function statusLine(ask, kinds = [], { pp = false, noRtr = false, files = [] } = {}) {
  const has = new Set(kinds);
  const copies = Object.keys(COPY_NAMES).filter((k) => has.has(k)).map((k) => COPY_NAMES[k]);
  const other = [...Object.keys(TYPED_NAMES).filter((k) => has.has(k)).map((k) => TYPED_NAMES[k]),
    has.has('matrix') && 'skill matrix', has.has('details') && 'details', has.has('resume') && 'resume'].filter(Boolean);
  // A file Runner couldn't place: its name, so you can see what went ("Offer Letter.pdf").
  if (has.has('other')) other.push(...(files.length ? files.map((f) => `"${f}"`) : ['documents']));
  return [noRtr ? 'No RTR' : 'RTR sent', ask === 'unable' ? 'unable to pull i94' : ask === 'asked' ? 'asked for i94' : '', pp ? 'PP number requested' : '',
    copies.length ? `${andList(copies)} copy sent` : '', other.length ? `${andList(other)} sent` : ''].filter(Boolean).join(' - ');
}
// What a file is, by its name: 'dl' | 'visa' | 'i94' | 'passport' | 'diploma' | 'matrix' | 'resume' | ''.
export function kindByName(name) {
  const n = String(name ?? '');
  if (/i[\s_-]?94|travel[\s_-]?history/i.test(n)) return 'i94';
  if (/(?:^|[^a-z])dl(?:[^a-z]|$)|driv|licen[cs]e/i.test(n)) return 'dl';
  if (/visa|h-?1b|i-?797|(?:^|[^a-z])(?:ead|gc)(?:[^a-z]|$)|green[\s_-]?card|approval/i.test(n)) return 'visa';
  if (/passport|(?:^|[^a-z])pp(?:[^a-z]|$)/i.test(n)) return 'passport';
  if (DIPLOMA_NAME.test(n) && !isResumeFile(n)) return 'diploma';
  if (/skill|matrix|(?:^|[^a-z])sm(?:[^a-z]|$)|candidate|form|detail|submission/i.test(n)) return 'matrix';
  if (isResumeFile(n)) return 'resume';
  return '';
}
// A visa or work permit, by its text: the I-797 approval notice, an EAD, a green card, the visa foil.
const VISA_DOCUMENT = /i-?797|approval\s+notice|employment\s+authori[sz]ation\s+card|permanent\s+resident|petition\s+for\s+a\s+nonimmigrant|visa\s+type|annotation/i;
const PASSPORT_DOCUMENT = /\bpassport\s+no|type\s*\/?\s*country\s+code|p<[a-z]{3}/i;
// A degree certificate or transcript (by its text, when the file name doesn't say), and their asking for your passport number.
const DIPLOMA_DOCUMENT = /\bdiploma\b|bachelor\s+of|master\s+of|degree\s+of|has\s+conferred|conferred\s+upon|transcript\s+of\s+record/i;
const DIPLOMA_NAME = /diploma|degree|transcript|bachelor|master'?s|\bbtech\b|\bmtech\b|\bms\b|\bbs\b|graduation|certificate/i;
const PP_ASK = /\bpassport\s*(?:number|no\.?|#)|\bPP\s*(?:number|no\.?|#)|passport\s+details/i;
export const isResumeFile = (name) => /\.(?:docx?|pdf)$/i.test(name) && (/resume|\bcv\b/i.test(name) || (/\.docx?$/i.test(name) && !DOC_WORD.test(name)));

/**
 * Every email that belongs to one RTR: its whole thread, plus separate emails between you and that sender (anyone at
 * their company, unless it's a free-mail address) from 3 days before the RTR to 2 weeks after: yours with attachments,
 * theirs that mention the I-94. Documents often go in a later email, or a new one with its own subject.
 */
async function emailsFor(client, sub) {
  const at = sub.thread_at ?? sub.last_at;
  const t0 = Date.parse(at.replace(' ', 'T'));
  const from = fmtLocal(new Date(t0 - DOCS_BEFORE_DAYS * 86_400_000)), until = fmtLocal(new Date(t0 + DOCS_WITHIN_DAYS * 86_400_000));
  const fields = { uid: true, envelope: true, internalDate: true, bodyStructure: true, threadId: true };
  const found = new Map();
  const add = async (uids, keep) => {
    if (!uids?.length) return;
    for (const m of await client.fetchAll(uids, fields, { uid: true })) if (keep(m)) found.set(m.uid, m);
  };
  if (sub.thread_id) await add(await client.search({ threadId: sub.thread_id }, { uid: true }), (m) => localTime(m) >= from);
  const range = `${gmailAfter(from)} before:${Math.floor((t0 + (DOCS_WITHIN_DAYS + 1) * 86_400_000) / 1000)}`;
  const within = (m) => localTime(m) >= from && localTime(m) <= until;
  // The sender; for an RTR your recruiter passed on, the vendor it came from (your documents go to them directly, and
  // your recruiter's own company gets every one of your emails, so it says nothing).
  for (const address of [sub.origin || sub.sender]) {
    const domain = address.split('@')[1] ?? '';
    const who = FREE_MAIL.has(domain) ? address : domain;
    await add(await client.search({ gmraw: `from:me to:${who} has:attachment ${range}` }, { uid: true }), within);
    await add(await client.search({ gmraw: `from:${who} {i94 "i-94" "i 94"} ${range}` }, { uid: true }), within);
  }
  return [...found.values()].sort((a, b) => new Date(a.internalDate) - new Date(b.internalDate));
}

// How pictures are read: core/ocr.js, or a stand-in in tests.
// What a picture says doesn't change when Runner's rules do, so it's kept by the file's bytes across a fresh read:
// reading a scan with Vision takes seconds, and a fresh read goes over every one again.
db.exec(`CREATE TABLE IF NOT EXISTS ocr_text (hash TEXT PRIMARY KEY, text TEXT NOT NULL)`);
const ocrHit = db.prepare(`SELECT text FROM ocr_text WHERE hash = ?`);
const ocrSave = db.prepare(`INSERT OR REPLACE INTO ocr_text (hash, text) VALUES (?, ?)`);
const cachedOcr = (read) => async (bytes, name) => {
  const hash = createHash('sha256').update(bytes).digest('hex');
  const hit = ocrHit.get(hash);
  if (hit) return hit.text;
  const text = await read(bytes, name);
  if (typeof text === 'string' && text) ocrSave.run(hash, text);
  return text;
};
let ocrReader = cachedOcr(ocrText);
export const useOcr = (fn) => { ocrReader = fn ? fn : cachedOcr(ocrText); };

// One attachment's reading, kept so the re-checks over the next two weeks don't download and OCR it again.
const cachedRead = db.prepare(`SELECT result FROM submission_files WHERE key = ?`);
const saveRead = db.prepare(`INSERT OR REPLACE INTO submission_files (key, result) VALUES (?, ?)`);
async function readCached(client, m, a) {
  const key = `${m.envelope?.messageId ?? `uid:${m.uid}`}#${a.part}`;
  const hit = cachedRead.get(key);
  if (hit) return JSON.parse(hit.result);
  let got = {};
  if (a.size <= MAX_ATTACHMENT) {
    try { got = await readAttachment(a.name, await download(client, m.uid, a.part), { ocr: ocrReader }); } catch { got = {}; }
  }
  saveRead.run(key, JSON.stringify(got));
  return got;
}

// The email an RTR answered: Gmail starts a new thread when the subject changes ("RTR" after "Re: Senior AI Engineer"),
// so it's found by the RTR's In-Reply-To / References, then earlier in its own thread. Nearest first, up to three.
const bareId = (id) => String(id ?? '').trim().replace(/^<|>$/g, '');
async function parentsOf(client, sub, emails) {
  const fields = { uid: true, envelope: true, internalDate: true, bodyStructure: true, threadId: true, headers: ['in-reply-to', 'references'] };
  const byId = async (id) => {
    if (!id) return null;
    const uids = await client.search({ gmraw: `rfc822msgid:${bareId(id)}` }, { uid: true });
    return uids?.length ? (await client.fetchAll(uids.slice(0, 1), fields, { uid: true }))[0] ?? null : null;
  };
  const out = [], seen = new Set([bareId(sub.message_id)]);
  const keep = (m) => { const id = bareId(m?.envelope?.messageId); if (m && !seen.has(id)) { seen.add(id); out.push(m); } };
  const rtr = await byId(sub.message_id);
  if (rtr) {
    const h = headerMap(rtr.headers);
    const refs = [...String(h['in-reply-to'] ?? '').match(/<[^<>]+>/g) ?? [], ...(String(h.references ?? '').match(/<[^<>]+>/g) ?? []).reverse()];
    for (const id of [...new Set(refs.map(bareId))].slice(0, 3)) { if (!seen.has(id)) keep(await byId(id)); }
  }
  const at = sub.thread_at ?? sub.last_at;
  for (const m of emails.filter((e) => sub.thread_id && String(e.threadId ?? '') === String(sub.thread_id) && localTime(e) < at).reverse()) keep(m);
  // Neither: a fresh "RTR" email after a call. The nearest earlier email between you and that sender, up to two weeks
  // before, is most likely about the same job.
  if (!out.length) {
    const t0 = Date.parse(at.replace(' ', 'T'));
    const range = `${gmailAfter(fmtLocal(new Date(t0 - DOCS_WITHIN_DAYS * 86_400_000)))} before:${Math.floor(t0 / 1000)}`;
    const uids = (await client.search({ gmraw: `{from:${sub.sender} to:${sub.sender}} ${range}` }, { uid: true })) ?? [];
    const near = uids.length ? (await client.fetchAll(uids.slice(-10), fields, { uid: true })).filter((m) => localTime(m) < at)
      .sort((x, y) => new Date(y.internalDate) - new Date(x.internalDate)) : [];
    for (const m of near.slice(0, 2)) keep(m);
  }
  return out.slice(0, 3);
}
const plainOf = (body) => body.plain || htmlToText(body.html);

/**
 * Reads everything that belongs to one RTR and saves what you sent, where you told them you live, the licence state,
 * the job's role and location (from the RTR, else the email it replied to) and Status. In the RTR's own thread any
 * reply of yours from the RTR on, with attachments or your details typed out, counts; a separate email needs
 * attachments beyond a lone resume (carriesDocs). With Claude on (submissions-ai.js) its reading fills what the rules miss.
 */
async function lookUp(client, sub, mine) {
  const emails = await emailsFor(client, sub);
  const rtrAt = sub.thread_at ?? sub.last_at;
  let ask = '';
  const raise = (a) => { if (a === 'unable' || (a === 'asked' && !ask)) ask = a; };
  let told = null, toldSource = '', dl = null, dlFile = '', first = null, pp = false;
  const files = [], kinds = new Set(), unnamed = new Set(), replies = [];
  let rtrText = '';
  for (const m of emails) {
    const body = await bodyOf(client, m);
    const words = ownWords(body);
    if (bareId(m.envelope?.messageId) === bareId(sub.message_id)) rtrText = plainOf(body);
    const inThread = sub.thread_id && String(m.threadId ?? '') === String(sub.thread_id);
    if (inThread && localTime(m) < rtrAt) continue;   // before the RTR: what it replied to, read below
    if (!fromMe(m, mine)) { raise(i94Ask(words)); if (PP_ASK.test(words)) pp = true; continue; }
    if (I94_UNABLE.test(words)) raise('unable');   // "there seems to be an issue with my travel history"
    const list = attachmentsOf(m.bodyStructure);
    const details = hasDetails(words);
    const typed = typedIds(words);
    if (!(inThread ? list.length > 0 || details || typed : carriesDocs(list) || typed)) continue;
    first ??= m;
    replies.push(words);
    if (details) kinds.add('details');
    const ids = typedKinds(words);
    for (const k of ids) kinds.add(k);
    if (typed && !details && !ids.length) kinds.add('details');
    if (!told) { told = findStatement(body); if (told) toldSource = 'email'; }
    files.push(...list.map((a) => a.name));
    if (list.length && sendsI94(words)) kinds.add('i94');
    for (const a of [...list].filter((f) => !isSignatureImage(f)).sort((x, y) => formFirst(x) - formFirst(y))) {   // logos: not worth reading
      const got = await readCached(client, m, a);
      if (got.told && !told) { told = got.told; toldSource = a.name; }
      if (got.dl && !dl) { dl = got.dl; dlFile = a.name; }
      const kind = got.dl ? 'dl' : got.i94 ? 'i94' : got.visa ? 'visa' : got.passport ? 'passport' : got.diploma ? 'diploma' : got.told ? 'matrix' : kindByName(a.name) || 'other';
      if (kind !== 'other' || !isSignatureImage(a)) kinds.add(kind);
      if (kind === 'other' && sendsI94(words)) kinds.add('i94');   // "attached is my I-94": the file is it
      else if (kind === 'other' && !isSignatureImage(a)) unnamed.add(a.name);
    }
  }
  // The role and where the job is: the RTR's own words, then the email it replied to.
  const parents = [];
  for (const m of await parentsOf(client, sub, emails)) {
    const body = await bodyOf(client, m);
    parents.push({ subject: m.envelope?.subject ?? '', text: plainOf(body) });
    // Where you live, as you put it in the email they answered with the RTR ("I'm based out of Florida…").
    if (!told && fromMe(m, mine)) { told = findStatement(body); if (told) toldSource = 'your email before the RTR'; }
  }
  let roleFound = '', roleLocation = roleLocationIn(rtrText);
  for (const p of parents) {
    if (!roleFound && sub.role === 'Role not named') { const r = rtrRole(p.subject, p.text); if (r !== 'Role not named') roleFound = r; }
    roleLocation ||= roleLocationIn(p.text);
  }
  roleLocation ||= sub.job_location || '';
  const ai = await aiRead({ rtr: { subject: sub.subject, text: rtrText }, parent: parents[0] ?? null, replies });
  if (ai) {
    if (ai.i94 && !ask) raise(ai.i94);
    if (ai.passport_number_asked) pp = true;
  }
  const kindList = [...kinds];
  const status = statusLine(ask, kindList, { pp, noRtr: Boolean(sub.no_rtr), files: [...unnamed] });
  db.prepare(`UPDATE submissions SET docs_at = ?, docs_message_id = ?, docs_files = ?, docs_kinds = ?, told = ?, told_quote = ?, told_source = ?,
              dl_state = ?, dl_city = ?, dl_file = ?, dl_quote = ?, i94 = ?, i94_sent_at = ?, diploma_sent_at = ?, pp_asked = ?, resume_used = ?,
              role_found = ?, role_location = ?, ai = ?, status = ?, checked_at = ?, updated_at = ? WHERE id = ?`)
    .run(first ? localTime(first) : null, first?.envelope?.messageId ?? null, [...new Set(files)].join(', ') || null, kindList.join(',') || null,
      told?.place ?? null, told?.quote ?? null, toldSource || null, dl?.state ?? null, dl?.city || null, dlFile || null, dl?.quote || null, ask || null,
      kinds.has('i94') && first ? localTime(first) : null, kinds.has('diploma') && first ? localTime(first) : null, pp ? 1 : 0,
      files.find((f) => isResumeFile(f)) ?? null, roleFound || null, roleLocation || null, ai ? JSON.stringify(ai) : null,
      status, now(), now(), sub.id);
  return Boolean(first);
}

// ── A pass ──────────────────────────────────────────────────────────────────

const STATE = { sentUid: 'submissions_sent_uid', uid: 'submissions_uid', validity: 'submissions_uidvalidity', done: 'submissions_done_at', read: 'submissions_read', error: 'submissions_error' };
let running = false;

export function submissionsStatus() {
  return {
    rows: db.prepare(`SELECT COUNT(*) n FROM submissions`).get().n,
    read: Number(getState(STATE.read, '0')),
    caughtUpAt: getState(STATE.done, ''),
    error: getState(STATE.error, ''),
    running,
  };
}

// Your sent mail that might carry documents or IDs; sentPass decides.
const SENT_QUERY = '{has:attachment passport "date of birth" dob ssn "last 4" "dl number" visa i94 "i-94"} -in:chats';
const sentNear = db.prepare(`SELECT id FROM submissions WHERE (sender = :to OR origin = :to OR (:domain != '' AND (sender LIKE '%@' || :domain OR origin LIKE '%@' || :domain)))
                             AND abs(julianday(last_at) - julianday(:at)) <= 14 LIMIT 1`);
// Their company's domain (a colleague of the RTR's sender counts as the same vendor); '' for gmail.com and the like.
const companyDomain = (address) => { const d = String(address).split('@')[1] ?? ''; return FREE_MAIL.has(d) ? '' : d; };

/** Reads up to PER_PASS of your sent emails past the saved UID; records a row for each vendor you sent documents to. */
async function sentPass(client, { mine, cc }) {
  const after = Number(getState(STATE.sentUid, '0'));
  const uids = ((await client.search({ uid: `${after + 1}:*`, gmraw: `from:me ${SENT_QUERY}` }, { uid: true })) || []).filter((u) => u > after).sort((a, b) => a - b);
  const todo = uids.slice(0, PER_PASS);
  for (let i = 0; i < todo.length; i += BATCH) {
    const chunk = todo.slice(i, i + BATCH);
    const messages = await client.fetchAll(chunk, { uid: true, envelope: true, internalDate: true, bodyStructure: true, threadId: true }, { uid: true });
    const found = [];
    for (const m of messages.sort((a, b) => a.uid - b.uid)) {
      if (!fromMe(m, mine)) continue;
      const to = people(m.envelope?.to).filter((p) => !mine.has(p.address) && !cc.has(p.address) && !isAutomated(p.address));
      if (!to.length) continue;
      const files = attachmentsOf(m.bodyStructure);
      if (files.length && files.every(isResume)) continue;          // an application: a resume and nothing else
      // The cheap checks first: opening an email is the slow part.
      const threadId = m.threadId ? String(m.threadId) : null;
      if (threadId && threadSeen.get(threadId)) continue;            // an RTR's thread: that row has it already
      const at = localTime(m);
      const vendor = to[0];
      if (sentNear.get({ to: vendor.address, domain: companyDomain(vendor.address), at })) continue;        // an RTR from them close by: the same submission
      const body = await bodyOf(client, m);
      const words = ownWords(body);
      if (!carriesDocs(files) && !typedIds(words) && !hasDetails(words)) continue;
      const text = body.plain || htmlToText(body.html);
      found.push({ sender: vendor.address, name: vendor.name, subject: m.envelope?.subject ?? '', text, at, messageId: m.envelope?.messageId ?? null,
        threadId, phone: null, company: companyOf('', vendor.address), noRtr: true });
    }
    db.exec('BEGIN');
    try {
      for (const row of found) recordRtr(row);
      setState(STATE.sentUid, String(chunk.at(-1)));
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  return uids.length > todo.length;
}

/** Reads up to PER_PASS RTR emails past the saved UID, then looks for your reply to a few. Returns true while there's more. */
export async function submissionsPass(client, { mine = selves(), cc = ccSet() } = {}) {
  const validity = `${client.mailbox?.uidValidity ?? ''}/${RULES_VERSION}`;
  if (getState(STATE.validity, '') !== validity) {
    db.exec(`DELETE FROM submissions; DELETE FROM submission_threads; DELETE FROM submission_files;`);
    setState(STATE.uid, '0'); setState(STATE.sentUid, '0'); setState(STATE.read, '0'); setState(STATE.done, ''); setState(STATE.validity, validity);
  }
  const after = Number(getState(STATE.uid, '0'));
  const uids = ((await client.search({ uid: `${after + 1}:*`, gmraw: QUERY }, { uid: true })) || []).filter((u) => u > after).sort((a, b) => a - b);
  const todo = uids.slice(0, PER_PASS);
  let added = 0;
  for (let i = 0; i < todo.length; i += BATCH) {
    const chunk = todo.slice(i, i + BATCH);
    const messages = await client.fetchAll(chunk, { uid: true, envelope: true, internalDate: true, bodyStructure: true, threadId: true,
      headers: ['list-id', 'list-unsubscribe', 'precedence', 'auto-submitted'] }, { uid: true });
    const found = [];
    for (const m of messages.sort((a, b) => a.uid - b.uid)) {
      const from = people(m.envelope?.from)[0];
      if (!from || mine.has(from.address) || isAutomated(from.address) || isBulk(headerMap(m.headers))) continue;
      const body = await bodyOf(client, m);
      const text = body.plain || htmlToText(body.html);
      if (!isRtr(m.envelope?.subject, text)) continue;
      const own = ownText(body.plain || htmlToText(ownHtml(body.html)));
      // From one of your recruiters: note who it was passed on from, in case you remove them from the Cc list later
      // or it really is another vendor's RTR they forwarded.
      const origin = cc.has(from.address) ? quotedOrigin(text, new Set([...mine, ...cc])) : null;
      found.push({ sender: from.address, name: from.name, origin: origin?.address, originName: origin?.name, company: origin ? '' : companyOf(own, from.address), subject: m.envelope?.subject ?? '', text, at: localTime(m),
        messageId: m.envelope?.messageId ?? null, threadId: m.threadId ? String(m.threadId) : null, phone: extractPhone(own, from.address) });
    }
    db.exec('BEGIN');
    try {
      for (const rtr of found) if (recordRtr(rtr) === 'new') added++;
      setState(STATE.uid, String(chunk.at(-1)));
      setState(STATE.read, String(Number(getState(STATE.read, '0')) + chunk.length));
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  // Then your own sent mail: a vendor you sent anything beyond a resume to (DL, visa, passport number, …) is a
  // submission too, even if no RTR ever came. Read after the RTRs, so one that came with an RTR joins its row.
  const sentMore = uids.length > todo.length ? true : await sentPass(client, { mine, cc });
  const more = uids.length > todo.length || sentMore;
  if (!more) setState(STATE.done, now());

  const recent = fmtLocal(new Date(Date.now() - KEEP_LOOKING_DAYS * 86_400_000));
  const stale = fmtLocal(new Date(Date.now() - RECHECK_MINUTES * 60_000));
  const pending = db.prepare(`SELECT * FROM submissions WHERE checked_at IS NULL OR (last_at >= ? AND checked_at <= ?)
                              ORDER BY last_at DESC LIMIT ?`).all(recent, stale, LOOKUPS_PER_PASS);
  for (const sub of pending) await lookUp(client, sub, mine);
  return { more: more || pending.length === LOOKUPS_PER_PASS, added };
}

// Runs the next pass now instead of waiting for the timer: the Rescan Gmail button on Submissions.
let kick = null;
/**
 * Rescan Gmail now: reads new RTRs, and looks again at every RTR already found for your replies, documents and the
 * role (what changed in those threads since). Throws when Gmail isn't set up or it's already reading.
 */
export function rescanSubmissions() {
  if (!kick) throw new Error('Submissions are read from Gmail, and Gmail isn\'t set up. Open Settings to connect it.');
  if (running) throw new Error('Already reading your Gmail. This page shows its progress.');
  db.exec(`UPDATE submissions SET checked_at = NULL`);
  kick();
  return { started: true };
}

/** Runs passes in the background while Runner is up. Gmail only (Gmail's search syntax and thread ids). Returns stop(). */
export function startSubmissions() {
  if (config.mail.id !== 'gmail' || !emailConfigured()) return () => {};
  let timer, stopped = false;
  const tick = async () => {
    if (stopped) return;
    running = true;
    let more = false;
    try {
      const r = await withAllMail((client) => submissionsPass(client));
      more = r.more;
      if (r.added) logEvent('info', 'submissions', null, `Submissions: ${r.added} new RTR${r.added === 1 ? '' : 's'} found in your Gmail`);
      setState(STATE.error, '');
    } catch (error) {
      const message = error.authenticationFailed ? 'Gmail refused the IMAP login' : error.message;
      if (getState(STATE.error, '') !== message) logEvent('error', 'submissions', null, `Submissions: ${message}`);
      setState(STATE.error, message);
    } finally {
      running = false;
      if (!stopped) timer = setTimeout(tick, more ? CATCH_UP_SECONDS * 1000 : IDLE_MINUTES * 60_000);
    }
  };
  timer = setTimeout(tick, 45_000);
  kick = () => { clearTimeout(timer); running = true; timer = setTimeout(tick, 0); };
  return () => { stopped = true; kick = null; clearTimeout(timer); };
}

// ── Reading the table ───────────────────────────────────────────────────────

/** Saves what you typed on one row, Notes or IP / Client, under every Gmail thread it covers so it survives a re-read. '' clears it. */
export function setSubmissionField(id, field, value) {
  const col = { notes: 'notes', client: 'ip_client' }[field];
  if (!col) throw new Error('Unknown field.');
  const text = String(value ?? '').trim().slice(0, col === 'notes' ? 2000 : 200);
  const threads = db.prepare(`SELECT thread_id FROM submission_threads WHERE submission_id = ?`).all(Number(id)).map((t) => t.thread_id);
  if (!threads.length) throw new Error('That submission is no longer there. Reload the page.');
  for (const t of threads) {
    if (col === 'notes') db.prepare(`INSERT INTO submission_notes (thread_id, notes, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(thread_id) DO UPDATE SET notes = excluded.notes, updated_at = excluded.updated_at`).run(t, text, now());
    else db.prepare(`INSERT INTO submission_notes (thread_id, notes, ip_client, updated_at) VALUES (?, '', ?, ?)
                ON CONFLICT(thread_id) DO UPDATE SET ip_client = excluded.ip_client, updated_at = excluded.updated_at`).run(t, text, now());
  }
  db.prepare(`DELETE FROM submission_notes WHERE notes = '' AND coalesce(ip_client, '') = ''`).run();
  return { [field]: text };
}
export const setSubmissionNote = (id, notes) => setSubmissionField(id, 'notes', notes);

const notesFor = db.prepare(`SELECT n.notes, n.ip_client FROM submission_threads t JOIN submission_notes n ON n.thread_id = t.thread_id
                             WHERE t.submission_id = ? ORDER BY n.updated_at DESC LIMIT 1`);
// The resume Runner itself sent this address, when your reply's attachments don't say.
const runnerResume = db.prepare(`SELECT resume_folder, resume_path FROM applications WHERE lower(to_email) = ? AND status = 'sent' ORDER BY sent_at DESC LIMIT 1`);

/**
 * Every RTR, newest first, sorted by your Cc list as it is right now (so adding or removing a recruiter in Settings
 * re-sorts at once, nothing is read again):
 *   rows            every submission. One your recruiter passed on from another vendor shows as that vendor, "via"
 *                   your recruiter; one that is your recruiter's own is counted too, marked `recruiter`. role_shown,
 *                   role_location_shown, told: the rules' reading, Claude's where the rules found nothing.
 *   fromRecruiters  the rows that are your recruiters' own
 * Where your reply didn't say where you live, the newest place you told that sender in any email up to then.
 */
export function submissionRows(cc = ccSet()) {
  const all = db.prepare(`SELECT * FROM submissions ORDER BY last_at DESC, id DESC`).all();
  const rows = [];
  for (const r of all) {
    r.via = '';
    r.recruiter = false;
    if (cc.has(r.sender)) {
      if (r.origin && !cc.has(r.origin)) Object.assign(r, { via: r.sender_name || r.sender, sender: r.origin, sender_name: r.origin_name || '' });
      else r.recruiter = true;
    }
    rows.push(r);
  }
  // A passed-on RTR whose vendor also wrote to you directly about that role is the same submission: keep the direct one.
  // Matched loosely: within two weeks, and one role's words inside the other's ("AI Engineer" / "Senior AI Engineer"),
  // or either names none.
  const days = (a, b) => Math.abs(Date.parse(a.replace(' ', 'T')) - Date.parse(b.replace(' ', 'T'))) / 86_400_000;
  const base = (r) => r.role_key.replace(/ via .*$/, '').replace(/ #.*$/, '');
  const alike = (a, b) => a === 'role not named' || b === 'role not named' || ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `);
  const directs = rows.filter((r) => !r.via);
  const rtrs = rows.filter((r) => !r.no_rtr);
  // A vendor you sent documents to, found in your sent mail, whose RTR came within two weeks: that RTR's row has it.
  const kept = rows.filter((r) => !r.via || !directs.some((d) => d.sender === r.sender && days(d.last_at, r.last_at) <= 14 && alike(base(d), base(r))))
    .filter((r) => !r.no_rtr || !rtrs.some((d) => (d.sender === r.sender || (companyDomain(r.sender) && companyDomain(d.sender) === companyDomain(r.sender)))
      && days(d.first_at, r.first_at) <= 14));
  // Your recruiter's RTR that doesn't quote the vendor ("Re: Rate Confirmation"), and the vendor you sent your details
  // and documents to that same day or two: one submission. Joined only when each has just the one match, so a busy
  // day doesn't pair the wrong two.
  const near = (a, b) => days(a.first_at, b.first_at) <= 2;
  const own = kept.filter((r) => r.recruiter);
  const sentOnly = kept.filter((r) => r.no_rtr && !cc.has(r.sender));
  const joined = new Set();
  for (const s of sentOnly) {
    const matches = own.filter((o) => near(o, s));
    if (matches.length !== 1 || sentOnly.filter((x) => near(matches[0], x)).length !== 1) continue;
    const o = matches[0];
    joined.add(o.id);
    Object.assign(s, { via: o.sender_name || o.sender, status: String(s.status || 'No RTR').replace(/^No RTR/, 'RTR sent'), rtr_count: o.rtr_count,
      first_at: o.first_at < s.first_at ? o.first_at : s.first_at });
    if (s.role === 'Role not named' && !s.role_found) s.role_found = o.role_found || null;
  }
  for (let i = kept.length - 1; i >= 0; i--) if (joined.has(kept[i].id)) kept.splice(i, 1);
  for (const r of kept) {
    r.phone ||= gmailPhoneFor(r.sender)?.phone ?? null;
    const typed = notesFor.get(r.id);
    r.notes = typed?.notes ?? '';
    r.ip_client = typed?.ip_client ?? '';
    // What the page shows: the rules' reading, with Claude's (when it's on) where the rules found nothing.
    const ai = r.ai ? JSON.parse(r.ai) : null;
    r.role_rules = r.role_found || r.role;
    r.role_shown = r.role_rules !== 'Role not named' ? r.role_rules : ai?.role || r.role_rules;
    r.role_location_shown = r.role_location || ai?.role_location || r.job_location || '';
    if (!r.resume_used) {
      const app = runnerResume.get(r.sender);
      if (app) r.resume_used = app.resume_path ? String(app.resume_path).split('/').pop() : app.resume_folder;
    }
    if (r.via) r.vendor_company = '';   // the row's sender is the vendor your recruiter quoted; their company isn't known
    if (!r.told) {
      const upTo = r.docs_at ?? r.last_at;
      const earlier = toldHistory(r.sender).find((t) => (t.said_at ?? '') <= upTo) ?? null;
      if (earlier) Object.assign(r, { told: earlier.place, told_quote: earlier.quote ?? '', told_source: 'an earlier email' });
      else if (ai?.location_told) Object.assign(r, { told: ai.location_told, told_quote: '', told_source: 'Claude' });
    }
    r.link_message_id = r.docs_message_id || r.message_id;
  }
  return { rows: kept, fromRecruiters: kept.filter((r) => r.recruiter) };
}
