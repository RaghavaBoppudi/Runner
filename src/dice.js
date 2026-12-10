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
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve, sep } from 'node:path';
import { config } from './config.js';
import { db, now, fmtLocal, logEvent, getState, setState, setJobStatus, getJob } from './db.js';
import { classify } from './filters.js';
import { rankResumes } from './resumes.js';
import { signatureName, extractPhone, extractLocation } from './scraper.js';
import { makeDraft, jdHash } from './pipeline.js';
import { openTwins, repostOf } from './rules.js';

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
export const diceSearchUrl = (q, page = 1) => `https://www.dice.com/jobs?${new URLSearchParams({
  q, countryCode: 'US', 'filters.postedDate': 'ONE', 'filters.employmentType': 'THIRD_PARTY', ...(page > 1 ? { page: String(page) } : {}) })}`;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const diceJobUrl = (guid) => `https://www.dice.com/job-detail/${guid}`;
export const isDiceJobUrl = (url) => /^https:\/\/www\.dice\.com\/job-detail\/[0-9a-f-]{36}$/i.test(String(url ?? ''));

const PAGE_SIZE = 30;          // Dice shows 30 results a page
const MAX_PAGES = 3;           // per search: 90 jobs posted today is far more than any of these searches has
const REQUEST_GAP_MS = 1_500;  // between any two Dice requests
const FIRST_ID = 100_000_000;  // Dice jobs get Runner numbers from here (nvoids is in the millions, pasted JDs from 1001)

// Jobs you can apply to on Dice: 'easy' when the card said Easy Apply, '' when Dice sends you to the company's site.
const hasColumn = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some(r => r.name === col);
if (!hasColumn('jobs', 'apply_kind')) db.exec(`ALTER TABLE jobs ADD COLUMN apply_kind TEXT`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_jobs_dice ON jobs(source, uid) WHERE source = 'dice'`);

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

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;
const NOT_RECRUITER = /@(?:(?:[a-z0-9-]+\.)*dice\.com|example\.(?:com|org)|sentry\.io)$/i;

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
  const email = (jd.match(EMAIL_RE) ?? []).map(e => e.replace(/\.$/, '').toLowerCase()).find(e => !NOT_RECRUITER.test(e)) ?? '';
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

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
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
  const d = parseDiceJob(await fetchDice(job.url));
  if (!d) { setJobStatus(id, 'error', 'Dice job page had no job data Runner can read'); return 'unreadable'; }
  db.prepare(`UPDATE jobs SET title = ?, company = ?, jd_text = ?, jd_hash = ?, location_jd = ?, location_listed = coalesce(nullif(location_listed, ''), ?),
                              posted_utc = ?, recruiter_email = ?, recruiter_name = ?, recruiter_phone = ?, updated_at = ? WHERE id = ?`)
    .run(d.title || job.title, d.company || job.company, d.jd_text, jdHash(d.jd_text), d.location_jd, d.location_place, d.posted_utc,
         d.recruiter_email, d.recruiter_name, extractPhone(d.jd_text, d.recruiter_email), now(), id);
  const fresh = getJob(id);

  const verdict = classify(fresh);
  if (!verdict.keep) { setJobStatus(id, 'filtered_out', verdict.reason); return 'filtered_out'; }

  if (fresh.recruiter_email) {
    // The same job may already be in your Queue from nvoids: one draft, not two.
    const twin = openTwins(fresh)[0];
    if (twin) { setJobStatus(id, 'filtered_out', repostOf(twin.job_id)); return 'filtered_out'; }
    return (await makeDraft(fresh, verdict)) ? 'drafted' : getJob(id).status;
  }

  const { ranked, method, jdSkills } = await rankResumes(fresh.jd_text || fresh.title, fresh.title);
  if (!ranked.length) { setJobStatus(id, 'no_resume', 'no resumes found in RESUMES_DIR'); return 'no_resume'; }
  const best = ranked[0];
  const fit = best.keyword ?? best.score;
  db.prepare(`UPDATE jobs SET match_score = ?, match_method = ?, ranking_json = ?, updated_at = ? WHERE id = ?`).run(best.score, method, JSON.stringify(ranked), now(), id);
  if (jdSkills.length >= config.minJdSkills && fit < config.minMatchScore) {
    setJobStatus(id, 'low_match', `best resume (${best.folder}) matches ${fit}% (minimum ${config.minMatchScore}%)`);
    return 'low_match';
  }
  setJobStatus(id, 'dice_apply', `best resume: ${best.folder} (${best.score}%)${verdict.flags.length ? ` · ${verdict.flags.join(' · ')}` : ''}`);
  return 'apply';
}

// How far back a Dice posting still counts as current, same window nvoids uses (MAX_LISTING_AGE_HOURS, 24h
// by default): past it, a posting drops out of Apply on Dice / Low resume fit / the skipped list even though
// it's still sitting in the database. posted_utc is stored in UTC and scraped_at in local wall-clock time, so
// each gets its own cutoff rather than comparing both to one string.
function diceCutoffs() {
  const cutoffMs = Date.now() - config.maxListingAgeHours * 3_600_000;
  return [new Date(cutoffMs).toISOString(), fmtLocal(new Date(cutoffMs))]; // [utc, local], in AFTER_CUTOFF's order
}
const AFTER_CUTOFF = `((posted_utc IS NOT NULL AND posted_utc >= ?) OR (posted_utc IS NULL AND scraped_at >= ?))`;

// Re-score every "Apply on Dice" / "Low resume fit" posting against the resumes in the folder right now — the
// same decision processDiceJob makes when it first reads a posting. Refresh Listings never revisits a GUID it
// already knows (see insertDice above), so a posting already sitting in one of these two lists keeps whatever
// resume it was matched to when Runner first scraped it, however long ago that was. Sync Resumes calls this
// too, alongside re-matching the Queue, so changing your resumes actually reaches these postings as well —
// otherwise the only Dice jobs a resume change ever touched were ones that happened to have a recruiter email
// and so became Queue drafts.
export async function resyncDiceMatches() {
  const cutoffs = diceCutoffs();
  // no_resume too: that status only means the folder was empty (or unreadable) at scrape time, which the
  // n > 0 check in the /api/sync-resumes route means is no longer true.
  const rows = db.prepare(`SELECT * FROM jobs WHERE source = 'dice' AND status IN ('dice_apply', 'low_match', 'no_resume')
                           AND ${AFTER_CUTOFF}`).all(...cutoffs);
  let changed = 0;
  for (const job of rows) {
    // Filters may have changed since this was scraped too (same check rematchLowMatch does for a single posting).
    const verdict = classify(job);
    if (!verdict.keep) { setJobStatus(job.id, 'filtered_out', verdict.reason); changed++; continue; }
    const { ranked, method, jdSkills } = await rankResumes(job.jd_text || job.title, job.title);
    if (!ranked.length) { if (job.status !== 'no_resume') { setJobStatus(job.id, 'no_resume', 'no resumes found in RESUMES_DIR'); changed++; } continue; }
    const best = ranked[0];
    const fit = best.keyword ?? best.score;
    const prevBest = JSON.parse(job.ranking_json ?? '[]')[0];
    db.prepare(`UPDATE jobs SET match_score = ?, match_method = ?, ranking_json = ?, updated_at = ? WHERE id = ?`)
      .run(best.score, method, JSON.stringify(ranked), now(), job.id);
    const low = jdSkills.length >= config.minJdSkills && fit < config.minMatchScore;
    if (low !== (job.status === 'low_match') || best.folder !== prevBest?.folder) changed++;
    setJobStatus(job.id, low ? 'low_match' : 'dice_apply', low
      ? `best resume (${best.folder}) matches ${fit}% (minimum ${config.minMatchScore}%)`
      : `best resume: ${best.folder} (${best.score}%)${verdict.flags.length ? ` · ${verdict.flags.join(' · ')}` : ''}`);
  }
  if (rows.length) logEvent('info', 'dice_resync', null, `Sync Resumes: re-scored ${rows.length} Dice posting(s) in Apply on Dice / Low resume fit, ${changed} changed`);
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
    for (const [label, q] of DICE_SEARCHES) {
      for (let page = 1; page <= MAX_PAGES; page++) {
        const parsed = parseDiceSearch(await fetchDice(diceSearchUrl(q, page)));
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
      logEvent('info', 'dice_poll', null, `Checked Dice: ${cards.size} job(s) posted today, ${ids.length} new · ${tally.drafted} email draft(s) for the Queue, ${tally.apply} to apply on Dice (${((Date.now() - started) / 1000).toFixed(0)}s)`,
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
    try { await pollDice(); } catch (e) { logEvent('error', 'dice_poll_failed', null, e.message); }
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
    const best = JSON.parse(job.ranking_json ?? '[]')[0];
    to[1] = best ? `best resume: ${best.folder} (${best.score}%)` : 'to apply on Dice';
  }
  setJobStatus(job.id, to[0], to[1]);
  logEvent('info', `dice_${what}`, job.id, `${job.title} (${job.company || 'Dice'}): ${what === 'applied' ? 'marked applied' : what === 'skip' ? 'skipped' : 'back in Apply on Dice'}`);
}

const run = promisify(execFile);
export async function openDiceJob(id) {
  const job = diceJob(id);
  if (process.platform !== 'darwin') throw new Error('Opening in Firefox needs macOS');
  try { await run('open', ['-a', 'Firefox', job.url], { timeout: 10_000 }); }
  catch { throw new Error('Could not open Firefox. Is it installed in Applications?'); }
}

// Shows the picked resume in Finder, so it's one drag into Dice's upload box.
export async function revealDiceResume(id) {
  const job = diceJob(id);
  const best = JSON.parse(job.ranking_json ?? '[]')[0];
  if (!best?.path) throw new Error('No resume picked for this job');
  const file = resolve(best.path), dir = resolve(config.resumesDir);
  if (!file.startsWith(dir + sep)) throw new Error('That resume is not in your resume folder');
  if (process.platform !== 'darwin') throw new Error('Showing files in Finder needs macOS');
  await run('open', ['-R', file], { timeout: 10_000 });
}

export function diceApplyList() {
  const cutoffs = diceCutoffs();
  const rows = db.prepare(`SELECT * FROM jobs WHERE source = 'dice' AND status = 'dice_apply'
                           AND ${AFTER_CUTOFF} ORDER BY coalesce(posted_utc, scraped_at) DESC, id DESC`)
    .all(...cutoffs);
  const applied = db.prepare(`SELECT * FROM jobs WHERE source = 'dice' AND status = 'applied_site' AND updated_at >= date('now','localtime') ORDER BY updated_at DESC`).all();
  // Jobs you skipped, in the same window as the list, so a Restore always lands back in it. Most recent skip first.
  const skipped = db.prepare(`SELECT * FROM jobs WHERE source = 'dice' AND status = 'skipped' AND status_reason = 'Skipped by you'
                              AND ${AFTER_CUTOFF} ORDER BY updated_at DESC, id DESC`)
    .all(...cutoffs);
  return { rows, applied, skipped };
}
