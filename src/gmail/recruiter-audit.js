// The recruiter audit: every recruiter in your Gmail, not only the ones Runner emailed.
//
// It reads All Mail, read-only, in two steps. First Gmail's own search, wide on purpose, picks emails with any job
// word ("role", "rate", "C2C", "job description"…), and each one's sender and recipients give a candidate: the one you
// wrote to, or the one who wrote to you. Automated mail (job-board alerts, no-reply senders, mailing lists) and mass
// emails are dropped there. Then the email's text is read, and it only counts when the posting parser finds a role in
// it (job-email.js: findRole, the same reading a pasted job description gets) along with the details a job email carries: rate,
// C2C, location, duration… So an email that merely mentions an interview, or a resume, is not a recruiter.
//
// The first pass reads your whole history, later ones only what is new (passes.js).
//
// Found recruiters then get the same per-recruiter read as a draft's recruiter (conversations.js): whether
// they have written to you, and their phone from their signature. A few each pass, so the backlog fills gradually.
import { config } from '../core/config.js';
import { db, getState, logEvent, setState } from '../core/db.js';
import { now } from '../core/time.js';
import { ownAddresses } from '../mail/cc.js';
import { backgroundReader } from './background.js';
import { textOf } from './client.js';
import { readConversation } from './conversations.js';
import { contactsIn, isJobEmail, isYourName } from './job-email.js';
import { BULK_HEADERS, localTime, people } from './messages.js';
import { readNewMail, startOverIfNeeded } from './passes.js';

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

const LOOKUPS_PER_PASS = 15;       // found recruiters checked for a conversation and phone per pass
const CATCH_UP_SECONDS = 60;       // between passes while the first read is still going
const IDLE_MINUTES = 15;           // between passes once it has caught up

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
  const at = localTime(message);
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
    running: reader.isRunning(),
  };
}

// ── A pass ──────────────────────────────────────────────────────────────────

/**
 * Reads a few hundred emails past the saved UID (passes.js), then looks up a few found recruiters. Returns true while there is
 * more history to read. `client` is an ImapFlow client with All Mail open (client.js withAllMail); `mine` and `myName`
 * are your own addresses and name, from Settings unless given.
 */
export async function auditPass(client, { mine = ownAddresses(), myName = config.senderName, takeTurns = async () => {} } = {}) {
  startOverIfNeeded(client, STATE.validity, RULES_VERSION, () => {
    db.exec(`DELETE FROM recruiter_contacts`);
    setState(STATE.uid, '0');
    setState(STATE.read, '0');
    setState(STATE.done, '');
    setState(STATE.aliases, '[]');
  });
  // Your other addresses, learned from mail they sent under your name. Kept, so mail you later send to one of them
  // is never read as mail to a recruiter.
  const aliases = new Set(JSON.parse(getState(STATE.aliases, '[]')));
  const selves = new Set([...mine, ...aliases]);
  const forget = db.prepare(`DELETE FROM recruiter_contacts WHERE address = ?`);
  const more = await readNewMail(client, {
    query: QUERY, uidKey: STATE.uid, fields: { headers: BULK_HEADERS }, takeTurns,
    read: async (messages, uids) => {
      const found = [];
      for (const m of messages) {
        const from = people(m.envelope?.from)[0];
        if (from && !selves.has(from.address) && isYourName(from, myName)) {
          selves.add(from.address);
          aliases.add(from.address);
        }
        const contacts = contactsIn(m, selves, myName);
        if (!contacts.length) continue;   // step one said no: the text is never downloaded
        if (isJobEmail(m.envelope?.subject, await textOf(client, m))) found.push([m, contacts]);
      }
      return () => {
        for (const address of aliases) forget.run(address);
        for (const [m, contacts] of found) recordContacts(m, contacts.filter((c) => !selves.has(c.address)));
        setState(STATE.aliases, JSON.stringify([...aliases]));
        setState(STATE.read, String(Number(getState(STATE.read, '0')) + uids.length));
      };
    },
  });
  if (!more) setState(STATE.done, now());

  // Conversation and phone for recruiters who have written to you and were never looked up.
  const lookups = db.prepare(`SELECT c.address FROM recruiter_contacts c LEFT JOIN conversations v ON v.address = c.address
                              WHERE c.received > 0 AND v.address IS NULL ORDER BY c.last_at DESC LIMIT ?`).all(LOOKUPS_PER_PASS);
  for (const { address } of lookups) {
    await readConversation(client, address);
    await takeTurns();
  }
  return more;
}

// ── In the background ───────────────────────────────────────────────────────

const reader = backgroundReader({
  label: 'Recruiter audit', event: 'recruiter_audit', errorKey: STATE.error,
  notConnected: 'Recruiters are read from Gmail, and Gmail isn\'t set up. Open Settings to connect it.',
  firstAfterSeconds: 30, catchUpSeconds: CATCH_UP_SECONDS, idleMinutes: IDLE_MINUTES,
  pass: async (client, takeTurns) => {
    const before = auditStatus().recruiters;
    const more = await auditPass(client, { takeTurns });
    const found = auditStatus().recruiters - before;
    if (found > 0) logEvent('info', 'recruiter_audit', null, `Recruiter audit: ${found} new recruiter${found === 1 ? '' : 's'} found in your Gmail`);
    return more;
  },
});
export const startRecruiterAudit = reader.start;
/** Its part of Scan Gmail (scan.js): reads new mail and looks up recruiters' phones. */
export const scanRecruiters = () => reader.scan();
