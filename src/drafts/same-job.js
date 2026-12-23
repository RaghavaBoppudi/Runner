// One client job often reaches you through several vendors, each with its own wording. These find the other times you
// have met a job, by how alike the descriptions are, so a draft or a Dice posting can say so. Nothing is hidden or held:
// each vendor is a separate chance, and only you can tell whether two of them would submit you to the same client.
import { config } from '../core/config.js';
import { db, fmtLocal } from '../core/db.js';
import { recentSql } from '../core/listing-window.js';
import { similarityAtLeast } from './rules.js';

const since = () => fmtLocal(new Date(Date.now() - config.sameJobDays * 86_400_000));

/** The rows whose description matches this job's, in the order given, each with `alike` (70–100, a percentage). */
function alikeRows(job, rows) {
  if (!job.jd_text) return [];
  return rows.map((r) => ({ ...r, alike: Math.round(similarityAtLeast(config.repostSimilarity, job.jd_text, r.jd_text) * 100) })).filter((r) => r.alike);
}

// Every email sent lately, with its job's text. Kept until another email goes out: a page of Dice postings compares each
// one with all of them. The day is part of the stamp because the oldest ones drop out as days pass.
let sends = { stamp: '', rows: [], found: new Map() };
function recentSends() {
  const from = since();
  const { n, last } = db.prepare(`SELECT COUNT(*) n, MAX(id) || ' ' || MAX(sent_at) last FROM applications WHERE status = 'sent' AND sent_at >= ?`).get(from);
  const stamp = `${from.slice(0, 10)}|${n}|${last}`;
  if (sends.stamp !== stamp) {
    sends = { stamp, found: new Map(), rows: db.prepare(`SELECT a.id, a.job_id, lower(a.to_email) to_email, a.sent_at, j.jd_text FROM applications a JOIN jobs j ON j.id = a.job_id
                                                         WHERE a.status = 'sent' AND a.sent_at >= ? ORDER BY a.sent_at DESC`).all(from) };
  }
  return sends;
}

/** Emails sent lately for what looks like this job, newest first, leaving out this posting's own and any to `address`. */
export function emailedElsewhere(job, address = '') {
  const { rows, found } = recentSends();
  const key = `${job.id}|${job.jd_hash}`;
  if (!found.has(key)) found.set(key, alikeRows(job, rows).map(({ jd_text, ...r }) => r));
  return found.get(key).filter((r) => r.job_id !== job.id && r.to_email !== address.toLowerCase());
}

/** Drafts from other recruiters, waiting in Drafts right now, for what looks like this job. */
export function waitingElsewhere(job, address) {
  const recent = recentSql('j.');   // only drafts the Queue shows
  const rows = db.prepare(`SELECT a.id, j.jd_text FROM applications a JOIN jobs j ON j.id = a.job_id
                           WHERE a.status IN ('draft','held','failed') AND a.job_id != ? AND lower(a.to_email) != lower(?)
                             AND (a.status != 'draft' OR j.source = 'manual' OR ${recent.sql}) ORDER BY a.id DESC`).all(job.id, address, ...recent.params);
  return alikeRows(job, rows);
}

/** Dice jobs you marked Applied lately that look like this job, newest first. */
export function appliedOnDice(job) {
  // +source keeps SQLite on the status index: a handful of jobs, not every Dice posting ever read.
  const rows = db.prepare(`SELECT id, title, company, jd_text, updated_at FROM jobs WHERE +source = 'dice' AND status = 'applied_site' AND updated_at >= ? AND id != ?
                           ORDER BY updated_at DESC`).all(since(), job.id);
  return alikeRows(job, rows);
}
