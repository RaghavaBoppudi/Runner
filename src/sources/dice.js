// Dice (dice.com) as a second source, next to nvoids.
//
// Search:  https://www.dice.com/jobs?q=<term>&countryCode=US&filters.postedDate=ONE&filters.employmentType=THIRD_PARTY&page=N
//          Server-rendered: each result is <div data-testid="job-card" data-job-guid="<uuid>">, 30 to a page, inside the
//          FIRST list labelled "Job search results" (a second list with that label is "Similar Jobs": never read it).
//          "57 results" sits in a <p> above the list; a search with nothing in it says "0 results found" and has no list.
// Job:     https://www.dice.com/job-detail/<uuid>
//          A schema.org JobPosting in <script type="application/ld+json">: title, description (HTML), datePosted,
//          hiringOrganization, jobLocation, employmentType. Some recruiters put their email in the description.
//
// Read logged out, never with your Dice account. A job whose description has a recruiter email takes the same path as an
// nvoids posting (resume match, email draft in the Queue, every vendor rule). One without goes to Boards as
// "Apply on Dice": you open it, attach the resume Runner picked, and mark it applied.
import * as cheerio from 'cheerio';
import { setTimeout as sleep } from 'node:timers/promises';
import { resolve, sep } from 'node:path';
import { config } from '../core/config.js';
import { openInFirefox, revealInFinder } from '../core/mac.js';
import { EMAILS, NOT_RECRUITER } from '../core/text.js';
import { db, now, logEvent, getState, setState, setJobStatus, getJob } from '../core/db.js';
import { classify, titleReject } from '../matching/filters.js';
import { windowOn, windowHours, isOld, staleReason, recentSql } from '../core/listing-window.js';
import { liveRanking, rankResumes } from '../matching/resumes.js';
import { signatureName, extractPhone, extractLocation } from './nvoids.js';
import { makeDraft, jdHash } from './pipeline.js';
import { openTwins, repostOf } from '../drafts/rules.js';

// Dice's OR search is unreliable, so each role is its own search. "AI/ML Engineer", "ML Engineer" and
// "Machine Learning Engineer" return the same results on Dice, so they share one. Boards links use this list too.
export const DICE_SEARCHES = [
  ['Machine Learning Engineer', 'Machine Learning Engineer'],
  ['AI Engineer', 'AI Engineer'],
  ['Agentic AI', 'Agentic AI'],
  ['Generative AI', 'Generative AI'],
  ['GenAI Engineer', 'GenAI Engineer'],
  ['LLM Engineer', 'LLM Engineer'],
  ['RAG / LangChain', 'RAG LangChain'],
  ['MLOps', 'MLOps'],
  ['NLP Engineer', 'NLP Engineer'],
];
// postedDate: ONE = last 24h, THREE = last 3 days (used while Recent listings only is on with a window over 24h).
export const diceSearchUrl = (q, page = 1, postedDate = 'ONE') => `https://www.dice.com/jobs?${new URLSearchParams({
  q, countryCode: 'US', 'filters.postedDate': postedDate, 'filters.employmentType': 'THIRD_PARTY', ...(page > 1 ? { page: String(page) } : {}) })}`;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const diceJobUrl = (guid) => `https://www.dice.com/job-detail/${guid}`;
export const isDiceJobUrl = (url) => /^https:\/\/www\.dice\.com\/job-detail\/[0-9a-f-]{36}$/i.test(String(url ?? ''));

const PAGE_SIZE = 30;          // Dice shows 30 results a page
const MAX_PAGES = 3;           // per search: 90 jobs posted today is far more than any of these searches has
const MAX_PAGES_3_DAYS = 5;    // the same, searching the last 3 days
const postedFilter = () => (windowOn() && windowHours() > 24 ? 'THREE' : 'ONE');
const REQUEST_GAP_MS = 1_500;  // between any two Dice requests
const FIRST_ID = 100_000_000;  // Dice jobs get Runner numbers from here (nvoids is in the millions, pasted JDs from 1001)

const clean = (s) => String(s ?? '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();

// ── Parsing (pure, for tests) ──────────────────────────────────────────────────

// One search page → { jobs: [{ guid, url, title, company, location_listed, easy_apply }], total, readable }.
// readable is false when the page loaded but has neither results nor Dice's "0 results found": the layout changed.
export function parseDiceSearch(html) {
  const $ = cheerio.load(html);
  const text = clean($('body').text());
  const noResults = /\b0 results found\b/i.test(text);
  const totalText = $('p').toArray().map(p => clean($(p).text())).find(t => /^[\d,]+ results?\b/i.test(t)) ?? '';
  const total = totalText ? Number(totalText.match(/^[\d,]+/)[0].replace(/,/g, '')) : 0;
  const list = $('[aria-label="Job search results"]').first();
  const jobs = [];
  const seen = new Set();
  list.find('[data-testid="job-card"]').each((_, el) => {
    const card = $(el);
    const guid = String(card.attr('data-job-guid') ?? '').toLowerCase();
    if (!GUID.test(guid) || seen.has(guid)) return;
    seen.add(guid);
    const title = clean(card.find('[data-testid="job-search-job-detail-link"]').first().text())
      || clean(card.find('a[href^="/job-detail/"]').first().attr('aria-label')).replace(/^View Details for\s+/i, '').replace(/\s*\([0-9a-f]{32}\)$/i, '');
    const company = clean(card.find('[data-testid="job-card-company-name"]').first().text());
    // "Mountain View, California • Today" / "Hybrid in New York, New York • Today" / "Remote • Today"
    const placeLine = card.find('p').toArray().map(p => clean($(p).text())).find(t => t.includes('•')) ?? '';
    const location = clean(placeLine.split('•')[0]).replace(/^(?:hybrid|on-?site)\s+in\s+/i, '');
    const easy = card.find('p').toArray().some(p => /^easy apply$/i.test(clean($(p).text())));
    jobs.push({ guid, url: diceJobUrl(guid), title, company, location_listed: location, easy_apply: easy });
  });
  return { jobs, total: total || jobs.length, readable: list.length > 0 || noResults };
}

// Description HTML → plain text with line breaks where the paragraphs and bullets were.
export function htmlToText(html) {
  const $ = cheerio.load(`<div id="d">${html ?? ''}</div>`);
  $('br').replaceWith('\n');
  $('li').each((_, li) => { $(li).prepend('- '); $(li).append('\n'); });
  $('p, div, h1, h2, h3, h4, h5, h6, tr, ul, ol').each((_, el) => { $(el).append('\n'); });
  return $('#d').text().replace(/ /g, ' ').replace(/[ \t]+/g, ' ').split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// A job page → { title, company, jd_text, location_jd, posted_utc, recruiter_email, recruiter_name, employment } or null
// when the page has no JobPosting.
export function parseDiceJob(html) {
  const $ = cheerio.load(html);
  let post = null;
  $('script[type="application/ld+json"]').each((_, s) => {
    if (post) return;
    try {
      const data = JSON.parse($(s).text());
      post = [data, ...(Array.isArray(data?.['@graph']) ? data['@graph'] : [])].flat().find(d => d?.['@type'] === 'JobPosting') ?? null;
    } catch { /* not JSON */ }
  });
  if (!post) return null;
  const jd = htmlToText(post.description);
  const addr = [post.jobLocation].flat().filter(Boolean)[0]?.address ?? {};
  const place = [addr.addressLocality, addr.addressRegion].filter(Boolean).join(', ');
  const remote = /telecommute/i.test(String(post.jobLocationType ?? ''));
  const email = (jd.match(EMAILS) ?? []).map(e => e.replace(/\.$/, '').toLowerCase()).find(e => !NOT_RECRUITER.test(e)) ?? '';
  const posted = Date.parse(post.datePosted ?? '');
  return {
    title: clean(post.title),
    company: clean(post.hiringOrganization?.name),
    jd_text: jd,
    location_jd: extractLocation(jd) || (remote ? 'Remote' : place),
    location_place: remote ? 'Remote' : place,
    posted_utc: Number.isFinite(posted) ? new Date(posted).toISOString() : null,
    recruiter_email: email,
    recruiter_name: email ? signatureName(jd) : '',
    employment: clean(post.employmentType),
  };
}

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

// A Dice job with no recruiter email: rank your resumes and put it in Apply on Dice, or in Low resume fit when even the
// best one matches too little. Returns the status it set and the resume it picked.
async function fileForApply(job, verdict) {
  const { ranked, method, jdSkills } = await rankResumes(job.jd_text || job.title, job.title);
  if (!ranked.length) { setJobStatus(job.id, 'no_resume', 'no resumes found in RESUMES_DIR'); return { status: 'no_resume' }; }
  const best = ranked[0];
  const fit = best.keyword ?? best.score;
  db.prepare(`UPDATE jobs SET match_score = ?, match_method = ?, ranking_json = ?, updated_at = ? WHERE id = ?`).run(best.score, method, JSON.stringify(ranked), now(), job.id);
  if (jdSkills.length >= config.minJdSkills && fit < config.minMatchScore) {
    setJobStatus(job.id, 'low_match', `best resume (${best.folder}) matches ${fit}% (minimum ${config.minMatchScore}%)`);
    return { status: 'low_match', folder: best.folder };
  }
  setJobStatus(job.id, 'dice_apply', `best resume: ${best.folder} (${best.score}%)${verdict.flags.length ? ` · ${verdict.flags.join(' · ')}` : ''}`);
  return { status: 'dice_apply', folder: best.folder };
}

// Rescan resumes: re-score every Apply on Dice / Low resume fit posting against the resume folder as it is now. A check
// never revisits a job it already knows, so without this a posting keeps the match it got when it was first read.
// no_resume is included: it only means the folder was empty when the job was read. Filters are re-applied too.
// Recent listings only: older postings are hidden on Boards, so they aren't re-scored either.
export async function resyncDiceMatches() {
  const recent = recentSql();
  const rows = db.prepare(`SELECT * FROM jobs WHERE source = 'dice' AND status IN ('dice_apply', 'low_match', 'no_resume') AND ${recent.sql}`).all(...recent.params);
  let changed = 0;
  for (const job of rows) {
    const verdict = classify(job);
    if (!verdict.keep) { setJobStatus(job.id, 'filtered_out', verdict.reason); changed++; continue; }
    const before = JSON.parse(job.ranking_json ?? '[]')[0]?.folder;
    const { status, folder } = await fileForApply(job, verdict);
    if (status !== job.status || folder !== before) changed++;
  }
  if (rows.length) logEvent('info', 'dice_resync', null, `Rescan resumes: re-scored ${rows.length} Dice posting(s) in Apply on Dice / Low resume fit, ${changed} changed`);
  return { rescored: rows.length, changed };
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

// Every DICE_POLL_MINUTES, give or take two minutes. First check a minute after Runner starts.
export function startDiceWatcher() {
  if (!config.diceWatch) return () => {};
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

// ── What you do with an "Apply on Dice" job ─────────────────────────────────────

function diceJob(id) {
  const job = getJob(id);
  if (!job || job.source !== 'dice' || !isDiceJobUrl(job.url)) throw new Error('Not a Dice job');
  return job;
}

export function markDice(id, what) {
  const job = diceJob(id);
  const to = { applied: ['applied_site', 'You applied on Dice'], skip: ['skipped', 'Skipped by you'], undo: ['dice_apply', job.status_reason] }[what];
  if (!to) throw new Error('Unknown action');
  if (!['dice_apply', 'applied_site', 'skipped'].includes(job.status)) throw new Error('This job is no longer in the Apply on Dice list');
  if (what === 'undo') {
    const best = liveRanking(JSON.parse(job.ranking_json ?? '[]'))[0];
    to[1] = best ? `best resume: ${best.folder} (${best.score}%)` : 'to apply on Dice';
  }
  setJobStatus(job.id, to[0], to[1]);
  logEvent('info', `dice_${what}`, job.id, `${job.title} (${job.company || 'Dice'}): ${what === 'applied' ? 'marked applied' : what === 'skip' ? 'skipped' : 'back in Apply on Dice'}`);
}

export const openDiceJob = (id) => openInFirefox(diceJob(id).url);

// Shows the picked resume in Finder, so it's one drag into Dice's upload box.
export function revealDiceResume(id) {
  const best = liveRanking(JSON.parse(diceJob(id).ranking_json ?? '[]'))[0];
  if (!best?.path) throw new Error('No resume picked for this job: its resume was deleted from your folder. Run Rescan resumes.');
  const file = resolve(best.path), dir = resolve(config.resumesDir);
  if (!file.startsWith(dir + sep)) throw new Error('That resume is not in your resume folder');
  return revealInFinder(file);
}

export function diceApplyList() {
  const recent = recentSql();   // Recent listings only: older postings are hidden, not changed
  const rows = db.prepare(`SELECT * FROM jobs WHERE source = 'dice' AND status = 'dice_apply' AND ${recent.sql}
                           ORDER BY coalesce(posted_utc, scraped_at) DESC, id DESC`).all(...recent.params);
  const applied = db.prepare(`SELECT * FROM jobs WHERE source = 'dice' AND status = 'applied_site' AND updated_at >= date('now','localtime') ORDER BY updated_at DESC`).all();
  // Jobs you skipped, most recent skip first, so a Restore always lands back in it.
  const skipped = db.prepare(`SELECT * FROM jobs WHERE source = 'dice' AND status = 'skipped' AND status_reason = 'Skipped by you' AND ${recent.sql}
                              ORDER BY updated_at DESC, id DESC`).all(...recent.params);
  return { rows, applied, skipped };
}
