// Submissions: every RTR (right to represent) a recruiter has emailed you, and what you sent back. This folder:
//   scanner.js      reads your Gmail in passes and finds the RTRs, and the vendors you sent documents to without one
//   rtr.js          reads one RTR: is it one, the role, where the job is, who it really came from
//   lookup.js       reads everything that belongs to one RTR: your replies, your documents, what they asked for
//   documents.js    what a file or a reply is (DL, visa, I-94, skill matrix…) and the Status line
//   attachments.js  downloads and reads attachments, with OCR for scans, each one once
//   ai.js           Claude's optional second reading
//   rows.js         the rows the Submissions page shows
//   store.js        this file: the tables, recording an RTR, and the client you typed in
//
// One row per sender and role: the same role from the same sender again (a new thread) adds to its count; the same role
// from a different sender is its own row, flagged on the page, since two vendors submitting you to one job can get you
// rejected.
import { db } from '../../core/db.js';
import { now } from '../../core/time.js';
import { cityState } from '../../text/place.js';
import { ROLE_NOT_NAMED, roleKey, rtrRole } from './rtr.js';

db.exec(`
CREATE TABLE IF NOT EXISTS submissions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  sender          TEXT NOT NULL,                  -- lowercase address the RTR came from
  sender_name     TEXT,
  origin          TEXT,                           -- an RTR one of your recruiters passed on: who it really came from (the quote's "… wrote:")
  origin_name     TEXT,
  role            TEXT NOT NULL,
  role_key        TEXT NOT NULL,                  -- role, lowercase, letters and digits only: what "same role" means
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
  told            TEXT,                           -- where you told them you live, from that reply or its skill matrix
  told_source     TEXT,                           -- email | <attachment name>
  dl_state        TEXT,                           -- state on the licence you attached (OCR), 'TX'
  dl_city         TEXT,
  dl_file         TEXT,
  dl_quote        TEXT,                           -- the licence lines the state and city were read from
  status          TEXT,                           -- "RTR sent - unable to pull i94 - DL, visa and i94 copy sent"
  role_found      TEXT,                           -- the role from the email the RTR replied to, or Claude, when the RTR doesn't name it
  role_location   TEXT,                           -- where the job is: "Location:" in the RTR or the email it replied to
  ai              TEXT,                           -- Claude's reading (ai.js), as JSON, when it's on
  no_rtr          INTEGER,                        -- found from your sent mail: you sent them documents, and no RTR came
  checked_at      TEXT,                           -- last look for your reply
  updated_at      TEXT NOT NULL,
  UNIQUE(sender, role_key)
);
`);
db.exec(`
-- What you typed in, by Gmail thread, so it survives Runner reading your mail again with new rules (rows are rebuilt then).
CREATE TABLE IF NOT EXISTS submission_notes (
  thread_id  TEXT PRIMARY KEY,
  notes      TEXT NOT NULL,                       -- from an earlier Notes column; '' now
  ip_client  TEXT,                                -- the IP / client you typed in
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS submission_threads (
  thread_id     TEXT PRIMARY KEY,                 -- one row per Gmail thread already counted
  submission_id INTEGER NOT NULL
);`);
// A column added after the table first shipped.
if (!db.prepare(`PRAGMA table_info(submissions)`).all().some((c) => c.name === 'no_rtr')) db.exec(`ALTER TABLE submissions ADD COLUMN no_rtr INTEGER`);

// ── Recording an RTR ────────────────────────────────────────────────────────

export const threadSeen = db.prepare(`SELECT submission_id FROM submission_threads WHERE thread_id = ?`);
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
  const unnamed = role === ROLE_NOT_NAMED;
  const key = `${rtr.noRtr ? 'no rtr: ' : ''}${unnamed ? `role not named${rtr.threadId ? ` #${rtr.threadId}` : ''}` : roleKey(role)}${rtr.origin ? ` via ${rtr.origin}` : ''}`;
  const place = cityState({ title: rtr.subject, jd_text: rtr.text }) || '';
  const existing = bySenderRole.get(rtr.sender, key);
  let id, result;
  if (existing) {
    const newer = rtr.at >= existing.last_at;
    db.prepare(`UPDATE submissions SET rtr_count = rtr_count + 1, first_at = min(first_at, :at), last_at = max(last_at, :at),
                thread_id = CASE WHEN :newer THEN :threadId ELSE thread_id END, thread_at = CASE WHEN :newer THEN :at ELSE thread_at END,
                message_id = CASE WHEN :newer THEN :messageId ELSE message_id END, subject = CASE WHEN :newer THEN :subject ELSE subject END,
                phone = coalesce(phone, :phone), job_location = coalesce(nullif(job_location, ''), :place),
                sender_name = CASE WHEN :newer AND :name != '' THEN :name ELSE sender_name END, checked_at = CASE WHEN :newer THEN NULL ELSE checked_at END,
                updated_at = :now WHERE id = :id`)
      .run({ at: rtr.at, newer: newer ? 1 : 0, threadId: rtr.threadId ?? null, messageId: rtr.messageId ?? null, subject: rtr.subject ?? '',
        phone: rtr.phone || null, place, name: rtr.name ?? '', now: now(), id: existing.id });
    id = existing.id; result = 'repeat';
  } else {
    id = db.prepare(`INSERT INTO submissions (sender, sender_name, origin, origin_name, role, role_key, job_location, subject, phone, first_at, last_at, thread_id, thread_at, message_id, no_rtr, updated_at)
                     VALUES (:sender, :name, :origin, :originName, :role, :key, :place, :subject, :phone, :at, :at, :threadId, :at, :messageId, :noRtr, :now)`)
      .run({ sender: rtr.sender, name: rtr.name ?? '', origin: rtr.origin ?? null, originName: rtr.originName ?? null, role, key, place,
        subject: rtr.subject ?? '', phone: rtr.phone || null, at: rtr.at, threadId: rtr.threadId ?? null, messageId: rtr.messageId ?? null, noRtr: rtr.noRtr ? 1 : null, now: now() }).lastInsertRowid;
    result = 'new';
  }
  if (rtr.threadId) db.prepare(`INSERT OR IGNORE INTO submission_threads (thread_id, submission_id) VALUES (?, ?)`).run(rtr.threadId, id);
  return result;
}

/** Saves the IP / Client you typed on one row, under every Gmail thread it covers so it survives a re-read. '' clears it. */
export function setSubmissionClient(id, value) {
  const client = String(value ?? '').trim().slice(0, 200);
  const threads = db.prepare(`SELECT thread_id FROM submission_threads WHERE submission_id = ?`).all(Number(id));
  if (!threads.length) throw new Error('That submission is no longer there. Reload the page.');
  for (const { thread_id } of threads) {
    db.prepare(`INSERT INTO submission_notes (thread_id, notes, ip_client, updated_at) VALUES (?, '', ?, ?)
                ON CONFLICT(thread_id) DO UPDATE SET ip_client = excluded.ip_client, updated_at = excluded.updated_at`).run(thread_id, client, now());
  }
  db.prepare(`DELETE FROM submission_notes WHERE notes = '' AND coalesce(ip_client, '') = ''`).run();
  return { client };
}
