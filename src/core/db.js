// Local SQLite (Node's built-in node:sqlite): the bot's log of everything.
//   jobs              every posting read from nvoids or Dice, or pasted by you, with why it was kept or dropped
//   applications      one row per drafted email: resume, recipient, queue/hold state, approve/send times
//   vendor_locks      permanent "this vendor only ever gets resume N" rules
//   vendor_blacklist  vendors never to email: a domain, an address or a company name
//   vendor_status     where you stand with each recruiter (you set it; the bot can't read your inbox)
//   audit             who/when for every lock change and hold decision
//   events            the full automation log (polls, errors, matches, sends)
//   state             small key/value store (last seen nvoids id, pause switches, pacing clock)
// The mail scanners keep their own tables next to their code (src/gmail/).
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { now } from './time.js';

export const DB_PATH = join(config.dataDir, 'runner.db');
export const db = new DatabaseSync(DB_PATH);

/** SQL for the domain of an address column (a.to_email → cdf.com). Queries must use this to get idx_apps_status_domain. */
export const domainOf = (column) => `substr(lower(${column}), instr(${column}, '@') + 1)`;

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS jobs (
  id               INTEGER PRIMARY KEY,           -- nvoids job id; manual JDs are 1001, 1002, …; Dice from 100000000
  uid              TEXT,
  url              TEXT NOT NULL,
  title            TEXT NOT NULL,
  location_listed  TEXT,                          -- nvoids' location column
  location_jd      TEXT,                          -- location found in the JD text (often more accurate)
  posted_raw       TEXT,
  posted_at        TEXT,                          -- nvoids' clock (IST), as text
  posted_utc       TEXT,                          -- the same moment in UTC (ISO), for "is it fresh?"
  recruiter_email  TEXT,
  recruiter_name   TEXT,
  recruiter_phone  TEXT,                          -- from the posting's signature ('' = none)
  company          TEXT,
  jd_text          TEXT,
  jd_hash          TEXT,
  match_score      INTEGER,
  match_method     TEXT,
  ranking_json     TEXT,
  status           TEXT NOT NULL DEFAULT 'new',   -- new | filtered_out | low_match | no_email | no_resume | pending_approval | queued | held | sent | skipped | failed | expired | error | dice_apply | applied_site
  status_reason    TEXT,
  source           TEXT NOT NULL DEFAULT 'nvoids', -- nvoids | manual | dice
  ref_id           TEXT,                          -- the poster's own job number (manual JDs)
  apply_kind       TEXT,                          -- Dice: 'easy' (Easy Apply) or '' (applied on the company's site)
  scraped_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_status  ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_hash    ON jobs(jd_hash);
CREATE INDEX IF NOT EXISTS idx_jobs_scraped ON jobs(scraped_at);
CREATE INDEX IF NOT EXISTS idx_jobs_dice    ON jobs(source, uid) WHERE source = 'dice';
-- Addresses are compared lower-cased everywhere (recruiter pages, a draft's warning boxes, the per-recipient limits).
-- These expressions must stay written exactly as the queries write them, or SQLite won't use the index.
CREATE INDEX IF NOT EXISTS idx_jobs_recruiter_lower ON jobs(lower(recruiter_email), id);
CREATE INDEX IF NOT EXISTS idx_jobs_phone_lower     ON jobs(lower(recruiter_email), id) WHERE recruiter_phone != '';

CREATE TABLE IF NOT EXISTS applications (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id            INTEGER NOT NULL UNIQUE REFERENCES jobs(id),
  resume_folder     TEXT NOT NULL,                -- resume name (file name without .docx)
  resume_path       TEXT NOT NULL,
  match_score       INTEGER,
  match_method      TEXT,
  ranking_json      TEXT,                         -- every resume's score, for the dashboard
  to_email          TEXT NOT NULL,
  cc_emails         TEXT,                         -- NULL = your saved CC list at send time
  subject           TEXT NOT NULL,
  auto_subject      TEXT,                         -- the subject as generated; differs from subject once you edit it
  body              TEXT NOT NULL,
  auto_body         TEXT,                         -- the body as generated; differs from body once you edit it
  location          TEXT,
  flags_json        TEXT,                         -- warnings from the filters (hotlist tag, scrubbed words…)
  thin              INTEGER NOT NULL DEFAULT 0,   -- JD named too few skills to rank resumes reliably
  locked            INTEGER NOT NULL DEFAULT 0,   -- resume chosen by a vendor lock, not by matching
  status            TEXT NOT NULL DEFAULT 'draft', -- draft | queued | sending | sent | held | failed | skipped | expired
  hold_kind         TEXT,                         -- same_day | lock_missing | lock_low_fit | lock_edited | repost | weekly_cap | …
  hold_reason       TEXT,
  todays_folder     TEXT,                         -- the resume this vendor already got (same-day or repost hold)
  override_repost   INTEGER NOT NULL DEFAULT 0,   -- you chose "send anyway" on a repost hold
  override_same_day INTEGER NOT NULL DEFAULT 0,   -- you chose "Send Anyway": over the daily limit for this recruiter
  queued_at         TEXT,
  send_after        TEXT,                         -- not before this local time ("send tomorrow" / "next week")
  approved_at       TEXT,
  sent_at           TEXT,
  sent_cc           TEXT,                         -- the CC list that actually went out ('' = none)
  sent_resume       TEXT,                         -- copy of the exact file attached, under data/sent-resumes/
  message_id        TEXT,
  delivered_as      TEXT,                         -- 'draft' when saved to your mailbox's Drafts instead of sent
  error             TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_apps_status ON applications(status);
CREATE INDEX IF NOT EXISTS idx_apps_to     ON applications(to_email);
CREATE INDEX IF NOT EXISTS idx_apps_sent   ON applications(status, sent_at);
CREATE INDEX IF NOT EXISTS idx_apps_upd    ON applications(status, updated_at);
CREATE INDEX IF NOT EXISTS idx_apps_made   ON applications(created_at);
CREATE INDEX IF NOT EXISTS idx_apps_status_to     ON applications(status, lower(to_email), sent_at);
CREATE INDEX IF NOT EXISTS idx_apps_status_domain ON applications(status, ${domainOf('to_email')}, sent_at);   -- others at the same company
CREATE INDEX IF NOT EXISTS idx_apps_status_made   ON applications(status, created_at);                          -- the activity heatmap

CREATE TABLE IF NOT EXISTS vendor_locks (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  domain         TEXT NOT NULL,                   -- cdf.com
  local          TEXT NOT NULL DEFAULT '',        -- '' = everyone at the domain; 'abc' = only abc@cdf.com
  resume_folder  TEXT NOT NULL,
  reason         TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  UNIQUE(domain, local)
);

CREATE TABLE IF NOT EXISTS vendor_blacklist (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  term        TEXT NOT NULL UNIQUE,
  note        TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vendor_status (
  address     TEXT PRIMARY KEY,                   -- recruiter address, lowercase
  status      TEXT NOT NULL,                      -- rtr | submitted | interview | offer | placed | not_interested
  on_date     TEXT,                               -- YYYY-MM-DD
  note        TEXT,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  ts      TEXT NOT NULL,
  action  TEXT NOT NULL,
  detail  TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  ts       TEXT NOT NULL,
  level    TEXT NOT NULL,                         -- info | warn | error
  type     TEXT NOT NULL,
  job_id   INTEGER,
  message  TEXT NOT NULL,
  data     TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);

CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT);
`);

// Databases made before 2026-12-29 don't have auto_subject; refreshDrafts fills it in at the next start.
if (!db.prepare(`PRAGMA table_info(applications)`).all().some((c) => c.name === 'auto_subject')) db.exec(`ALTER TABLE applications ADD COLUMN auto_subject TEXT`);

// A token that changes whenever anything in the database changes: writes through this connection (total_changes),
// commits from any other (data_version), and a restart. Pages poll with it to skip redrawing what hasn't changed.
const STARTED = Date.now().toString(36);
const TOTAL_CHANGES = db.prepare(`SELECT total_changes() n`);
const DATA_VERSION = db.prepare(`PRAGMA data_version`);
export const dbVersion = () => `${STARTED}.${DATA_VERSION.get().data_version}.${TOTAL_CHANGES.get().n}`;

/** Runs fn as one transaction: all of its writes are kept, or none if it throws. fn must not await. */
export function transaction(fn) {
  db.exec('BEGIN');
  try { fn(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function logEvent(level, type, jobId, message, data) {
  const ts = now();
  db.prepare(`INSERT INTO events (ts, level, type, job_id, message, data) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(ts, level, type, jobId ?? null, message, data === undefined ? null : JSON.stringify(data));
  (level === 'error' ? console.error : console.log)(`[${ts}] ${level.toUpperCase().padEnd(5)} ${type}${jobId ? ` #${jobId}` : ''}: ${message}`);
}

export function audit(action, detail) {
  db.prepare(`INSERT INTO audit (ts, action, detail) VALUES (?, ?, ?)`).run(now(), action, typeof detail === 'string' ? detail : JSON.stringify(detail));
}

export const getState = (key, fallback = null) => db.prepare(`SELECT value FROM state WHERE key = ?`).get(key)?.value ?? fallback;
export const setState = (key, value) =>
  db.prepare(`INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, String(value));

export const getJob = (id) => db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(Number(id));
export const getApp = (id) => db.prepare(`SELECT * FROM applications WHERE id = ?`).get(Number(id));
export function setJobStatus(id, status, reason = null) {
  db.prepare(`UPDATE jobs SET status = ?, status_reason = ?, updated_at = ? WHERE id = ?`).run(status, reason, now(), id);
}

export function updateApp(id, fields) {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE applications SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .run(...keys.map(k => fields[k]), now(), id);
}
