// The recruiter audit: every recruiter in your Gmail, not only the ones Runner emailed.
//
// It reads All Mail, read-only, in two steps. First Gmail's own search, wide on purpose, picks emails with any job
// word ("role", "rate", "C2C", "job description"…), and each one's sender and recipients give a candidate: the one you
// wrote to, or the one who wrote to you. Automated mail (job-board alerts, no-reply senders, mailing lists) and mass
// emails are dropped there. Then the email's text is read, and it only counts when the posting parser finds a role in
// it (findRole, the same reading a pasted job description gets) along with the details a job email carries: rate,
// C2C, location, duration… So an email that merely mentions an interview, or a resume, is not a recruiter.
//
// The first pass reads your whole history, a few hundred emails at a time, and keeps its place by IMAP UID, so a pass
// cut short by sleep or a restart carries on where it stopped. After that each pass reads only mail newer than the
// last one (UIDs only grow), so no email is ever counted twice. If Gmail renumbers the mailbox (UIDVALIDITY changes),
// the audit starts over from the beginning.
//
// Found recruiters then get the same per-recruiter read as a draft's recruiter (told.js readConversation): whether
// they have written to you, and their phone from their signature. A few each pass, so the backlog fills gradually.
import { config, emailConfigured } from '../core/config.js';
import { db, fmtLocal, getState, logEvent, now, setState } from '../core/db.js';
import { findCityState } from './place.js';
import { findRole } from './role.js';
import { textOf, withAllMail } from './gmail.js';
import { ownAddresses } from './cc.js';
import { readConversation } from './told.js';

db.exec(`
CREATE TABLE IF NOT EXISTS recruiter_contacts (
  address          TEXT PRIMARY KEY,               -- lowercase
  name             TEXT,                           -- the display name on their newest email
  sent             INTEGER NOT NULL DEFAULT 0,     -- emails from you to them
  received         INTEGER NOT NULL DEFAULT 0,     -- emails from them to you
  first_at         TEXT,                           -- local time of the oldest email either way
  last_at          TEXT,                           -- local time of the newest
  last_subject     TEXT,
  last_message_id  TEXT,
  updated_at       TEXT NOT NULL
);`);

// Step one, Gmail search: any of these words. Braces are Gmail's OR. Wide, because step two reads the text and
// decides; social and forum mail is never recruiting.
const JOB_WORDS = ['requirement', 'requirements', 'position', 'opportunity', '"job description"', 'jd', 'c2c', 'corp2corp', 'w2', '1099',
  'contract', 'hiring', 'resume', 'recruiter', 'consultant', 'candidate', 'onsite', 'hybrid', 'remote', 'visa', 'interview', 'job', 'role',
  'rate', 'rtr', '"right to represent"', 'duration', 'client', 'vendor', 'staffing', 'opening', 'openings', 'submission', 'profile', 'location'];
const QUERY = `{${JOB_WORDS.join(' ')}} -category:social -category:forums -in:chats`;

// Bump when the rules below change, so the next pass re-reads all your mail with them.
const RULES_VERSION = 4;

const MAX_RECIPIENTS = 5;          // more than this on one email you sent is a mass email, not a conversation
const BATCH = 100;                 // emails per fetch
const PER_PASS = 500;              // emails per pass, so the location reader gets the connection in between
const LOOKUPS_PER_PASS = 15;       // found recruiters checked for a conversation and phone per pass
const CATCH_UP_SECONDS = 60;       // between passes while the first read is still going
const IDLE_MINUTES = 15;           // between passes once it has caught up

// Senders that are software, not a person: alerts, notifications, applicant-tracking systems, job boards.
const AUTOMATED_LOCAL = /^(?:no-?reply|do-?not-?reply|donotreply|reply|notifications?|notify|alerts?|jobalerts?|job-?alerts?|mailer-daemon|postmaster|bounces?|news(?:letter)?|updates?|digest|calendar-notification)\b/i;
const AUTOMATED_DOMAINS = /(?:^|\.)(?:linkedin\.com|indeed\.com|indeedemail\.com|dice\.com|glassdoor\.com|ziprecruiter\.com|monster\.com|careerbuilder\.com|myworkday\.com|myworkdayjobs\.com|greenhouse\.io|lever\.co|icims\.com|smartrecruiters\.com|google\.com|github\.com|facebookmail\.com)$/i;

export const isAutomated = (address) => {
  const [local, domain = ''] = String(address).split('@');
  return AUTOMATED_LOCAL.test(local) || AUTOMATED_DOMAINS.test(domain);
};

// Raw header lines from an IMAP fetch, as a lowercase name → value map.
export function headerMap(raw) {
  const out = {};
  for (const line of String(raw ?? '').replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}
export const isBulk = (headers) => Boolean(headers['list-id'] || headers['list-unsubscribe'] || /^(?:bulk|list|junk)$/i.test(headers.precedence ?? '')
  || /^auto-/i.test(headers['auto-submitted'] ?? ''));

/** An envelope's from, to or cc list as [{ address, name }], addresses lower-cased. */
export const people = (list) => (list ?? []).map((p) => ({ address: String(p.address ?? '').trim().toLowerCase(), name: String(p.name ?? '').trim() }))
  .filter((p) => p.address.includes('@'));

/**
 * The recruiters one email shows, as [{ address, name, direction: 'sent' | 'received' }]. Sent by you: whoever it went
 * to, unless it went to more than five people. Sent to you: whoever sent it, unless it is automated or a mailing list.
 * `mine` is your own addresses; `myName` catches another address of yours that signs with your name (a forward to
 * yourself from a second account).
 */
export function contactsIn(message, mine, myName = '') {
  const isMe = (p) => mine.has(p.address) || (myName && p.name.toLowerCase() === myName.toLowerCase());
  const from = people(message.envelope?.from)[0];
  if (!from) return [];
  if (isMe(from)) {
    const to = people([...(message.envelope?.to ?? []), ...(message.envelope?.cc ?? [])]).filter((p) => !isMe(p));
    const unique = [...new Map(to.map((p) => [p.address, p])).values()];
    if (!unique.length || unique.length > MAX_RECIPIENTS) return [];
    return unique.filter((p) => !isAutomated(p.address)).map((p) => ({ ...p, direction: 'sent' }));
  }
  if (isAutomated(from.address) || isBulk(headerMap(message.headers))) return [];
  return [{ ...from, direction: 'received' }];
}

// Step two: what a job email carries besides the role. One word each, however often it appears.
const JOB_DETAILS = [
  /\bc2c\b|corp[\s-]*to[\s-]*corp/i, /\bw-?2\b/i, /\b1099\b/, /\bcontract\b/i, /\bfull[\s-]?time\b/i, /\bduration\b/i,
  /\b(?:pay\s*|bill\s*)?rate\b/i, /\brtr\b|right\s+to\s+represent/i, /job\s+description|\bjd\b/i,
  /\bvisa\b|\bh-?1b\b|green\s*card|\bgc\b|\bopt\b|\bead\b/i, /\bon-?site\b|\bhybrid\b|\bremote\b/i, /\bclient\b/i,
  /\brequirements?\b/i, /\bresume\b/i, /\binterview\b/i, /\bposition\b|\bopening\b|\bopportunity\b/i, /\byears?\s+of\s+experience\b|\bexp(?:erience)?\s*:/i,
];
const MAX_TEXT = 20_000; // characters read from one email: a posting is near the top, a long thread adds nothing

/**
 * Whether an email is about a job. The posting parser (findRole) has to find a role, and the text has to carry the
 * details of a job email (each pattern above counts once, a named place counts as one more):
 *   - a role in the subject, and at least one detail: an application ("Senior AI Engineer - Resume"), or a reply in
 *     that thread ("Re: AI Engineer - Austin, TX", "Re: Rate confirmation" quoting the posting);
 *   - a role only in the text, and at least three: a posting whose subject says something else ("Urgent need!!").
 * Quoted replies count, since a reply about a role quotes the posting or the application.
 */
export function isJobEmail(subject, text) {
  const body = String(text ?? '').slice(0, MAX_TEXT);
  const title = String(subject ?? '').replace(/^(?:\s*(?:re|fwd?|fw)\s*:\s*)+/i, '');
  const details = JOB_DETAILS.filter((re) => re.test(body)).length + (findCityState(body) ? 1 : 0);
  if (findRole({ title, jd_text: '' })) return details >= 1;
  return details >= 3 && Boolean(findRole({ title: '', jd_text: body }));
}

const upsert = db.prepare(`
  INSERT INTO recruiter_contacts (address, name, sent, received, first_at, last_at, last_subject, last_message_id, updated_at)
  VALUES (:address, :name, :sent, :received, :at, :at, :subject, :messageId, :now)
  ON CONFLICT(address) DO UPDATE SET
    sent = sent + excluded.sent,
    received = received + excluded.received,
    first_at = min(coalesce(first_at, excluded.first_at), excluded.first_at),
    name = CASE WHEN excluded.last_at >= coalesce(last_at, '') AND excluded.name != '' THEN excluded.name ELSE name END,
    last_subject = CASE WHEN excluded.last_at >= coalesce(last_at, '') THEN excluded.last_subject ELSE last_subject END,
    last_message_id = CASE WHEN excluded.last_at >= coalesce(last_at, '') THEN excluded.last_message_id ELSE last_message_id END,
    last_at = max(coalesce(last_at, ''), excluded.last_at),
    updated_at = excluded.updated_at`);

/** Adds one email's recruiters (from contactsIn) to the table. */
function recordContacts(message, contacts) {
  const at = fmtLocal(new Date(message.internalDate ?? Date.now()));
  for (const c of contacts) {
    upsert.run({
      address: c.address, name: c.name, sent: c.direction === 'sent' ? 1 : 0, received: c.direction === 'received' ? 1 : 0,
      at, subject: message.envelope?.subject ?? '', messageId: message.envelope?.messageId ?? null, now: now(),
    });
  }
}

// ── State ───────────────────────────────────────────────────────────────────

const STATE = { aliases: 'recruiter_audit_aliases', uid: 'recruiter_audit_uid', validity: 'recruiter_audit_uidvalidity', done: 'recruiter_audit_done_at', read: 'recruiter_audit_read', error: 'recruiter_audit_error' };

export function auditStatus() {
  return {
    recruiters: db.prepare(`SELECT COUNT(*) n FROM recruiter_contacts`).get().n,
    read: Number(getState(STATE.read, '0')),
    caughtUpAt: getState(STATE.done, ''),
    error: getState(STATE.error, ''),
    running,
  };
}

// ── A pass ──────────────────────────────────────────────────────────────────

let running = false;

/**
 * Reads up to PER_PASS emails past the saved UID, then looks up a few found recruiters. Returns true while there is
 * more history to read. `client` is an ImapFlow client with All Mail open (gmail.js withAllMail); `mine` and `myName`
 * are your own addresses and name, from Settings unless given.
 */
export async function auditPass(client, { mine = ownAddresses(), myName = config.senderName } = {}) {
  // The mailbox numbering, plus the version of these rules: either changing means reading everything again.
  const validity = `${client.mailbox?.uidValidity ?? ''}/${RULES_VERSION}`;
  if (getState(STATE.validity, '') !== validity) {
    // A new mailbox numbering, new rules, or the very first run: start from the beginning, with nothing counted.
    db.exec(`DELETE FROM recruiter_contacts`);
    setState(STATE.uid, '0');
    setState(STATE.read, '0');
    setState(STATE.done, '');
    setState(STATE.aliases, '[]');
    setState(STATE.validity, validity);
  }
  // Your other addresses, learned from mail they sent under your name. Kept, so mail you later send to one of them
  // is never read as mail to a recruiter.
  const aliases = new Set(JSON.parse(getState(STATE.aliases, '[]')));
  const selves = new Set([...mine, ...aliases]);
  const forget = db.prepare(`DELETE FROM recruiter_contacts WHERE address = ?`);
  const after = Number(getState(STATE.uid, '0'));
  // "N:*" always matches the newest message, even when it is older than N, so filter to what is really new.
  const uids = ((await client.search({ uid: `${after + 1}:*`, gmraw: QUERY }, { uid: true })) || [])
    .filter((uid) => uid > after).sort((a, b) => a - b);
  const todo = uids.slice(0, PER_PASS);
  for (let i = 0; i < todo.length; i += BATCH) {
    const chunk = todo.slice(i, i + BATCH);
    const messages = await client.fetchAll(chunk, { uid: true, envelope: true, internalDate: true, bodyStructure: true,
      headers: ['list-id', 'list-unsubscribe', 'precedence', 'auto-submitted'] }, { uid: true });
    const found = [];
    for (const m of messages) {
      const from = people(m.envelope?.from)[0];
      if (from && myName && !selves.has(from.address) && from.name.toLowerCase() === myName.toLowerCase()) {
        selves.add(from.address);
        aliases.add(from.address);
      }
      const contacts = contactsIn(m, selves, myName);
      if (!contacts.length) continue;   // step one said no: the text is never downloaded
      if (isJobEmail(m.envelope?.subject, await textOf(client, m))) found.push([m, contacts]);
    }
    db.exec('BEGIN');
    try {
      for (const address of aliases) forget.run(address);
      for (const [m, contacts] of found) recordContacts(m, contacts.filter((c) => !selves.has(c.address)));
      setState(STATE.aliases, JSON.stringify([...aliases]));
      setState(STATE.uid, String(chunk.at(-1)));
      setState(STATE.read, String(Number(getState(STATE.read, '0')) + chunk.length));
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const more = uids.length > todo.length;
  if (!more) setState(STATE.done, now());

  // Conversation and phone for recruiters who have written to you and were never looked up.
  const lookups = db.prepare(`SELECT c.address FROM recruiter_contacts c LEFT JOIN conversations v ON v.address = c.address
                              WHERE c.received > 0 AND v.address IS NULL ORDER BY c.last_at DESC LIMIT ?`).all(LOOKUPS_PER_PASS);
  for (const { address } of lookups) await readConversation(client, address);
  return more;
}

// Runs the next pass now instead of waiting for the timer: the Rescan Gmail button on Recruiters. Set while running.
let kick = null;
/** Rescan Gmail now: reads new mail and looks up recruiters' phones. Throws when Gmail isn't set up or it's already reading. */
export function rescanRecruiters() {
  if (!kick) throw new Error('Recruiters are read from Gmail, and Gmail isn\'t set up. Open Settings to connect it.');
  if (running) throw new Error('Already reading your Gmail. This page shows its progress.');
  kick();
  return { started: true };
}

/** Runs passes in the background for as long as Runner is up. Gmail only: it uses Gmail's search syntax. Returns stop(). */
export function startRecruiterAudit() {
  if (config.mail.id !== 'gmail' || !emailConfigured()) return () => {};
  let timer, stopped = false;
  const tick = async () => {
    if (stopped) return;
    running = true;
    let more = false;
    try {
      const before = auditStatus().recruiters;
      more = await withAllMail((client) => auditPass(client));
      const found = auditStatus().recruiters - before;
      if (found > 0) logEvent('info', 'recruiter_audit', null, `Recruiter audit: ${found} new recruiter${found === 1 ? '' : 's'} found in your Gmail`);
      setState(STATE.error, '');
    } catch (error) {
      const message = error.authenticationFailed ? 'Gmail refused the IMAP login' : error.message;
      if (getState(STATE.error, '') !== message) logEvent('error', 'recruiter_audit', null, `Recruiter audit: ${message}`);
      setState(STATE.error, message);
    } finally {
      running = false;
      if (!stopped) timer = setTimeout(tick, more ? CATCH_UP_SECONDS * 1000 : IDLE_MINUTES * 60_000);
    }
  };
  timer = setTimeout(tick, 30_000);
  kick = () => { clearTimeout(timer); running = true; timer = setTimeout(tick, 0); };
  return () => { stopped = true; kick = null; clearTimeout(timer); };
}
