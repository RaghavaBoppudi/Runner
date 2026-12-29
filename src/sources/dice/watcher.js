// Dice (dice.com) as a second source, next to nvoids: checks it every 20 minutes and files what it finds.
//
// Read logged out, never with your Dice account. A job whose description has a recruiter email takes the same path as an
// nvoids posting (resume match, email draft in the Queue, every vendor rule). One without goes to Boards as
// "Apply on Dice" (apply.js): you open it, attach the resume Runner picked, and mark it applied.
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../../core/config.js';
import { db, getJob, getState, logEvent, setJobStatus, setState } from '../../core/db.js';
import { isOld, staleReason, windowHours, windowOn } from '../../core/listing-window.js';
import { HOUR, MINUTE, now } from '../../core/time.js';
import { makeDraft } from '../../drafts/make-draft.js';
import { openTwins, repostOf } from '../../drafts/open-reposts.js';
import { classify, titleReject } from '../../matching/filters.js';
import { extractPhone } from '../../text/phone.js';
import { jdHash } from '../../text/posting.js';
import { fetchPage } from '../fetch-page.js';
import { watcherPaused } from '../paused.js';
import { siteHealth } from '../site-health.js';
import { fileForApply } from './apply.js';
import { parseDiceJob, parseDiceSearch } from './parse.js';
import { DICE_SEARCHES, diceSearchUrl } from './search.js';

const PAGE_SIZE = 30;          // Dice shows 30 results a page
const MAX_PAGES = 3;           // per search: 90 jobs posted today is far more than any of these searches has
const MAX_PAGES_3_DAYS = 5;    // the same, searching the last 3 days
const postedFilter = () => (windowOn() && windowHours() > 24 ? 'THREE' : 'ONE');
const REQUEST_GAP_MS = 1_500;  // between any two Dice requests
const FIRST_ID = 100_000_000;  // Dice jobs get Runner numbers from here (nvoids is in the millions, pasted JDs from 1001)

// ── Network ──────────────────────────────────────────────────────────────────

const fetchDice = (url) => fetchPage(url, {
  timeoutMs: 25_000, attempts: 2, wait: () => 10_000,
  describe: (status) => `Dice answered HTTP ${status}${status === 403 ? ' (it may be blocking automated reads from this Mac for now)' : ''}`,
});

export const diceHealth = siteHealth('dice_problem', ['dice_problem', 'dice_ok'], 'Dice reads normally again');

// ── One Dice check ─────────────────────────────────────────────────────────────

const knownGuid = db.prepare(`SELECT id FROM jobs WHERE source = 'dice' AND uid = ?`);
function insertDice(card) {
  if (knownGuid.get(card.guid)) return null;
  const id = Math.max(FIRST_ID, Number(getState('dice_next_id', FIRST_ID)), (db.prepare(`SELECT max(id) m FROM jobs WHERE source = 'dice'`).get().m ?? 0) + 1);
  setState('dice_next_id', id + 1);
  const t = now();
  db.prepare(`INSERT INTO jobs (id, uid, url, title, location_listed, company, posted_raw, status, source, apply_kind, scraped_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, 'Dice · today', 'new', 'dice', ?, ?, ?)`)
    .run(id, card.guid, card.url, card.title || 'Untitled Dice job', card.location_listed, card.company, card.easy_apply ? 'easy' : '', t, t);
  return id;
}

// Read one job page and decide. Returns 'drafted' | 'apply' | another status.
async function processDiceJob(id) {
  const job = getJob(id);
  const byTitle = titleReject(job.title ?? '');
  if (byTitle) { setJobStatus(id, 'filtered_out', byTitle); return 'filtered_out'; }
  const d = parseDiceJob(await fetchDice(job.url));
  if (!d) { setJobStatus(id, 'error', 'Dice job page had no job data Runner can read'); return 'unreadable'; }
  db.prepare(`UPDATE jobs SET title = ?, company = ?, jd_text = ?, jd_hash = ?, location_jd = ?, location_listed = coalesce(nullif(location_listed, ''), ?),
                              posted_utc = ?, recruiter_email = ?, recruiter_name = ?, recruiter_phone = ?, updated_at = ? WHERE id = ?`)
    .run(d.title || job.title, d.company || job.company, d.jd_text, jdHash(d.jd_text), d.location_jd, d.location_place, d.posted_utc,
         d.recruiter_email, d.recruiter_name, extractPhone(d.jd_text, d.recruiter_email), now(), id);
  const fresh = getJob(id);
  // A 3-day search returns postings past a 48h window: only the job page has the exact time.
  if (isOld(fresh.posted_utc)) { setJobStatus(id, 'filtered_out', staleReason()); return 'filtered_out'; }

  const verdict = classify(fresh);
  if (!verdict.keep) { setJobStatus(id, 'filtered_out', verdict.reason); return 'filtered_out'; }

  if (fresh.recruiter_email) {
    // The same job may already be in your Queue from nvoids: one draft, not two.
    const twin = openTwins(fresh)[0];
    if (twin) { setJobStatus(id, 'filtered_out', repostOf(twin.job_id)); return 'filtered_out'; }
    return (await makeDraft(fresh, verdict)) ? 'drafted' : getJob(id).status;
  }

  const { status } = await fileForApply(fresh, verdict);
  return status === 'dice_apply' ? 'apply' : status;
}

/** Every search, page by page: the jobs found, once each, and how many searches came back in a shape Runner can't read. */
async function searchAll(posted) {
  const cards = new Map();
  let unreadable = 0;
  const maxPages = posted === 'THREE' ? MAX_PAGES_3_DAYS : MAX_PAGES;
  for (const [, q] of DICE_SEARCHES) {
    for (let page = 1; page <= maxPages; page++) {
      const parsed = parseDiceSearch(await fetchDice(diceSearchUrl(q, page, posted)));
      await sleep(REQUEST_GAP_MS);
      if (!parsed.readable) { unreadable++; break; }
      for (const c of parsed.jobs) if (!cards.has(c.guid)) cards.set(c.guid, c);
      if (parsed.jobs.length < PAGE_SIZE || page * PAGE_SIZE >= parsed.total) break;
    }
  }
  return { cards: [...cards.values()], unreadable };
}

/** Opens each new job and files it; how many went each way. One that fails is marked and the rest go on. */
async function processAll(ids) {
  const tally = { drafted: 0, apply: 0, unreadable: 0 };
  for (const id of ids) {
    try { const r = await processDiceJob(id); if (r in tally) tally[r]++; }
    catch (e) { setJobStatus(id, 'error', e.message); logEvent('error', 'dice_job_failed', id, e.message); }
    await sleep(REQUEST_GAP_MS);
  }
  return tally;
}

let running = false;
export async function pollDice({ force = false } = {}) {
  if (running) return { skipped: true };
  if (!config.diceWatch) return { off: true };
  if (watcherPaused()) return { paused: true };
  const until = Number(getState('dice_breaker_until', '0'));
  if (!force && until > Date.now()) return { breaker: true };
  running = true;
  const started = Date.now();
  try {
    const posted = postedFilter();
    const { cards, unreadable } = await searchAll(posted);
    if (unreadable === DICE_SEARCHES.length) diceHealth.report('Dice changed its search page: Runner can’t find any jobs on it. Runner’s reader needs a fix: src/sources/dice/parse.js.');

    const ids = cards.map(insertDice).filter(Boolean);
    const tally = await processAll(ids);
    if (ids.length >= 3 && tally.unreadable === ids.length) diceHealth.report('Dice changed its job pages: Runner can’t read the job details. Runner’s reader needs a fix: src/sources/dice/parse.js.');
    else if (unreadable < DICE_SEARCHES.length && tally.unreadable < ids.length) diceHealth.report('');
    if (!ids.length && unreadable < DICE_SEARCHES.length) diceHealth.report('');

    setState('dice_last_poll_at', now()); setState('dice_last_poll_ok', '1'); setState('dice_failures', '0'); setState('dice_breaker_until', '0');
    // Same reasoning as nvoids: a check that found nothing new isn't worth a log line.
    if (ids.length) {
      logEvent('info', 'dice_poll', null, `Checked Dice: ${cards.length} job(s) posted ${posted === 'THREE' ? 'in the last 3 days' : 'today'}, ${ids.length} new · ${tally.drafted} email draft(s), ${tally.apply} to apply on Dice (${((Date.now() - started) / 1000).toFixed(0)}s)`,
        { seen: cards.length, new: ids.length, ...tally });
    }
    return { seen: cards.length, new: ids.length, ...tally };
  } catch (e) {
    const failures = Number(getState('dice_failures', '0')) + 1;
    setState('dice_last_poll_at', now()); setState('dice_last_poll_ok', '0'); setState('dice_failures', String(failures));
    logEvent('error', 'dice_poll_failed', null, `Could not check Dice (${failures} in a row): ${e.message}`);
    // Back off hard: an hour after 2 failures in a row, so a block is never hammered.
    if (failures >= 2) setState('dice_breaker_until', String(Date.now() + HOUR));
    return { error: e.message };
  } finally {
    running = false;
  }
}

// Every 20 minutes, give or take two (a check does nothing while Dice is off in Settings). First check a minute after Runner starts.
export function startDiceWatcher() {
  let timer;
  const loop = async () => {
    try {
      // Postings already listed keep their resume match until you click Rescan resumes.
      await pollDice();
    } catch (e) { logEvent('error', 'dice_poll_failed', null, e.message); }
    timer = setTimeout(loop, config.dicePollMinutes * MINUTE + Math.floor((Math.random() * 4 - 2) * MINUTE));
  };
  timer = setTimeout(loop, MINUTE);
  return () => clearTimeout(timer);
}
