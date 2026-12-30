// Has this recruiter written to you directly, and what is their phone number? Asked of Gmail per recruiter (you in To
// or Cc, auto-replies left out), so a draft to someone you're already talking with says so: a fresh email about another
// job does little there. A requirement blast you were BCC'd on doesn't count.
import { db, logEvent } from '../core/db.js';
import { now } from '../core/time.js';
import { cleanAddress } from '../recruiters/address.js';
import { extractPhone } from '../text/phone.js';
import { bodyOf, fetchMail, searchMail } from './client.js';
import { latestReply, NOT_AUTO_REPLY } from './latest-reply.js';
import { localTime, ownWords } from './messages.js';

db.exec(`
-- Recruiters who have written to you directly (from the per-recruiter read). count 0 = checked, nothing found.
CREATE TABLE IF NOT EXISTS conversations (
  address     TEXT PRIMARY KEY,                   -- recruiter address, lowercase
  count       INTEGER NOT NULL,                   -- emails from them to you
  last_at     TEXT,                               -- local time of the newest
  subject     TEXT,
  message_id  TEXT,                               -- the newest one's Message-ID, for the Gmail link
  checked_at  TEXT NOT NULL,
  latest_at   TEXT,                               -- the newest message in that thread, yours or theirs (latest-reply.js)
  latest_mine INTEGER,                            -- 1 = you wrote it
  latest_name TEXT,                               -- who did
  latest_text TEXT,
  latest_id   TEXT                                -- its Message-ID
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
// Databases made before 2026-12-30 don't have the latest reply; the next read of each recruiter fills it in.
const columns = new Set(db.prepare(`PRAGMA table_info(conversations)`).all().map((c) => c.name));
for (const [name, type] of [['latest_at', 'TEXT'], ['latest_mine', 'INTEGER'], ['latest_name', 'TEXT'], ['latest_text', 'TEXT'], ['latest_id', 'TEXT']]) {
  if (!columns.has(name)) db.exec(`ALTER TABLE conversations ADD COLUMN ${name} ${type}`);
}

export const conversationWith = (address) => db.prepare(`SELECT * FROM conversations WHERE address = ?`).get(cleanAddress(address)) ?? null;
/** The recruiter who wrote to you most recently, of those Runner has read. */
export const lastToWrite = () => db.prepare(`SELECT address, last_at FROM conversations WHERE count > 0 AND last_at IS NOT NULL ORDER BY last_at DESC LIMIT 1`).get() ?? null;
export const gmailPhoneFor = (address) => db.prepare(`SELECT * FROM recruiter_phones WHERE address = ?`).get(cleanAddress(address)) ?? null;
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
  const msgs = (await fetchMail(client, newest)).sort((x, y) => new Date(y.internalDate ?? 0) - new Date(x.internalDate ?? 0));   // newest first: their current number, not an old one
  for (const m of msgs) {
    // Only their own words: cuts off whatever they quoted or forwarded below, the same way told_locations does,
    // so a number belonging to someone else in the thread is never read as theirs.
    const phone = extractPhone(ownWords(await bodyOf(client, m)), a);
    if (!phone) continue;
    savePhoneStmt.run(a, phone, m.envelope?.messageId ?? null, localTime(m), now());
    logEvent('info', 'recruiter_phone', null, `Gmail: ${a}'s signature gives ${phone}`);
    return;
  }
}
const CONVO_QUERY = (a) => `from:${a} to:me ${NOT_AUTO_REPLY}`;
const saveStmt = db.prepare(`INSERT INTO conversations (address, count, last_at, subject, message_id, checked_at, latest_at, latest_mine, latest_name, latest_text, latest_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(address) DO UPDATE SET count = excluded.count, last_at = excluded.last_at, subject = excluded.subject,
            message_id = excluded.message_id, checked_at = excluded.checked_at, latest_at = excluded.latest_at, latest_mine = excluded.latest_mine,
            latest_name = excluded.latest_name, latest_text = excluded.latest_text, latest_id = excluded.latest_id`);
// Whether this recruiter has written to you and the latest reply in that thread (the conversations row), and their phone from their signature. The
// recruiter audit (recruiter-audit.js) calls it too, for recruiters found in your mail.
export async function readConversation(client, a) {
  const uids = await searchMail(client, CONVO_QUERY(a));
  let last = null;
  if (uids.length) [last] = await client.fetchAll([Math.max(...uids)], { uid: true, envelope: true, internalDate: true, threadId: true }, { uid: true });
  const latest = last ? await latestReply(client, last) : null;
  saveStmt.run(a, uids.length, last?.internalDate ? localTime(last) : null, last?.envelope?.subject ?? null, last?.envelope?.messageId ?? null, now(),
    latest?.at ?? null, latest ? Number(latest.mine) : null, latest?.name ?? null, latest?.text ?? null, latest?.messageId ?? null);
  await readRecruiterPhone(client, a, uids);
}
