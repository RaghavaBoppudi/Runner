// Dice (dice.com) as a second source, next to nvoids: checks it every 20 minutes and files what it finds.
//
// Read logged out, never with your Dice account. A job whose description has a recruiter email takes the same path as an
// nvoids posting (resume match, email draft in the Queue, every vendor rule). One without goes to Boards as
// "Apply on Dice" (apply.js): you open it, attach the resume Runner picked, and mark it applied.
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../../core/config.js';
import { db, getJob, getState, logEvent, now, setJobStatus, setState } from '../../core/db.js';
import { isOld, staleReason, windowHours, windowOn } from '../../core/listing-window.js';
import { openTwins, repostOf } from '../../drafts/rules.js';
import { classify, titleReject } from '../../matching/filters.js';
import { extractPhone } from '../../text/phone.js';
import { jdHash, makeDraft } from '../pipeline.js';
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

async function fetchDice(url, attempt = 1) {
  const res = await fetch(url, { headers: { 'User-Agent': config.userAgent, 'Accept': 'text/html' }, signal: AbortSignal.timeout(25_000) });
  if (res.status === 429 || res.status >= 500) {
    if (attempt >= 2) throw new Error(`Dice answered HTTP ${res.status}`);
    await sleep(10_000);
    return fetchDice(url, attempt + 1);
  }
  if (!res.ok) throw new Error(`Dice answered HTTP ${res.status}${res.status === 403 ? ' (it may be blocking automated reads from this Mac for now)' : ''}`);
  return res.text();
}

// Source health, shown in the status line and Settings, cleared once reading works again.
export const DICE_PROBLEM = 'dice_problem';
function diceProblem(msg) {
  if (getState(DICE_PROBLEM, '') === msg) return;
  setState(DICE_PROBLEM, msg);
  if (msg) logEvent('error', 'dice_problem', null, msg);
  else logEvent('info', 'dice_ok', null, 'Dice reads normally again');
}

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

let running = false;
export async function pollDice({ force = false } = {}) {
  if (running) return { skipped: true };
  if (!config.diceWatch) return { off: true };
  if (getState('watcher_paused', '0') === '1') return { paused: true };
  const until = Number(getState('dice_breaker_until', '0'));
  if (!force && until > Date.now()) return { breaker: true };
  running = true;
  const started = Date.now();
  try {
    const cards = new Map();
    let unreadable = 0;
    const posted = postedFilter(), maxPages = posted === 'THREE' ? MAX_PAGES_3_DAYS : MAX_PAGES;
    for (const [label, q] of DICE_SEARCHES) {
      for (let page = 1; page <= maxPages; page++) {
        const parsed = parseDiceSearch(await fetchDice(diceSearchUrl(q, page, posted)));
        await sleep(REQUEST_GAP_MS);
        if (!parsed.readable) { unreadable++; break; }
        for (const c of parsed.jobs) if (!cards.has(c.guid)) cards.set(c.guid, { ...c, search: label });
        if (parsed.jobs.length < PAGE_SIZE || page * PAGE_SIZE >= parsed.total) break;
      }
    }
    if (unreadable === DICE_SEARCHES.length) diceProblem('Dice changed its search page: Runner can’t find any jobs on it. Check for a Runner update in Settings.');

    const ids = [...cards.values()].map(insertDice).filter(Boolean);
    const tally = { drafted: 0, apply: 0, unreadable: 0 };
    for (const id of ids) {
      try { const r = await processDiceJob(id); if (r in tally) tally[r]++; }
      catch (e) { setJobStatus(id, 'error', e.message); logEvent('error', 'dice_job_failed', id, e.message); }
      await sleep(REQUEST_GAP_MS);
    }
    if (ids.length >= 3 && tally.unreadable === ids.length) diceProblem('Dice changed its job pages: Runner can’t read the job details. Check for a Runner update in Settings.');
    else if (unreadable < DICE_SEARCHES.length && tally.unreadable < ids.length) diceProblem('');
    if (!ids.length && unreadable < DICE_SEARCHES.length) diceProblem('');

    setState('dice_last_poll_at', now()); setState('dice_last_poll_ok', '1'); setState('dice_failures', '0'); setState('dice_breaker_until', '0');
    // Same reasoning as nvoids: a check that found nothing new isn't worth a log line.
    if (ids.length) {
      logEvent('info', 'dice_poll', null, `Checked Dice: ${cards.size} job(s) posted ${posted === 'THREE' ? 'in the last 3 days' : 'today'}, ${ids.length} new · ${tally.drafted} email draft(s) for the Queue, ${tally.apply} to apply on Dice (${((Date.now() - started) / 1000).toFixed(0)}s)`,
        { seen: cards.size, new: ids.length, ...tally });
    }
    return { seen: cards.size, new: ids.length, ...tally };
  } catch (e) {
    const failures = Number(getState('dice_failures', '0')) + 1;
    setState('dice_last_poll_at', now()); setState('dice_last_poll_ok', '0'); setState('dice_failures', String(failures));
    logEvent('error', 'dice_poll_failed', null, `Could not check Dice (${failures} in a row): ${e.message}`);
    // Back off hard: an hour after 2 failures in a row, so a block is never hammered.
    if (failures >= 2) setState('dice_breaker_until', String(Date.now() + 60 * 60_000));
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
    timer = setTimeout(loop, config.dicePollMinutes * 60_000 + Math.floor((Math.random() * 4 - 2) * 60_000));
  };
  timer = setTimeout(loop, 60_000);
  return () => clearTimeout(timer);
}
