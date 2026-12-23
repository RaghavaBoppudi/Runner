// Has this recruiter written to you directly, and what is their phone number? Asked of Gmail per recruiter (you in To
// or Cc, auto-replies left out), so a draft to someone you're already talking with says so: a fresh email about another
// job does little there. A requirement blast you were BCC'd on doesn't count.
import { db, fmtLocal, logEvent, now } from '../core/db.js';
import { extractPhone } from '../text/phone.js';
import { bodyOf } from './client.js';
import { ownWords } from './messages.js';

db.exec(`
-- Recruiters who have written to you directly (from the per-recruiter read). count 0 = checked, nothing found.
CREATE TABLE IF NOT EXISTS conversations (
  address     TEXT PRIMARY KEY,                   -- recruiter address, lowercase
  count       INTEGER NOT NULL,                   -- emails from them to you
  last_at     TEXT,                               -- local time of the newest
  subject     TEXT,
  message_id  TEXT,                               -- the newest one's Message-ID, for the Gmail link
  checked_at  TEXT NOT NULL
);
-- A recruiter's own phone, read from their signature in an email they sent you (same per-recruiter read as
-- conversations, above). Only ever set from a message whose From is this exact address, and only from the
-- text above their quoted reply, so a number belonging to someone else on the thread -- you, a different
-- recruiter CC'd, something forwarded -- never ends up attached to them.
CREATE TABLE IF NOT EXISTS recruiter_phones (
  address     TEXT PRIMARY KEY,
  phone       TEXT NOT NULL,
  message_id  TEXT,
  said_at     TEXT,
  updated_at  TEXT NOT NULL
);`);

export const conversationWith = (address) => db.prepare(`SELECT * FROM conversations WHERE address = ?`).get(String(address ?? '').trim().toLowerCase()) ?? null;
export const gmailPhoneFor = (address) => db.prepare(`SELECT * FROM recruiter_phones WHERE address = ?`).get(String(address ?? '').trim().toLowerCase()) ?? null;
const savePhoneStmt = db.prepare(`INSERT INTO recruiter_phones (address, phone, message_id, said_at, updated_at) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(address) DO UPDATE SET phone = excluded.phone, message_id = excluded.message_id, said_at = excluded.said_at, updated_at = excluded.updated_at
            WHERE excluded.said_at >= recruiter_phones.said_at`);
const RECRUITER_PHONE_SCAN = 5;   // their newest emails to you, checked newest first until one's signature has a number
// Reads a recruiter's own phone out of their signature, from the newest of their emails to you that has one.
// Skipped once a phone is already on file for them -- a signature number doesn't change often, and re-reading
// message bodies on every scan would be wasted IMAP traffic for no benefit.
async function readRecruiterPhone(client, a, uids) {
  if (gmailPhoneFor(a) || !uids.length) return;
  const newest = [...uids].sort((x, y) => y - x).slice(0, RECRUITER_PHONE_SCAN);
  const msgs = (await client.fetchAll(newest, { uid: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true }))
    .sort((x, y) => new Date(y.internalDate ?? 0) - new Date(x.internalDate ?? 0));   // newest first: their current number, not an old one
  for (const m of msgs) {
    // Only their own words: cuts off whatever they quoted or forwarded below, the same way told_locations does,
    // so a number belonging to someone else in the thread is never read as theirs.
    const phone = extractPhone(ownWords(await bodyOf(client, m)), a);
    if (!phone) continue;
    savePhoneStmt.run(a, phone, m.envelope?.messageId ?? null, fmtLocal(new Date(m.internalDate ?? Date.now())), now());
    logEvent('info', 'recruiter_phone', null, `Gmail: ${a}'s signature gives ${phone}`);
    return;
  }
}
const CONVO_QUERY = (a) => `from:${a} to:me -subject:"automatic reply" -subject:"out of office" -subject:autoreply -subject:"auto reply"`;
// Whether this recruiter has written to you (the conversations row), and their phone from their signature. The
// recruiter audit (recruiter-audit.js) calls it too, for recruiters found in your mail.
export async function readConversation(client, a) {
  const uids = (await client.search({ gmraw: CONVO_QUERY(a) }, { uid: true })) || [];
  let last = null;
  if (uids.length) [last] = await client.fetchAll([Math.max(...uids)], { uid: true, envelope: true, internalDate: true }, { uid: true });
  db.prepare(`INSERT INTO conversations (address, count, last_at, subject, message_id, checked_at) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(address) DO UPDATE SET count = excluded.count, last_at = excluded.last_at, subject = excluded.subject,
              message_id = excluded.message_id, checked_at = excluded.checked_at`)
    .run(a, uids.length, last?.internalDate ? fmtLocal(new Date(last.internalDate)) : null, last?.envelope?.subject ?? null, last?.envelope?.messageId ?? null, now());
  await readRecruiterPhone(client, a, uids);
}
