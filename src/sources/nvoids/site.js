// Fetches nvoids.com pages (parse.js reads them) and notices when the site changes.
//
// Listing:  https://nvoids.com/index.jsp?p=N  (N=0 newest, ~100 rows/page)
// Job page: https://nvoids.com/j_details.jsp?id=..&uid=..
//
// Job ids are increasing integers, so "new" = id greater than the highest id we've seen. A job page whose name no
// longer exists is retried under the other layout's name. Which listing layout is live is remembered, and a switch is
// logged once (Logs tab).
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../../core/config.js';
import { getState, logEvent, setState } from '../../core/db.js';
import { DETAIL_LINK, parseJobDetail, parseListing } from './parse.js';

function noteLayout(kind) {
  if (getState('nvoids_layout', '') === kind) return;
  const before = getState('nvoids_layout', '');
  setState('nvoids_layout', kind);
  if (before) logEvent('warn', 'layout_change', null, `nvoids switched from the ${before} layout to the ${kind} layout (${kind === 'old' ? 'job_details.jsp' : 'j_details.jsp'}); the scraper handles both`);
}

// j_details.jsp ↔ job_details.jsp, for when a stored link points at the page name the site no longer uses.
function otherDetailUrl(url) {
  return DETAIL_LINK.test(url) ? url.replace(/(j|job)_details\.jsp/i, (_, p) => (p.toLowerCase() === 'j' ? 'job_details.jsp' : 'j_details.jsp')) : null;
}

async function fetchText(url, attempt = 1) {
  const res = await fetch(url, {
    headers: { 'User-Agent': config.userAgent, 'Accept': 'text/html' },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 429 || res.status >= 500) {
    if (attempt >= 3) throw new Error(`HTTP ${res.status} for ${url}`);
    await sleep(5_000 * attempt);
    return fetchText(url, attempt + 1);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

// Source health: when nvoids answers but Runner can't read it (no job links on a full page, or detail pages with no
// recruiter email), the dashboard says so instead of going quiet. Cleared as soon as reading works again.
const SOURCE_PROBLEM = 'source_problem';
function sourceProblem(msg) {
  if (getState(SOURCE_PROBLEM, '') === msg) return;
  setState(SOURCE_PROBLEM, msg);
  if (msg) logEvent('error', 'source_problem', null, msg);
  else logEvent('info', 'source_ok', null, 'nvoids reads normally again');
}

async function fetchListingPage(page = 0) {
  const html = await fetchText(`${config.baseUrl}/index.jsp?p=${page}`);
  const { jobs, kinds } = parseListing(html);
  if (jobs.length) { noteLayout(kinds.old > kinds.new ? 'old' : 'new'); if (getState(SOURCE_PROBLEM, '').startsWith('nvoids changed its listing')) sourceProblem(''); }
  else if (html.length > 2000) {
    logEvent('warn', 'layout_unknown', null, `nvoids listing page ${page} loaded but no job links were found (neither j_details.jsp nor job_details.jsp). The site layout may have changed.`);
    if (page === 0) sourceProblem('nvoids changed its listing page: Runner can’t find any jobs on it. Check for a Runner update in Settings.');
  }
  return jobs;
}

// Detail pages: if the last 10 in a row had no recruiter email, the detail layout has probably changed.
let noEmailStreak = 0;
function noteDetail(parsed) {
  if (parsed.recruiter_email) {
    noEmailStreak = 0;
    if (getState(SOURCE_PROBLEM, '').startsWith('nvoids changed its job pages')) sourceProblem('');
  } else if (++noEmailStreak >= 10) sourceProblem('nvoids changed its job pages: the last 10 had no recruiter email Runner could read. Check for a Runner update in Settings.');
}

// Fetches a job page. If the link's page name is gone (the site switched layouts since it was listed),
// tries the other name once.
export async function fetchJobDetail(url) {
  let html;
  try { html = await fetchText(url); }
  catch (e) {
    const alt = otherDetailUrl(url);
    if (!alt || !/HTTP (404|410|500)/.test(e.message)) throw e;
    html = await fetchText(alt);
  }
  const parsed = parseJobDetail(html);
  noteDetail(parsed);
  return parsed;
}

// Returns listing rows with id > sinceId, newest first. Walks back extra pages only when everything on
// the current page is new (i.e. after downtime), stopping itself once it reaches already-seen ids (the
// normal case). maxCatchupPages is the hard ceiling on that walk-back, so a very long sleep can't turn
// one check into an unbounded crawl.
// cutoffMs (Recent listings only, see core/listing-window.js): walk back until the listing reaches postings older than
// this instead, first run included, so a fresh install starts with the whole window rather than one page. The
// ceiling then grows to fit the window (nvoids lists ~3,000 postings a day, ~100 a page: ~60 pages for 48h).
const windowPageCeiling = (hours) => Math.min(200, Math.max(config.maxCatchupPages, Math.ceil(hours * 2)));
export async function fetchNewListings(sinceId, { cutoffMs = null, hours = 0 } = {}) {
  const fresh = [];
  const ceiling = cutoffMs === null ? config.maxCatchupPages : windowPageCeiling(hours);
  for (let p = 0; p < ceiling; p++) {
    const rows = await fetchListingPage(p);
    if (!rows.length) break;
    const newer = rows.filter(r => r.id > sinceId);
    fresh.push(...newer);
    if (newer.length < rows.length) break;                        // reached known ground
    if (cutoffMs === null && sinceId === 0) break;                // first run, no window: one page only
    const oldest = rows[rows.length - 1];
    if (cutoffMs !== null && oldest?.posted_utc && Date.parse(oldest.posted_utc) < cutoffMs) break;   // past the window
    await sleep(2_000);
  }
  return fresh;
}
