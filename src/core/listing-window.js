// Recent listings only: the Settings switch that keeps Runner to postings from the last so many hours (48 by
// default, changed beside the switch). While it's on:
//   - the Queue, its counts and Boards' Dice lists hide older postings (nothing is skipped or changed: turn the switch
//     off and they're all back, exactly as they were)
//   - Rescan resumes only re-matches drafts and Dice postings inside the window
//   - fetching walks back through nvoids' listing pages until it reaches the window's edge, so a fresh install (or a
//     Mac that was asleep) starts with the whole window instead of one page; older postings are never read
//   - Dice is searched for the last 3 days instead of today when the window is longer than 24h
// Drafts you pasted yourself, held drafts and failed sends always show: those are waiting on you, whatever their age.
import { config } from './config.js';
import { getState, setState, logEvent } from './db.js';
import { fmtLocal } from './time.js';

export const windowHours = () => config.listingWindowHours;
/** On unless you turned it off in Settings. */
export const windowOn = () => getState('listing_window', '1') === '1';

export function setWindowOn(on) {
  setState('listing_window', on ? '1' : '0');
  logEvent('info', 'listing_window', null, on
    ? `Recent listings only: on (last ${windowHours()}h)` : 'Recent listings only: off, showing every listing');
}

/** The oldest posting time still inside the window (ms since epoch), or null while the switch is off. */
export const windowCutoffMs = () => (windowOn() ? Date.now() - windowHours() * 3_600_000 : null);

/** True when a posting's time (ISO string) is older than the window. A posting with no time is never "old". */
export function isOld(postedUtc, cutoffMs = windowCutoffMs()) {
  if (cutoffMs === null || !postedUtc) return false;
  const t = Date.parse(postedUtc);
  return Number.isFinite(t) && t < cutoffMs;
}

/**
 * SQL that keeps only postings inside the window, for a query on jobs (alias: 'j.' or ''). posted_utc is UTC and
 * scraped_at is local wall-clock time (a posting nvoids gave no time for), so each gets its own cutoff.
 * Returns { sql, params }: sql is '1' (everything) while the switch is off.
 */
export function recentSql(alias = '') {
  const cutoff = windowCutoffMs();
  if (cutoff === null) return { sql: '1', params: [] };
  return {
    sql: `((${alias}posted_utc IS NOT NULL AND ${alias}posted_utc >= ?) OR (${alias}posted_utc IS NULL AND ${alias}scraped_at >= ?))`,
    params: [new Date(cutoff).toISOString(), fmtLocal(new Date(cutoff))],
  };
}

/**
 * SQL that keeps the drafts the Drafts page shows, for a query on applications a joined with jobs j: postings inside the
 * window, and whatever their age, the ones waiting on you (pasted, held or failed). Returns { sql, params }.
 */
export function shownDraftsSql() {
  const recent = recentSql('j.');
  return { sql: `(a.status != 'draft' OR j.source = 'manual' OR ${recent.sql})`, params: recent.params };
}

export const staleReason = () => `posted more than ${windowHours()}h ago`;
