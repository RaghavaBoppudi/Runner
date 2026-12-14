// Local SQLite (Node's built-in node:sqlite): the bot's log of everything.
//   jobs              every posting scraped (or pasted on Manual), with why it was kept or dropped
//   applications      one row per drafted email: resume, recipient, queue/hold state, approve/send times
//   vendor_locks      permanent "this vendor only ever gets resume N" rules
//   vendor_blacklist  vendors never to email: a domain, an address or a company name
//   vendor_status     where you stand with each recruiter (you set it; the bot can't read your inbox)
//   audit             who/when for every lock change and hold decision
//   events            the full automation log (polls, errors, matches, sends)
//   state             small key/value store (last seen nvoids id, pause switches, pacing clock)
import { DatabaseSync } from 'node:sqlite';
import { existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.js';

export const DB_PATH = join(config.dataDir, 'runner.db');
// One-time move from the pre-rename filename. Runs before the database is opened, and only when the new file
// doesn't exist yet, so the WAL and shared-memory files travel with it.
// Older names, newest first: RuNvoids, then Runevoid.
for (const legacy of ['runvoids.db', 'runevoid.db'].map(f => join(config.dataDir, f))) {
  if (existsSync(DB_PATH) || !existsSync(legacy)) continue;
  for (const suffix of ['', '-wal', '-shm']) if (existsSync(legacy + suffix)) renameSync(legacy + suffix, DB_PATH + suffix);
}
export const db = new DatabaseSync(DB_PATH);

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
  scraped_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_status  ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_hash    ON jobs(jd_hash);
CREATE INDEX IF NOT EXISTS idx_jobs_scraped ON jobs(scraped_at);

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
  error             TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_apps_status ON applications(status);
CREATE INDEX IF NOT EXISTS idx_apps_to     ON applications(to_email);
CREATE INDEX IF NOT EXISTS idx_apps_sent   ON applications(status, sent_at);
CREATE INDEX IF NOT EXISTS idx_apps_upd    ON applications(status, updated_at);
CREATE INDEX IF NOT EXISTS idx_apps_made   ON applications(created_at);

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

DROP TABLE IF EXISTS autoreplies;               -- after-hours replies were removed (Dec 2026)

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

// Columns added after a database was first made (CREATE TABLE IF NOT EXISTS leaves an existing table as it was).
const hasColumn = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some(r => r.name === col);
// recruiter_phone: from the posting's signature. NULL = not read yet (filled at startup), '' = the posting has none.
if (!hasColumn('jobs', 'recruiter_phone')) db.exec(`ALTER TABLE jobs ADD COLUMN recruiter_phone TEXT`);
if (!hasColumn('jobs', 'jd_reread')) db.exec(`ALTER TABLE jobs ADD COLUMN jd_reread INTEGER`);   // 1 once re-read with the Dec 2026 JD parser
if (!hasColumn('applications', 'delivered_as')) db.exec(`ALTER TABLE applications ADD COLUMN delivered_as TEXT`);   // 'draft' when saved to Drafts instead of sent
db.exec(`DROP INDEX IF EXISTS idx_jobs_phone`);   // replaced by idx_jobs_phone_lower: phones are looked up per address now
// Addresses are compared lower-cased everywhere (recruiter pages, the warning boxes on a draft, the per-recipient
// limits): these let SQLite find one address directly instead of reading every row. The expressions must stay
// written exactly as the queries write them, lower(to_email) and lower(recruiter_email), or SQLite won't use them.
db.exec(`CREATE INDEX IF NOT EXISTS idx_apps_status_to ON applications(status, lower(to_email), sent_at)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_jobs_recruiter_lower ON jobs(lower(recruiter_email), id)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_jobs_phone_lower ON jobs(lower(recruiter_email), id) WHERE recruiter_phone != ''`);
// A token that changes whenever anything in the database changes: writes through this connection (total_changes),
// commits from any other (data_version), and a restart. Pages poll with it to skip redrawing what hasn't changed.
const STARTED = Date.now().toString(36);
const TOTAL_CHANGES = db.prepare(`SELECT total_changes() n`);
const DATA_VERSION = db.prepare(`PRAGMA data_version`);
export const dbVersion = () => `${STARTED}.${DATA_VERSION.get().data_version}.${TOTAL_CHANGES.get().n}`;

/** SQL for the domain of an address column (a.to_email → cdf.com). Queries must use this to get idx_apps_status_domain. */
export const domainOf = (column) => `substr(lower(${column}), instr(${column}, '@') + 1)`;
// "Others at the same company" on a draft: sends to the same domain, found directly rather than by reading every send.
db.exec(`CREATE INDEX IF NOT EXISTS idx_apps_status_domain ON applications(status, ${domainOf('to_email')}, sent_at)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_apps_status_made ON applications(status, created_at)`);   // the activity heatmap's daily counts

const p = (n) => String(n).padStart(2, '0');
// Local wall-clock time, sortable: "2026-10-21 14:05:09"
export const fmtLocal = (d) => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
export const now = () => fmtLocal(new Date());
export const today = () => now().slice(0, 10);
/** Monday 00:00 of this week, local time. */
export function startOfWeek() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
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

// Dry run: everything runs except the actual send. DRY_RUN in .env is the starting value; the switch in the
// dashboard overrides it from then on (stored in state, so it survives restarts).
export const isDryRun = () => { const v = getState('dry_run'); return v === null ? config.dryRun : v === '1'; };
// Drafts mode: approved emails go to your mailbox's Drafts instead of out. DELIVERY_MODE in .env is the starting
// value; the switch in Settings overrides it from then on.
export const deliveryMode = () => getState('delivery_mode') ?? config.deliveryMode;
export function setDeliveryMode(mode) {
  const m = mode === 'drafts' ? 'drafts' : 'send';
  setState('delivery_mode', m);
  logEvent('info', 'delivery_mode', null, m === 'drafts' ? 'Drafts mode on: approved emails are saved to Drafts, not sent' : 'Drafts mode off: approved emails are sent');
}

export function setDryRun(on) {
  setState('dry_run', on ? '1' : '0');
  logEvent('info', on ? 'dry_run_on' : 'dry_run_off', null, on ? 'Dry run turned on: nothing will be sent' : 'Dry run turned off: emails really go out');
}

export const getJob = (id) => db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(Number(id));
export const getApp = (id) => db.prepare(`SELECT * FROM applications WHERE id = ?`).get(Number(id));
/** An email's resume ranking: every resume's score and the skills it matched, best first. */
export const rankingOf = (app) => JSON.parse(app.ranking_json || '[]');
/** One resume's entry in an email's ranking, or a bare entry when that resume wasn't ranked. */
export const rankingEntry = (app, folder) => rankingOf(app).find((r) => r.folder === folder) ?? { folder, matched: [] };

export function setJobStatus(id, status, reason = null) {
  db.prepare(`UPDATE jobs SET status = ?, status_reason = ?, updated_at = ? WHERE id = ?`).run(status, reason, now(), id);
}

export function updateApp(id, fields) {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE applications SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .run(...keys.map(k => fields[k]), now(), id);
}
