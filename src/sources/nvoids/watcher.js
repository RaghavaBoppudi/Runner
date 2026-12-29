// Checks nvoids every minute: new listings → job page → filters → a draft that waits for your approval.
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../../core/config.js';
import { db, getJob, getState, logEvent, setJobStatus, setState } from '../../core/db.js';
import { isOld, staleReason, windowCutoffMs, windowHours } from '../../core/listing-window.js';
import { MINUTE, now } from '../../core/time.js';
import { makeDraft } from '../../drafts/make-draft.js';
import { openTwins, repostedAs, repostOf, touched } from '../../drafts/open-reposts.js';
import { classify, isAdvert, titleReject } from '../../matching/filters.js';
import { extractPhone } from '../../text/phone.js';
import { jdHash } from '../../text/posting.js';
import { watcherPaused } from '../paused.js';
import { fetchJobDetail, fetchNewListings } from './site.js';

const DETAIL_DELAY_MS = 300;   // short pause between one worker's detail-page requests
const DETAIL_CONCURRENCY = 6;  // detail pages fetched at once

function insertListing(row) {
  const t = now();
  const res = db.prepare(`INSERT OR IGNORE INTO jobs (id, uid, url, title, location_listed, posted_raw, posted_at, posted_utc, status, scraped_at, updated_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`)
    .run(row.id, row.uid, row.url, row.title, row.location_listed, row.posted_raw, row.posted_at, row.posted_utc, t, t);
  return res.changes > 0;
}

/** Read one posting and decide. True when it made a draft. */
async function processJob(id) {
  const job = getJob(id);

  if (isAdvert(job)) { setJobStatus(id, 'filtered_out', 'advert, not a requirement'); return false; }
  // Decided on the title alone: no need to load the posting's page.
  const byTitle = titleReject(job.title ?? '');
  if (byTitle) { setJobStatus(id, 'filtered_out', byTitle); return false; }

  const d = await fetchJobDetail(job.url);
  db.prepare(`UPDATE jobs SET recruiter_email = ?, recruiter_name = ?, company = ?, jd_text = ?, jd_hash = ?, location_jd = ?, recruiter_phone = ?, updated_at = ? WHERE id = ?`)
    .run(d.recruiter_email, d.recruiter_name, d.company, d.jd_text, jdHash(d.jd_text), d.location_jd, extractPhone(d.jd_text, d.recruiter_email), now(), id);
  Object.assign(job, d);

  const verdict = classify(job);
  if (!verdict.keep) { setJobStatus(id, 'filtered_out', verdict.reason); return false; }

  if (!job.recruiter_email) { setJobStatus(id, 'no_email', 'no recruiter email on the posting'); logEvent('warn', 'no_email', id, `${job.title}: kept, but the posting has no email`); return false; }

  // A repost of a job already in your Queue: one draft, not two. The newer posting replaces an untouched draft
  // (so the Queue shows the live posting and its age); a draft you pasted, edited or have on hold is kept.
  const twins = openTwins(job), twin = twins.find(touched);
  if (twin) {
    setJobStatus(id, 'filtered_out', repostOf(twin.job_id));
    logEvent('info', 'repost_open', id, `${job.title}: ${repostOf(twin.job_id)} (kept that one: ${twin.source === 'manual' ? 'pasted by you' : twin.status !== 'draft' ? twin.status : 'edited by you'})`);
    return false;
  }
  const app = await makeDraft(job, verdict);
  if (app) for (const old of twins) {
    db.prepare(`UPDATE applications SET status = 'skipped', error = ?, updated_at = ? WHERE id = ? AND status = 'draft'`).run(repostedAs(id), now(), old.id);
    setJobStatus(old.job_id, 'filtered_out', repostedAs(id));
    logEvent('info', 'repost_replaced', old.job_id, `#${old.job_id} “${old.title}”: ${repostedAs(id)}`);
  }
  return Boolean(app);
}

let running = false;
let backfilling = false;
/** A check is reading nvoids right now; backfill: it is a Catch Up. */
export const pollActivity = () => ({ running, backfilling });

/** Settings → Catch Up: a backfill in the background (it can take several minutes). Refused while a check is running. */
export function startBackfill() {
  if (running) throw new Error('nvoids is being checked right now. Try again in a minute.');
  if (windowCutoffMs() === null) throw new Error('Turn on Recent listings only first: it sets how far back to pull.');
  backfilling = true;
  pollOnce({ force: true, backfill: true }).finally(() => { backfilling = false; });
  return { started: true };
}

// Circuit breaker: after BREAKER_FAILURES failed checks in a row, stop asking nvoids for BREAKER_MINUTES
// (so a site outage or a block doesn't get hammered), then try again on its own.
const BREAKER_FAILURES = 3;
const BREAKER_MINUTES = 10;
export function breakerState() {
  return { failures: Number(getState('poll_failures', '0')), until: Number(getState('breaker_until', '0')) };
}

// backfill: read every posting inside the Recent listings window that Runner hasn't seen, not just the ones newer than
// the last check (Settings → Catch Up): fills gaps left while the Mac was off or before the window existed.
export async function pollOnce({ force = false, backfill = false } = {}) {
  if (running) return { skipped: true };
  if (watcherPaused()) return { paused: true };
  const br = breakerState();
  if (!force && br.until > Date.now()) return { breaker: true };
  running = true;
  const started = Date.now();
  try {
    const lastSeen = Number(getState('last_seen_id', 0));
    const cutoffMs = windowCutoffMs();
    if (backfill && cutoffMs === null) throw new Error('Turn on Recent listings only first: it sets how far back to pull.');
    const rows = await fetchNewListings(backfill ? 0 : lastSeen, { cutoffMs, hours: windowHours() });
    const fresh = rows.filter(insertListing).sort((a, b) => a.id - b.id);

    // Recent listings only: a posting older than the window (the last listing page read can reach past its edge) is
    // marked filtered out without loading its page. A posted time that couldn't be read is kept.
    let stale = 0;
    const recent = fresh.filter(r => {
      if (!isOld(r.posted_utc, cutoffMs)) return true;
      setJobStatus(r.id, 'filtered_out', staleReason());
      stale++;
      return false;
    });

    // Retry recent detail failures (network blips) along with the new rows.
    const retry = db.prepare(`SELECT id FROM jobs WHERE status IN ('error', 'no_resume') AND scraped_at >= datetime('now', 'localtime', '-2 hours') ORDER BY id`).all().map(r => r.id);
    const queue = [...new Set([...retry, ...recent.map(r => r.id)])];

    // Newest first, DETAIL_CONCURRENCY pages at a time: nvoids takes 3-4s per page, so one-by-one
    // made a check take 3-5 minutes and posts went stale before you saw them.
    queue.sort((x, y) => y - x);
    let drafted = 0, next = 0;
    const worker = async () => {
      while (next < queue.length) {
        const id = queue[next++];
        try {
          if (await processJob(id)) drafted++;
        } catch (e) {
          setJobStatus(id, 'error', e.message);
          logEvent('error', 'job_failed', id, e.message);
        }
        await sleep(DETAIL_DELAY_MS);
      }
    };
    await Promise.all(Array.from({ length: DETAIL_CONCURRENCY }, (_, i) => sleep(i * 200).then(worker)));

    const maxId = Math.max(lastSeen, ...rows.map(r => r.id));
    setState('last_seen_id', maxId);
    setState('last_poll_at', now());
    setState('last_poll_ok', '1');
    if (br.failures) logEvent('info', 'breaker_reset', null, `nvoids reachable again after ${br.failures} failed check(s)`);
    setState('poll_failures', '0'); setState('breaker_until', '0');
    // A routine "nothing new" check isn't worth a log line — Settings already shows the last check time,
    // and logging every poll (every pollSeconds) buries real errors under thousands of identical entries.
    if (fresh.length || drafted || retry.length) {
      logEvent('info', 'poll', null, `${backfill ? `Pulled the last ${windowHours()}h from nvoids` : 'Checked nvoids'}: ${fresh.length} new posting(s)${stale ? `, ${stale} older than ${windowHours()}h skipped` : ''}, ${drafted} new draft(s) awaiting approval (${((Date.now() - started) / 1000).toFixed(1)}s)`,
        { new: fresh.length, stale, retried: retry.length, drafted, last_seen_id: maxId, backfill });
    }
    return { new: fresh.length, drafted };
  } catch (e) {
    setState('last_poll_at', now());
    setState('last_poll_ok', '0');
    const failures = breakerState().failures + 1;
    setState('poll_failures', String(failures));
    logEvent('error', 'poll_failed', null, `Could not check nvoids (${failures} in a row): ${e.message}`);
    if (failures >= BREAKER_FAILURES) {
      setState('breaker_until', String(Date.now() + BREAKER_MINUTES * MINUTE));
      logEvent('warn', 'breaker_open', null, `${failures} failed checks in a row — pausing nvoids checks for ${BREAKER_MINUTES} min, then trying again automatically`);
    }
    return { error: e.message };
  } finally {
    running = false;
  }
}

/** Checks every pollSeconds, with a little jitter, until stopped. */
export function startNvoidsWatcher() {
  let timer;
  const loop = async () => {
    // New postings are matched against your resumes as they are drafted. Drafts already waiting are never
    // re-matched on their own: that only happens when you click Rescan resumes.
    await pollOnce();
    timer = setTimeout(loop, config.pollSeconds * 1000 + Math.floor(Math.random() * 3_000));
  };
  loop();
  return () => clearTimeout(timer);
}
