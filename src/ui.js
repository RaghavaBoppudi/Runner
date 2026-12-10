// Runner dashboard: everything that draws a page. server.js only routes requests here.
//
// Calm by design: one thing in focus at a time, quiet type, no live counters, and lists folded away until asked for.
//   Queue     one email at a time in the middle of the screen; the full list sits in a drawer (All drafts, or l).
//   Sent      today and this week against the cap; every email in one card that opens when you want it.
//   Settings  switches, connections, recruiters, locks, the blocked list and your data.
// Log, Postings and search are reached from Settings and the ⌘K command bar. Pasting a job description anywhere
// opens the new-draft screen (public/app.js).
import { config, emailConfigured, dailyCap, ROOT } from './config.js';
import { db, getState, DB_PATH, isDryRun, now, getApp, getJob, deliveryMode } from './db.js';
import { buildDraft, ccFor, getCcEmails, HISTORY_PATH, sentBodyHtml, cityState } from './email.js';
import { listResumeFiles, laneFor } from './resumes.js';
import { draftNotices, noticeFacts, lockFor, lockLabel, parseVendor, repostedAs } from './rules.js';
import { isPriority, queueStatus, queuedInOrder } from './mailer.js';
import { breakerState, expireStaleDrafts } from './pipeline.js';
import { extractPhone } from './scraper.js';
import { VENDOR_STATUSES, rematchStatus } from './actions.js';
import { icon } from './icons.js';
import { updateStatus } from './updates.js';
import { toldCheck, toldLine, sweepStatus, toldHistory, toldPlaces, toldFor, gmailLink, conversationWith } from './told.js';
import { blockedAddress } from './filters.js';
import { DICE_SEARCHES, diceSearchUrl, diceApplyList, DICE_PROBLEM } from './dice.js';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ── Assets ──────────────────────────────────────────────────────────────────
// URLs carry a hash of the file, so a changed file is fetched fresh even though /static is cached for a week.
const hashOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 10);
const assetUrl = (name) => {
  try { return `/static/${name}?v=${hashOf(readFileSync(join(ROOT, 'public', name)))}`; }
  catch { return `/static/${name}`; }   // missing: let the static handler 404
};
const ASSETS = { css: assetUrl('runner.css'), favicon: assetUrl('favicon.svg'), favicon32: assetUrl('favicon-32.png'), favicon32dark: assetUrl('favicon-32-dark.png'), touchIcon: assetUrl('apple-touch-icon.png') };
// Page scripts loaded only where they are used.
export const SCRIPTS = { queue: assetUrl('queue.js'), sent: assetUrl('sent.js'), settings: assetUrl('settings.js'), logs: assetUrl('logs.js') };
// Every page's shared browser code as one file, built at startup (dialogs and menus before app.js, which uses them).
export const APP_JS = ['theme.js', 'dialogs.js', 'menus.js', 'app.js']
  .map(f => `// ── public/${f}\n${readFileSync(join(ROOT, 'public', f), 'utf8')}`).join(';\n');
const APP_JS_URL = `/static/app.js?v=${hashOf(APP_JS)}`;

// ── Shared helpers ──────────────────────────────────────────────────────────
const IS_MANUAL = `j.source = 'manual'`;
const NOT_MANUAL = `j.source IS NOT 'manual'`;
const n = (sql, ...p) => db.prepare(sql).get(...p).n;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const mondayYmd = () => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return ymd(d); };
// A control's action, written as data instead of inline script: data-do='["name", arg, "@el"]' (click) or data-change
// (change). public/app.js runs the named page function with those arguments ("@el" is the control, "@event" the event).
// JSON in an attribute is only HTML-escaped, never parsed as script, so no value can break out into code, and the page
// can forbid inline script altogether (Content-Security-Policy in server.js).
const act = (name, ...args) => `data-do="${esc(JSON.stringify([name, ...args]))}"`;
const onChange = (name, ...args) => `data-change="${esc(JSON.stringify([name, ...args]))}"`;
const EL = '@el';
const twoLabel = (text, alt) => `<span class="bl" data-alt="${esc(alt)}"><span>${esc(text)}</span></span>`;
// invert: the switch reads as the opposite of the setting (on = not paused).
const toggle = (on, url, invert, label) => `<label class="switch"><input type="checkbox" ${on ? 'checked' : ''} ${onChange('flip', EL, url, invert)} aria-label="${esc(label)}"><span></span></label>`;
const manualTag = (job) => job.source === 'manual' ? `<span class="tag">Manual #${job.id ?? job.job_id}</span>` : '';
const postingLink = (job, clean = false) => { const t = clean ? cleanTitle(job.title) : job.title; return job.source === 'manual' ? esc(t) : `<a href="${esc(job.url)}" target="_blank" rel="noopener" title="${esc(job.title)}">${esc(t)}</a>`; };
export const notFound = (text) => `<div class="empty"><h3>Not found</h3><p>${text}</p><p><a href="/">Go to the Queue</a></p></div>`;

function jobLine(job) {
  const loc = [job.location_jd, job.location_listed].filter(Boolean);
  const who = [job.recruiter_name, job.company].filter(Boolean).map(esc).join(', ');
  return [`#${job.id}`, job.source === 'manual' ? 'pasted by you' : esc(postedWhen(job)),
    `${esc(loc[0] ?? 'location unknown')}${loc[1] && loc[1] !== loc[0] ? ` (listed: ${esc(loc[1])})` : ''}`, who].filter(Boolean).join(' · ');
}

// When a posting went up, in this Mac's time and the same format as everywhere else ("posted Dec 3, 1:32 PM").
// nvoids' own text ("03:02 AM 04-Dec-26") is in India time, so it can read as tomorrow; it's only the fallback.
const WHEN_FMT = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
function postedWhen(job) {
  const t = job.posted_utc ? Date.parse(job.posted_utc) : NaN;
  if (Number.isFinite(t)) return `posted ${new Date(t).toLocaleString('en-US', WHEN_FMT)}`;
  return job.posted_raw ? `posted ${String(job.posted_raw).replace(/\s+/g, ' ').trim()}` : '';
}

function age(row) {
  const t = row.posted_utc ? Date.parse(row.posted_utc) : Date.parse(String(row.created_at ?? '').replace(' ', 'T'));
  if (!t) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

// Every page and the badge poller ask for these; cached for 2 s. Any POST through the dashboard drops the cache
// (server.js), so the page that reloads after a button shows the new state.
let countsCache = null, countsAt = 0;
export function invalidateCounts() { countsCache = null; }
export function counts() {
  if (countsCache && Date.now() - countsAt < 2_000) return countsCache;
  expireStaleDrafts();
  const q = queueStatus();
  const cutoff = new Date(Date.now() - config.priorityWindowMinutes * 60_000).toISOString();
  const nv = db.prepare(`SELECT SUM(a.status = 'draft' AND j.posted_utc >= ?) prio, SUM(a.status = 'draft' AND NOT coalesce(j.posted_utc >= ?, 0)) std,
                                SUM(a.status IN ('held','failed')) fix
                         FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status IN ('draft','held','failed') AND ${NOT_MANUAL}`).get(cutoff, cutoff);
  const manual = n(`SELECT COUNT(*) n FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status IN ('draft','held','failed') AND ${IS_MANUAL}`);
  countsCache = {
    q, newPostings: nv.prio ?? 0, waiting: nv.std ?? 0, fix: nv.fix ?? 0, manual,
    held: n(`SELECT COUNT(*) n FROM applications WHERE status = 'held'`),
    failed: n(`SELECT COUNT(*) n FROM applications WHERE status = 'failed'`),
    week: n(`SELECT COUNT(*) n FROM applications WHERE status = 'sent' AND sent_at >= ?`, mondayYmd()),
    total: n(`SELECT COUNT(*) n FROM applications WHERE status = 'sent'`),
  };
  countsAt = Date.now();
  return countsCache;
}
export const pendingCount = (c = counts()) => c.newPostings + c.waiting + c.fix + c.manual;

// ── Layout ──────────────────────────────────────────────────────────────────
// A quiet frame: a translucent bar with four places, search and New. Nothing in it moves or counts. Anything that
// needs you (Gmail down, sending paused, a failed send) shows once, in a soft banner under the bar.
const TABS = [['/', 'queue', 'Queue'], ['/sent', 'sent', 'Sent'], ['/boards', 'boards', 'Boards'], ['/settings', 'settings', 'Settings']];
const TAB_ICONS = { queue: 'inbox', sent: 'send', boards: 'boards', settings: 'settings' };
const TITLES = { queue: 'Queue', sent: 'Sent', boards: 'Boards', settings: 'Settings', logs: 'Log', scraped: 'Postings', search: 'Search', history: 'Sent history' };

// The page head's one small script. It runs inline because it must set the theme before the first paint. It's fixed
// text, so the Content-Security-Policy allows exactly it by its hash and no other inline script (CSP in server.js).
// This function is never called here: its source text is sent inside a <script> tag.
function headTheme() {
  const r = document.documentElement;
  let m = 'dark';
  try { if (localStorage.getItem('rv-theme') === 'light') m = 'light'; } catch { /* storage blocked: Dark */ }
  r.dataset.themeMode = m;
  if (m === 'light') { delete r.dataset.theme; document.querySelector('meta[name="theme-color"]').content = '#f5f5f7'; }
}
const HEAD_THEME = `(${headTheme})();`;
const cspHash = (js) => `'sha256-${createHash('sha256').update(js).digest('base64')}'`;
export const CSP = `default-src 'self'; script-src 'self' ${cspHash(HEAD_THEME)}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;

// Only things that need attention, each linking to where it is fixed. Silent when all is well.
function statusLine(c, watcherPaused, pollOk) {
  const q = c.q, bits = [];
  if (!emailConfigured()) bits.push(`<a class="bad" href="/settings">${esc(config.mail.name)} is not connected</a>`);
  if (!pollOk) bits.push('<a class="bad" href="/logs?level=error">The last nvoids check failed</a>');
  const sourceProblem = getState('source_problem', '');
  if (sourceProblem) bits.push(`<a class="bad" href="/logs?level=error">${esc(sourceProblem)}</a>`);
  const diceProblem = getState(DICE_PROBLEM, '');
  if (diceProblem) bits.push(`<a class="bad" href="/logs?level=error">${esc(diceProblem)}</a>`);
  else if (config.diceWatch && !watcherPaused && getState('dice_last_poll_ok') === '0') bits.push('<a class="bad" href="/logs?level=error">The last Dice check failed</a>');
  if (c.failed) bits.push(`<a class="bad" href="/">${c.failed} email${c.failed === 1 ? '' : 's'} failed to send</a>`);
  // Both off is just Runner stopped: the Start button says so. Only one off is worth a line.
  if (watcherPaused && !q.paused) bits.push('<a href="/settings">The nvoids watcher is paused</a>');
  if (q.paused && !watcherPaused) bits.push('<a href="/settings">Sending is paused</a>');
  const rm = rematchStatus();
  if (rm.running) bits.push(`<span><span data-rm-text>${rm.stopping ? 'Stopping…' : 'Re-matching…'} ${rm.done}/${rm.total}</span> <button type="button" class="small ghost" data-rm-stop ${act('stopRematch', EL)}>Stop</button></span>`);
  return bits.join('');
}

const docHead = (title) => `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">
<meta name="color-scheme" content="dark light">
<meta name="theme-color" content="#000000">
<script>${HEAD_THEME}</script>
<title>${title}</title>
<link rel="stylesheet" href="${ASSETS.css}">
<link rel="icon" type="image/svg+xml" href="${ASSETS.favicon}">
<link rel="icon" type="image/png" sizes="32x32" href="${ASSETS.favicon32}" media="(prefers-color-scheme: light)">
<link rel="icon" type="image/png" sizes="32x32" href="${ASSETS.favicon32dark}" media="(prefers-color-scheme: dark)">
<link rel="apple-touch-icon" href="${ASSETS.touchIcon}">
<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Runner">
</head>
`;

// Start / Stop: one control in one place. It's always the last thing in the top bar, on the Start screen too, so it
// never moves when other items (Dry run, search) come and go, and it's the same size whichever label it shows.
const BRAND = `<a class="brand" href="/"><span>Runner</span></a>`;
const runButton = (running) => running
  ? `<button type="button" class="run stop" title="Stop reading nvoids and sending. Approved emails wait in the queue." ${act('simple', '/api/runner', { on: false }, EL)}>${icon('square')}<span>Stop</span></button>`
  : `<button type="button" class="primary run" title="Start reading nvoids and sending approved emails" ${act('simple', '/api/runner', { on: true }, EL)}>${icon('play')}<span>Start</span></button>`;

// Runner stopped: no dashboard, just the way back in. Every page shows this until Start; the address is kept, so Start
// reloads straight into the page you asked for. Dry run sits here because it's the one choice to make before starting.
export function startPage() {
  const dry = isDryRun();
  return `${docHead('Runner')}<body data-page="start">
<header class="nav"><div class="nav-in">
 ${BRAND}
 <nav class="tabs" aria-hidden="true"></nav>
 <div class="nav-r">${runButton(false)}</div>
</div></header>
<main class="start">
 <section class="start-in card" aria-labelledby="start-h">
  <h1 id="start-h">Runner is stopped</h1>
  <p class="start-note">Nothing is read from nvoids or sent while it’s stopped. Press Start when you’re ready.</p>
  <label class="start-dry"><span class="lbl"><span>Drafts mode</span><span class="sub">${deliveryMode() === 'drafts' ? 'On: emails go to your Drafts; you send them.' : 'Off: approved emails are sent for you.'}</span></span><span class="switch"><input type="checkbox" ${deliveryMode() === 'drafts' ? 'checked' : ''} ${onChange('flip', EL, '/api/delivery-mode', false)} aria-label="Drafts mode"><span></span></span></label>
  <label class="start-dry"><span class="lbl"><span>Dry run</span><span class="sub">${dry ? 'On: everything runs, but nothing is really sent.' : 'Off: approved emails really go out.'}</span></span><span class="switch"><input type="checkbox" ${dry ? 'checked' : ''} ${onChange('flip', EL, '/api/dry-run', false)} aria-label="Dry run"><span></span></span></label>
 </section>
</main>
<script src="${APP_JS_URL}"></script>
</body>
</html>`;
}

// full: the page draws its own frame (Queue); otherwise the body sits in a centred page.
export function layout(active, body, { searchText = '', script = '', full = false } = {}) {
  const c = counts();
  const watcherPaused = getState('watcher_paused', '0') === '1';
  const pollOk = getState('last_poll_ok', '1') === '1';
  const status = statusLine(c, watcherPaused, pollOk);
  const tabs = TABS.map(([href, k, label]) => `<a href="${href}"${active === k ? ' class="on" aria-current="page"' : ''}>${label}</a>`).join('');
  // So the client can offer the update once, on whichever page is opened first, without a separate fetch: the
  // update note (sessionStorage key below) is what stops it from popping up again every page nav this session.
  const u = updateStatus();
  const updateNote = u.state === 'available' ? `${u.behind} new change${u.behind === 1 ? '' : 's'}${u.latest ? `, latest: “${u.latest}”` : ''}` : '';
  return `${docHead(`${TITLES[active] ? `${TITLES[active]} · ` : ''}Runner`)}<body data-page="${esc(active)}" data-next-at="${c.q.paused ? 0 : (c.q.nextAt ?? 0)}" data-send-paused="${c.q.paused ? 1 : 0}" data-dry-run="${c.q.dryRun ? 1 : 0}" data-watcher-paused="${watcherPaused ? 1 : 0}" data-update="${esc(updateNote)}">
<header class="nav"><div class="nav-in">
 ${BRAND}
 <nav class="tabs" aria-label="Main">${tabs}</nav>
 <div class="nav-r">
  ${c.q.dryRun ? '<a class="pill-dry" href="/settings" title="Dry run is on: approved emails go through every step, but nothing is really sent. Turn it off in Settings.">Dry run</a>' : ''}
  <button type="button" class="navsearch" data-palette aria-label="Search and commands" title="Search and commands  ⌘K">${icon('search')}<span class="ns-label">Search…</span></button>
  <a class="icon" href="/settings#recruiters" aria-label="Recruiters" title="Recruiters — who you've told where you live">${icon('people')}</a>
  <button type="button" class="icon" data-paste aria-label="New email from a job description" title="New email from a job description  (n, or paste anywhere)">${icon('pen')}</button>
  ${runButton(!(watcherPaused && c.q.paused))}
 </div>
</div></header>
<main${full ? ' class="full"' : ''}>${status ? `<div class="banner" role="status">${status}</div>` : ''}${full ? body : `<div class="page">${body}</div>`}</main>
<nav class="tabbar" aria-label="Main">${TABS.map(([href, k, label]) => `<a href="${href}"${active === k ? ' class="on" aria-current="page"' : ''}>${icon(TAB_ICONS[k])}<span>${label}</span></a>`).join('')}</nav>
<script src="${APP_JS_URL}"></script>
${script ? `<script src="${script}"></script>` : ''}
</body>
</html>`;
}

// ── Queue ───────────────────────────────────────────────────────────────────
const byMatch = (a, b) => (b.best_match_score ?? b.match_score ?? -1) - (a.best_match_score ?? a.match_score ?? -1) || b.job_id - a.job_id;
// When the listing appeared: nvoids' posting time, or when you pasted it (manual JDs have no posting time).
// scraped_at is local wall-clock time, so it is parsed as local.
const listedAt = (r) => (r.posted_utc && Date.parse(r.posted_utc)) || Date.parse(String(r.scraped_at ?? '').replace(' ', 'T')) || 0;
const byNewest = (a, b) => listedAt(b) - listedAt(a) || b.id - a.id;
const isHot = (r) => r.status === 'draft' && r.source !== 'manual' && isPriority(r);

function queueRows() {
  expireStaleDrafts();
  return db.prepare(`SELECT a.id, a.job_id, a.status, a.resume_folder, a.match_score, a.ranking_json, a.to_email, a.created_at, a.hold_kind,
                            j.title, j.company, j.recruiter_name, j.posted_utc, j.scraped_at, j.source
                     FROM applications a JOIN jobs j ON j.id = a.job_id
                     WHERE a.status IN ('draft','held','failed') ORDER BY a.job_id DESC`).all().map(row => {
    const best = JSON.parse(row.ranking_json || '[]').reduce((cur, c) => Number.isFinite(c.score) && (!cur || c.score > cur.score) ? c : cur, null);
    return { ...row, best_match_score: best?.score ?? row.match_score, best_resume_folder: best?.folder ?? row.resume_folder };
  });
}

// Display titles. nvoids titles carry separators and shouting ("|| Hot Requirement || ASAP"); the list and the
// card show a quieter version. Search, the subject line, links and the job description keep the original.
const TITLE_NOISE = /\b(?:high\s+priority|hot\s+requirement|urgent\s+(?:requirement|need|opening)|immediate\s+(?:need|requirement|joiners?)|urgent|asap|share\s+(?:suitable\s+)?profiles?|we\s+are\s+hiring|hiring\s+for|hiring|requirement\s+for)\b/gi;
export function cleanTitle(t) {
  const raw = String(t ?? '').replace(/\s+/g, ' ').trim();
  const s = raw.replace(/\s*(?:\|\||\||::|•|\s_\s|\s[-–—]\s|\s:\s)\s*/g, ' · ')
    .replace(/(^|·)\s*location\s*[-:–]\s*/gi, '$1 ')        // "· Location- Wilmington" → "· Wilmington"
    .replace(/\(([^)]{36,})\)/g, '')                 // long parentheticals are requirements, not the role
    .replace(/\bvisa\s*:\s*\/?\s*(?=·|$)/gi, '')
    .replace(TITLE_NOISE, '')
    .replace(/!+/g, '')
    .replace(/\s*:\s*(?=·|$)/g, '')
    .replace(/(?:\s*·\s*){2,}/g, ' · ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s·:,\-–]+|[\s·:,\-–]+$/g, '');
  return s.length >= 3 ? s : raw;
}

function itemHtml(r, kind) {
  const who = r.company || r.recruiter_name || r.to_email;
  const s = `${r.title} ${r.company ?? ''} ${r.recruiter_name ?? ''} ${r.to_email} ${r.resume_folder} #${r.job_id}${r.source === 'manual' ? ' manual' : ''}`.toLowerCase();
  const tag = r.status === 'held' ? '<span class="tag held">Held</span> ' : r.status === 'failed' ? '<span class="tag bad">Failed</span> ' : r.source === 'manual' ? '<span class="tag">Manual</span> ' : '';
  const match = kind === 'queued' ? null : r.best_match_score ?? r.match_score;
  const tip = kind === 'queued' ? `To ${r.to_email} with ${r.resume_folder}`
    : r.best_resume_folder && r.best_resume_folder !== r.resume_folder ? `Best: ${r.best_resume_folder} · selected: ${r.resume_folder} (${r.match_score ?? '?'}%)` : `Resume: ${r.resume_folder}`;
  return `<div class="item ${kind}" data-id="${r.id}" data-posted="${r.posted_utc ? Date.parse(r.posted_utc) || 0 : 0}" data-ts="${listedAt(r)}" data-match="${match ?? ''}" data-s="${esc(s)}" role="option" aria-selected="false" tabindex="0" title="${esc(`${r.title}\n${tip}`)}">
${kind === 'queued' ? '' : '<input type="checkbox" aria-hidden="true" tabindex="-1">'}<div class="t">${esc(cleanTitle(r.title))}</div><div class="n">${kind === 'queued' ? `#${r.pos}` : `${match ?? '–'}%`}</div><div class="s">${tag}${esc(who)} · ${age(r)}</div></div>`;
}

export function freshItems(after) {
  const replaced = db.prepare(`SELECT id FROM applications WHERE status = 'skipped' AND error = ?`);
  return queueRows().filter(r => r.id > after && r.status === 'draft').reverse().slice(-50)
    .map(r => { const kind = isHot(r) ? 'hot' : 'std'; return { id: r.id, kind, title: cleanTitle(r.title ?? ''), html: itemHtml(r, kind), replaces: replaced.all(repostedAs(r.job_id)).map(x => x.id) }; });
}

// The Queue is one email at a time, in the middle of the screen. The full list lives in a drawer (All drafts, or
// press l) so it isn't always in view; ‹ › and j / k step through it without opening it.
const LIST_LIMIT = 250;   // drafts rendered per group; the rest are counted and found by filtering
export function queuePage({ open = 0 } = {}) {
  const rows = queueRows();
  const queued = queuedInOrder().map((r, i) => ({ ...r, pos: i + 1 }));
  const groups = [
    ['hot', `New · last ${config.priorityWindowMinutes} min`, rows.filter(isHot).sort(byMatch)],
    ['fix', 'Needs attention', rows.filter(r => r.status !== 'draft').sort(byMatch)],
    ['std', 'Ready', rows.filter(r => r.status === 'draft' && !isHot(r)).sort(byNewest)],
    ['queued', 'Queued · in sending order', queued],
  ];
  // The email that opens first (?open=id, else the top of the list) is drawn into the page here, with its place in
  // the list, so the first paint is already complete: nothing is fetched and dropped in afterwards.
  const order = groups.flatMap(([, , list]) => list.slice(0, LIST_LIMIT));
  const firstId = open || order[0]?.id;
  const firstApp = firstId ? getApp(firstId) : null;
  const firstCard = !firstApp ? '' : ['draft', 'held', 'failed'].includes(firstApp.status) ? draftView(firstApp, getJob(firstApp.job_id))
    : firstApp.status === 'queued' ? queuedView(firstApp, getJob(firstApp.job_id)) : '';
  const at = order.findIndex(r => r.id === firstApp?.id);
  const pos = !order.length ? '' : at >= 0 ? `${at + 1} of ${order.length}` : `${order.length} waiting`;
  const empty = !order.length && !firstCard ? '<div class="empty"><h3>All caught up</h3><p>Nothing waiting. Paste a job description anywhere to add one.</p></div>' : '';
  const group = ([kind, label, list]) => (list.length || kind === 'hot' || kind === 'std')
    ? `<div class="group" role="presentation" data-kind="${kind}"${list.length || kind !== 'hot' ? '' : ' hidden'}>${label} <b>${list.length}</b></div>${list.slice(0, LIST_LIMIT).map(r => itemHtml(r, kind)).join('')}${list.length > LIST_LIMIT ? `<div class="foot">Newest ${LIST_LIMIT} of ${list.length}. Filter to find older ones.</div>` : ''}` : '';
  return `<div class="queue">
<div class="q-bar">
 <button type="button" class="pill" data-drawer aria-expanded="false" aria-controls="drawer" title="All drafts  (l)">${icon('list')}<span>All drafts</span></button>
 <span class="sp"></span>
 <span class="q-pos" id="q-pos">${pos}</span>
 <button type="button" class="icon" data-move="-1" aria-label="Previous draft" title="Previous  (k)"${at <= 0 ? ' disabled' : ''}>${icon('left')}</button>
 <button type="button" class="icon" data-move="1" aria-label="Next draft" title="Next  (j)"${at < 0 || at >= order.length - 1 ? ' disabled' : ''}>${icon('right')}</button>
</div>
<div class="q-stage" id="pane" aria-live="polite">${firstCard || empty}</div>
</div>
<div class="scrim" data-drawer-close></div>
<aside class="drawer listtools" id="drawer" aria-label="All drafts" inert>
 <div class="dr-head"><h2>All drafts</h2><span class="sp"></span><button type="button" class="icon" data-drawer-close aria-label="Close the list" title="Close  (esc)">${icon('close')}</button></div>
 <div class="bar"><input id="filter" type="search" placeholder="Filter" aria-label="Filter the drafts (press /)">
  <button type="button" class="small" ${act('toggleSelect', EL)}>${twoLabel('Select', 'Cancel')}</button></div>
 <div class="bar bulk" id="bulk"><b id="bulk-n">0</b> selected<span class="sp"></span><button type="button" class="small" ${act('selectAllShown', true)}>All</button><button type="button" class="small" ${act('bulk', 'rematch', EL)}>${twoLabel('Re-match', 'Re-matching…')}</button><button type="button" class="small danger" ${act('bulk', 'skip', EL)}>${twoLabel('Skip', 'Skipping…')}</button></div>
 <div class="list" id="list" role="listbox" aria-label="Drafts" data-prio-ms="${config.priorityWindowMinutes * 60_000}">${groups.map(group).join('')}</div>
 <div class="dr-foot"><button type="button" class="small" data-scan ${act('refreshListings', EL)} title="Check nvoids and Dice for new postings now">${icon('refresh')}${twoLabel('Refresh', 'Refreshing…')}</button><button type="button" class="small" data-sync ${act('syncResumes', EL)} title="Re-read your resume folder, re-match everything in Ready, and re-score Apply on Dice / Low resume fit (emails you edited keep their text)">${icon('sync')}${twoLabel('Sync Resumes', 'Syncing…')}</button><span id="scan-msg" class="scan-msg" role="status"></span></div>
</aside>`;
}

// "Base 72 × multi-stack ×0.95 (genai + mlops) × wrong-lane ×0.25 (R 75%) = 17"
function formulaLine(r) {
  const f = r.formula;
  if (!f) return '';
  const bits = [`Base ${f.base}`];
  if (f.dmgType !== 1) bits.push(`multi-stack ×${f.dmgType} (${f.clusters.join(' + ')})`);
  if (f.crit !== 1) bits.push(`custom ×${f.crit}`);
  if (f.res !== 1) bits.push(`wrong-lane ×${f.res} (R ${f.R}%${f.families?.length ? `, ${f.families.join('/')} resume` : ''})`);
  if (f.def !== 1) bits.push(`seniority ×${f.def}`);
  if (f.roleFit && f.roleFit !== 1) bits.push(`role fit ×${f.roleFit}`);
  return `<span title="final = Base × DmgType × Crit × Res × Def × RoleFit (never above Base) — settings in resume-lanes.json">Score: ${esc(bits.join(' × '))} = <b>${r.score}</b></span><br>`;
}

// The recruiter's phone from the posting's signature: call or copy.
// Where you told this recruiter you live (from your Gmail, or typed here). Typing a city overrides Gmail; clearing it
// lets Gmail say again. No name attribute, so Approve never sends it along with the email.
function toldField(app) {
  const t = toldCheck(app, {})?.told ?? null;
  const manual = t?.source === 'manual';
  const ph = t && !manual ? `${t.place} (from your Gmail)` : 'City you mentioned to this recruiter, if any';
  return `<div class="f"><label for="told-${app.id}">Location mentioned</label><input id="told-${app.id}" type="text" data-told="${esc(app.to_email)}" value="${esc(manual ? t.place : '')}" placeholder="${esc(ph)}" autocomplete="off" ${onChange('saveTold', EL)}></div>`;
}
// The warning: this recruiter has already written to you directly (read from Gmail, src/told.js). Emailing them again
// about another job rarely helps, so it's the first box on the draft.
function conversationNotice(app) {
  const c = conversationWith(app.to_email);
  if (!c?.count) return null;
  const when = shortWhen(c.last_at), link = gmailLink(c.message_id);
  return { key: 'talked', tone: 'bad', title: 'Already in a conversation with this recruiter', status: `${c.count} email${c.count === 1 ? '' : 's'} from them`,
    notes: [`${app.to_email} has written to you directly${c.count > 1 ? ` ${c.count} times` : ''}${when ? `, most recently ${when}` : ''}${c.subject ? `: “${c.subject}”` : ''}. Another email about a new job is unlikely to help. Reply in that conversation instead.`],
    actions: link ? `<div class="wk-acts"><a class="btn small" href="${esc(link)}" target="_blank" rel="noopener" title="Opens their latest email in Gmail">Open in Gmail</a></div>` : '' };
}
// The warning: you told them one city, this job is in another. Offers the sentence and a link to the email you said it in.
function toldNotice(app, job) {
  const c = toldCheck(app, job);
  if (!c || !c.differs || c.already) return null;
  const t = c.told, line = toldLine(t.place);
  const when = shortWhen(t.said_at);
  const notes = [t.source === 'gmail' ? `${when ? `${when}, ` : ''}you wrote: “${t.quote}”` : `You set this yourself${when ? ` on ${when}` : ''}.`,
    `This job is in ${c.jobPlace}. Tell them ${t.place} again so what you've said stays the same.`];
  const actions = `<div class="wk-acts"><button type="button" class="small" data-line="${esc(line)}" ${act('addToldLine', EL)}>${twoLabel(`Add “${line}”`, 'Added')}</button>${c.link ? `<a class="btn small ghost" href="${esc(c.link)}" target="_blank" rel="noopener" title="Opens the email in Gmail">Open That Email</a>` : ''}</div>`;
  return { key: 'told', tone: 'warn', title: `Location mentioned: ${t.place}`, status: t.source === 'gmail' ? 'from Gmail' : 'set by you', notes, actions };
}

function phoneField(job) {
  const p = extractPhone(job.jd_text, job.recruiter_email);
  if (!p) return '';
  const [num, ext] = p.split(' ext. ');
  return `<div class="f"><label>Phone</label><div class="withbtn"><a href="tel:+1${num.replace(/\D/g, '')}${ext ? `,${ext}` : ''}">${esc(p)}</a>
   <button type="button" class="small ghost" ${act('copyText', EL, p)}>${twoLabel('Copy', 'Copied')}</button></div></div>`;
}

const chev = () => icon('down', 'chev');
const jdBlock = (job, open = false) => `<details class="card fold"${open ? ' open' : ''}><summary><span class="ft">Job description</span><span class="fsub">The posting as it was read</span>${chev()}</summary><pre class="jd">${esc(job.jd_text)}</pre></details>`;
// One quiet line under the title: who, where, when.
function eyebrow(job) {
  const loc = job.location_jd || job.location_listed;
  const who = job.company || job.recruiter_name;
  const when = job.source === 'manual' ? 'pasted by you' : postedWhen(job);
  return [who, loc || 'Location not given', when, `#${job.id}`].filter(Boolean).map(esc).join(' · ');
}
// The title without the place, when the line under it already names that place ("Lead AI Engineer · Columbus, OH ·
// Hybrid" over "Columbus, OH · …" reads "Lead AI Engineer · Hybrid"). The role itself, the first part, always stays.
const placeKey = (t) => String(t ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function titleWithoutPlace(title, loc) {
  const where = placeKey(loc);
  if (!where) return title;
  const parts = title.split(' · ');
  const kept = parts.filter((p, i) => i === 0 || !placeKey(p) || !where.includes(placeKey(p)));
  return kept.join(' · ');
}
const headTitle = (job) => {
  const t = titleWithoutPlace(cleanTitle(job.title), job.location_jd || job.location_listed);
  return job.source === 'manual' ? esc(t) : `<a href="${esc(job.url)}" target="_blank" rel="noopener" title="${esc(job.title)}">${esc(t)}</a>`;
};
const head = (job, kicker, callouts = null) => `<header class="d-head">${kicker ? `<div class="kicker">${kicker}</div>` : ''}<h1>${headTitle(job)}</h1><p class="meta">${eyebrow(job)}</p>${callouts === null ? '' : `<div class="notices"${callouts ? '' : ' hidden'}>${callouts}</div>`}</header>`;

// A draft (or a held / failed email) in the Queue. Top to bottom: what the job is, anything to check, where it goes,
// then the message, the match and the posting folded away, and the buttons pinned at the bottom.
export function draftView(app, job) {
  const priority = app.status === 'draft' && job.source !== 'manual' && isPriority({ posted_utc: job.posted_utc });
  const ranked = JSON.parse(app.ranking_json || '[]');
  const chosen = ranked.find(r => r.folder === app.resume_folder) ?? ranked[0] ?? { matched: [], missing: [] };
  const lock = lockFor(app.to_email);
  const held = app.status === 'held';
  const opts = ranked.map(r => `<option value="${esc(r.folder)}" ${r.folder === app.resume_folder ? 'selected' : ''} ${lock && r.folder !== lock.resume_folder ? 'disabled' : ''}>${esc(r.name ?? r.folder)} (${r.score}%${r === ranked[0] ? ', best' : ''}${lock && r.folder === lock.resume_folder ? ', locked' : ''})</option>`).join('');
  const holdButtons = (folder) => ({
    same_day: [['send_anyway_today', 'Send Anyway'], ['tomorrow', 'Send Tomorrow']],
    lock_edited: [['use_lock', 'Switch to Locked Resume']], lock_missing: [['retry', 'Retry']], job_details: [['to_draft', 'Edit the Email']],
    lock_low_fit: [['retry', 'Retry']], weekly_cap: [['next_week', 'Send Next Week']],
    repost: app.todays_folder ? [['send_same_resume', `Send Same Resume (${app.todays_folder})`], ['send_anyway', `Send Anyway (${folder})`]] : [['send_anyway', 'Send Anyway']],
    dry_run: [['retry', 'Queue Again']], blacklist: [['retry', 'Retry']], same_jd_edited: [['to_draft', 'Back to Ready']],
  }[app.hold_kind] ?? [['retry', 'Retry']]);
  const dis = held ? 'disabled' : '';
  const cc = app.cc_emails ?? ccFor(app.to_email).join(', ');
  // Saved Cc addresses not already on this draft: offered as a quick-add dropdown next to the Cc field,
  // the same way the Resume row offers a dropdown. Empty once every saved address is already on the draft.
  const ccHave = new Set(cc.split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
  const savedCc = ccFor(app.to_email).filter(e => !ccHave.has(e.toLowerCase()));
  const edited = app.body !== app.auto_body;
  // Everything on the card that depends on the resume — warning boxes, buttons, message, match details — is built
  // for every resume up front, so the Resume menu swaps them instantly (public/queue.js) and the page always shows
  // what Approve would send. The slow lookups behind the warnings run once (noticeFacts), not once per resume.
  const facts = noticeFacts(app, job);
  const told = toldNotice(app, job), talked = conversationNotice(app);
  const noticesFor = (folder) => {
    const notices = draftNotices({ ...app, resume_folder: folder }, job, facts);
    if (told) notices.unshift(told);
    if (talked) notices.unshift(talked);
    // A hold is explained by the box it belongs to (marked Held); a hold with no box gets its own.
    if (held && !notices.some(n => n.held)) notices.unshift({ key: 'held', tone: 'bad', title: 'Not sent: needs your decision', notes: [app.hold_reason ?? ''], held: true, plain: true });
    if (app.status === 'failed') notices.unshift({ key: 'failed', tone: 'bad', title: 'Last send failed', notes: [app.error ?? 'Unknown error'] });
    return notices.map(n => noticeBox(n)).join('');
  };
  const kwHtml = (r) => `${r.why ? `<i>${esc(r.why)}</i><br>` : ''}${formulaLine(r)}In this resume: ${(r.matched ?? []).map(k => `<span class="m">${esc(k)}</span>`).join('') || '–'}${r.related?.length ? `<br>Partial credit: ${r.related.map(esc).join(', ')}` : ''}<br>
   Not found: ${(r.missing ?? []).map(k => `<span>${esc(k)}</span>`).join('') || '–'}`;
  const skip = `<button type="button" data-act="skip" ${act('cardAction', `/api/skip/${app.id}`, app.id, EL, 'Skipped')} title="Skip  (s) · you can undo it">Skip</button>`;
  const actionsFor = (folder) => (held
    ? [skip, '<span class="msg"></span><span class="sp"></span>', ...holdButtons(folder).map(([d, label], i, all) => `<button type="button" class="${i === all.length - 1 ? 'primary' : ''}" ${act('holdAction', app.id, d, EL)}>${esc(label)}</button>`)]
    : [skip, `<button type="button" class="ghost" data-act="rematch" ${act('cardAction', `/api/rematch/${app.id}`, app.id, EL, '')} title="Re-match  (r)">Re-match</button>`,
       '<span class="msg"></span><span class="sp"></span>', `<button type="button" class="primary" data-act="approve" ${act('approveCard', app.id, EL)} title="Approve and queue  (a)">Approve <kbd>a</kbd></button>`]).join('');
  // The message each resume would send. An edited message is yours and stays whatever you pick (body: null).
  const bodyFor = (r) => edited ? null : r.folder === app.resume_folder ? app.body : buildDraft(job, r, { thin: Boolean(app.thin) }).body;
  const best = ranked[0]?.folder;
  const tipFor = (r) => best && best !== r.folder ? `Best: ${best} · selected: ${r.folder} (${r.score ?? '?'}%)` : `Resume: ${r.folder}`;
  const variants = Object.fromEntries(ranked.map(r => [r.folder, {
    kw: kwHtml(r), found: (r.matched ?? []).length, missing: (r.missing ?? []).length, score: r.score,
    notices: r.folder === app.resume_folder ? null : noticesFor(r.folder), actions: r.folder === app.resume_folder ? null : actionsFor(r.folder),
    body: bodyFor(r), tip: tipFor(r),
  }]));
  const current = { notices: noticesFor(app.resume_folder), actions: actionsFor(app.resume_folder) };
  if (variants[app.resume_folder]) Object.assign(variants[app.resume_folder], current);
  const kicker = [priority ? '<span class="tag accent">New</span>' : '', manualTag(job), `<span class="kw-score">${app.match_score ?? chosen.score ?? '–'}% match</span>`].filter(Boolean).join('');
  return `<article class="draft" id="app-${app.id}">
 ${head(job, kicker, current.notices)}
 <section class="card form">
  <div class="f"><label>Resume</label><span class="popup"><select name="resume_folder" aria-label="Resume">${opts}</select></span></div>
  <div class="f"><label for="to-${app.id}">To</label><input id="to-${app.id}" name="to_email" type="email" value="${esc(app.to_email)}" ${dis}></div>
  <div class="f"><label for="cc-${app.id}">Cc</label><span class="ccrow"><input id="cc-${app.id}" name="cc_emails" type="email" multiple value="${esc(cc)}" placeholder="None" ${dis}>${savedCc.length ? `<span class="popup"><select aria-label="Add a saved Cc address" ${dis} ${onChange('addCc', `cc-${app.id}`, EL)}><option value="">+ Add…</option>${savedCc.map(e => `<option value="${esc(e)}">${esc(e)}</option>`).join('')}</select></span>` : ''}</span></div>
  <div class="f"><label for="su-${app.id}">Subject</label><input id="su-${app.id}" type="text" name="subject" value="${esc(app.subject)}" ${dis}></div>
  ${phoneField(job)}
  ${toldField(app)}
 </section>
 <details class="card fold"${edited ? ' open' : ''}><summary><span class="ft">Message</span><span class="fsub">${edited ? 'Edited by you' : 'Your standard message for this role'}</span>${chev()}</summary><textarea name="body" aria-label="Message" ${dis}>${esc(app.body)}</textarea></details>
 <details class="card fold"><summary><span class="ft">Why this resume</span><span class="fsub kw-count">${(chosen.matched ?? []).length} found, ${(chosen.missing ?? []).length} missing</span>${chev()}</summary><div class="kw">${kwHtml(chosen)}</div></details>
 <script type="application/json" class="kw-data">${JSON.stringify(variants).replace(/</g, '\\u003c')}</script>
 ${jdBlock(job)}
 <div class="d-actions">${current.actions}</div>
</article>`;
}

// A queued email: shown as it will go out. To change anything, Stop and Edit takes it out of the line and opens it in
// Ready; approving it again puts it back in the same place.
export function queuedView(app, job) {
  const pos = queuedInOrder().findIndex(r => r.id === app.id) + 1;
  return `<article class="draft" id="app-${app.id}">
 ${emailView(app, job)}
 <div class="d-actions"><span class="msg">Waiting to send${pos ? ` · #${pos} in line` : ''}</span><span class="sp"></span><button type="button" class="primary" ${act('stopQueued', app.id, EL)} title="Take it out of the line and open it in Ready to edit">Stop and Edit</button></div>
</article>`;
}

// ── Sent ────────────────────────────────────────────────────────────────────
// Which file an email carried, and how sure we are it is the same bytes:
//   exact    the copy saved at send time      same     the original, unchanged since the send
//   changed  the original, edited after it    pending  not sent yet: the file it will attach
//   missing  no file on disk any more
export function attachmentOf(app) {
  if (app.sent_resume && existsSync(app.sent_resume)) return { path: app.sent_resume, state: 'exact' };
  if (!app.resume_path || !existsSync(app.resume_path)) return { path: app.resume_path ?? '', state: 'missing' };
  if (app.status !== 'sent' || !app.sent_at) return { path: app.resume_path, state: 'pending' };
  const sentMs = new Date(app.sent_at.replace(' ', 'T')).getTime();   // sent_at is local wall-clock time
  return { path: app.resume_path, state: statSync(app.resume_path).mtimeMs > sentMs + 1000 ? 'changed' : 'same' };
}

// An email as it went out (or will go out). standalone: its own page, with a link back to Sent.
export function emailView(app, job, { q = '', standalone = false } = {}) {
  const when = [app.sent_at && `${app.delivered_as === 'draft' ? 'Saved to Drafts' : 'Sent'} ${esc(shortWhen(app.sent_at))}`, app.approved_at && `approved ${esc(shortWhen(app.approved_at))}`].filter(Boolean).join(' · ');
  const from = config.senderName ? `${config.senderName} <${config.gmailUser}>` : config.gmailUser;
  // CC: what really went out if recorded; otherwise what this email is set to use.
  let cc, ccNote = '';
  if (app.sent_cc !== null && app.sent_cc !== undefined) cc = app.sent_cc.split(',').filter(Boolean);
  else if (app.cc_emails !== null && app.cc_emails !== undefined) cc = app.cc_emails.split(',').filter(Boolean);
  else if (app.status === 'sent') { cc = null; ccNote = 'Not recorded for this send'; }
  else { cc = ccFor(app.to_email); ccNote = cc.length ? 'your CC list' : ''; }
  const att = attachmentOf(app);
  const name = att.path ? att.path.split('/').pop() : '';
  const attNote = { exact: 'the exact file attached', same: 'unchanged since sent', changed: 'edited after sending: opens the newer version', pending: 'will be attached', missing: 'no longer on disk' }[att.state];
  const status = app.status === 'sent' && app.delivered_as === 'draft' ? 'In Drafts' : app.status[0].toUpperCase() + app.status.slice(1);
  return `<div class="email">
${head(job, `<span class="tag${app.status === 'failed' ? ' bad' : app.status === 'sent' ? '' : ' accent'}">${esc(status)}</span>${manualTag(job)}${when ? `<span>${when}</span>` : ''}`, app.error ? `<div class="callout">${esc(app.error)}</div>` : '')}
<section class="card form ro">
 <div class="f"><label>From</label><span>${esc(from)}</span></div>
 <div class="f"><label>To</label><span>${esc(job.recruiter_name ? `${job.recruiter_name} <${app.to_email}>` : app.to_email)}</span></div>
 ${phoneField(job)}
 <div class="f"><label>Cc</label><span>${cc === null ? `<span class="muted">${ccNote}</span>` : `${cc.length ? esc(cc.join(', ')) : 'None'}${ccNote && cc.length ? ` <span class="muted">(${ccNote})</span>` : ''}`}</span></div>
 <div class="f"><label>Subject</label><span>${esc(app.subject.replace(/\*\*/g, ''))}</span></div>
 <div class="f"><label>Resume</label><span>${esc(app.resume_folder)} · ${app.match_score ?? '?'}%${app.locked ? ' · locked' : ''}</span></div>
 <div class="f"><label>Attached</label><span class="withbtn"><span class="${att.state === 'changed' || att.state === 'missing' ? 'bad' : ''}">${esc(name || '—')} <span class="muted">· ${attNote}</span></span>${att.state === 'missing' ? '' : `<a class="btn small" href="/app/${app.id}/attachment">Open</a><a class="btn small" href="/app/${app.id}/attachment/file" download>Download</a>`}</span></div>
</section>
<section class="card mailbody"><pre>${sentBodyHtml(app.body)}</pre>${app.auto_body && app.auto_body !== app.body ? '<p class="note">You edited this message before it was sent.</p>' : ''}</section>
${jdBlock(job, false)}
${app.message_id ? `<p class="note">Message-ID ${esc(app.message_id)}</p>` : ''}
</div>`;
}

// The attached resume, read in place. Links are limited to web and mail addresses so a document can't run script.
export function resumePreview(app, att, html) {
  const safe = String(html).replace(/\s(href|src)="([^"]*)"/gi, (m, k, v) => (k.toLowerCase() === 'src' ? /^data:image\//i.test(v) : /^(https?:|mailto:)/i.test(v)) ? m : '');
  const note = { exact: 'The exact file attached to this email.', same: 'Unchanged since this email was sent.',
    changed: 'Edited after the email was sent: this is the newer version, not the one the recruiter got.', pending: 'The file this email will attach.' }[att.state] ?? '';
  return `<div class="filterbar"><span class="sp"></span><span class="muted">${esc(att.path.split('/').pop())} · ${esc(note)}</span><a class="btn small" href="/app/${app.id}/attachment/file" download>Download</a></div>
<div class="resume-doc">${safe}</div>`;
}

// Searchable by anything in an email: recruiter, address, CC, company, title, subject, your message, location, JD.
const SENT_FIELDS = `lower(coalesce(j.title,'') || ' ' || coalesce(j.recruiter_name,'') || ' ' || coalesce(j.recruiter_email,'') || ' ' ||
  coalesce(j.company,'') || ' ' || coalesce(j.location_jd,'') || ' ' || coalesce(j.location_listed,'') || ' ' || coalesce(j.ref_id,'') || ' ' ||
  coalesce(a.to_email,'') || ' ' || coalesce(a.sent_cc, a.cc_emails, '') || ' ' || coalesce(a.subject,'') || ' ' || coalesce(a.body,'') || ' ' ||
  coalesce(a.resume_path,'') || ' ' || coalesce(j.jd_text,''))`;
const likeTerm = (t) => `%${t.replace(/[\\%_]/g, '\\$&')}%`;

// "…words around the first hit…" with every typed word in bold: subject, then your message, then the JD.
function sentSnippet(r, terms) {
  for (const [where, text] of [['', r.subject], ['', r.body], ['JD: ', r.jd_text], ['', r.company]]) {
    const t = String(text ?? '').replace(/\*\*/g, '').replace(/\s+/g, ' ');
    const low = t.toLowerCase();
    const hit = terms.find(w => low.includes(w));
    if (!hit) continue;
    const at = low.indexOf(hit), from = Math.max(0, at - 50), to = Math.min(t.length, at + hit.length + 90);
    const piece = t.slice(from, to);
    const re = new RegExp(terms.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
    let out = '', last = 0;
    for (const m of piece.matchAll(re)) { out += esc(piece.slice(last, m.index)) + `<b>${esc(m[0])}</b>`; last = m.index + m[0].length; }
    return `${where}${from ? '…' : ''}${out}${esc(piece.slice(last))}${to < t.length ? '…' : ''}`;
  }
  return '';
}
const shortWhen = (ts) => { const d = new Date(String(ts ?? '').replace(' ', 'T')); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };

// ── Sends vs the cap ───────────────────────────────────────────────────────
const fmtN = (x) => x.toLocaleString('en-US');
// Today and This week: every email that went out, as two calm numbers with a thin bar under each. Blue = sends that
// count toward the cap (nvoids and Dice; red past it), gray = Manual (no cap), pale blue = approved and queued for today.
function sendChart() {
  const t = new Date(); t.setHours(12, 0, 0, 0);                              // noon dodges DST edges
  const mon = new Date(t); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
  const count = (from, to) => db.prepare(`SELECT COALESCE(SUM(j.source IS NOT 'manual'), 0) auto, COALESCE(SUM(j.source IS 'manual'), 0) manual
                                          FROM applications a JOIN jobs j ON j.id = a.job_id
                                          WHERE a.status = 'sent' AND a.sent_at >= ? AND a.sent_at < ?`).get(from, to);
  const next = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return ymd(x); };
  const day = count(ymd(t), next(t, 1)), week = count(ymd(mon), next(mon, 7));
  const qd = db.prepare(`SELECT COALESCE(SUM(j.source IS NOT 'manual'), 0) auto, COALESCE(SUM(j.source IS 'manual'), 0) manual
                         FROM applications a JOIN jobs j ON j.id = a.job_id
                         WHERE a.status = 'queued' AND (a.send_after IS NULL OR a.send_after <= ?)`).get(now());
  let weekCap = 0;
  for (let i = 0; i < 7; i++) { const d = new Date(mon); d.setDate(d.getDate() + i); weekCap += dailyCap(d); }

  const meter = (label, v, cap, q) => {
    const queued = q ? q.auto + q.manual : 0, total = v.auto + v.manual + queued;
    const top = Math.max(cap, total, 1), pct = (x) => `${(100 * x / top).toFixed(2)}%`;
    const left = Math.max(0, cap - v.auto), over = v.auto - cap;
    const fits = q ? Math.min(q.auto, left) : 0;
    // The big number is every email that went out; the cap (nvoids and Dice only) is the line under it.
    const bits = [over > 0 ? `<span class="bad">${fmtN(v.auto)} of ${fmtN(cap)} cap, ${fmtN(over)} over</span>` : `${fmtN(v.auto)} of ${fmtN(cap)} cap`, v.manual ? `${fmtN(v.manual)} manual (no cap)` : '',
      queued ? (q.auto > fits ? `${fmtN(queued)} queued, ${fmtN(q.auto - fits)} over the cap` : `${fmtN(queued)} queued`) : ''].filter(Boolean);
    const aria = `${label}: ${v.auto + v.manual} sent (${v.auto} of the ${cap} cap, ${v.manual} manual, not capped), ${queued} queued`;
    const okW = Math.min(v.auto, cap), redW = Math.max(0, v.auto - cap);
    return `<div class="stat">
 <div class="stat-l">${label}</div>
 <div class="stat-v"><b>${fmtN(v.auto + v.manual)}</b><span>sent</span></div>
 <div class="mt-bar" role="img" aria-label="${esc(aria)}" title="${esc(aria)}"><span class="mt-a" style="width:${pct(okW)}"></span>${redW ? `<span class="mt-o" style="width:${pct(redW)}"></span>` : ''}<span class="mt-m" style="width:${pct(v.manual)}"></span>${queued ? `<span class="mt-q" style="width:${pct(queued)}"></span>` : ''}</div>
 <div class="stat-s">${bits.join(' · ')}</div>
</div>`;
  };
  return `<section class="card stats" id="sc">${meter('Today', day, dailyCap(t), qd)}${meter('This week', week, weekCap, null)}</section>`;
}

// ── Notices on a draft ─────────────────────────────────────────────────────
// Every warning uses one pattern: a header (title, optional pips, status, Held), then its notes, then the earlier
// emails it is about, one per row: the recruiter's address and the resume they got, with the location and role
// underneath. Rows open that email on the Sent page.
// Tone: bad = red edge, warn = orange edge, info = plain.
function noticeBox(n) {
  const pips = n.meter ? `<span class="wk-pips" title="${n.meter.n} of ${n.meter.limit} this week">${Array.from({ length: Math.max(n.meter.limit, n.meter.n + 1) }, (_, i) =>
    `<i class="${i < n.meter.n ? (i >= n.meter.limit ? 'over' : 'sent') : i === n.meter.n ? `this${i >= n.meter.limit ? ' over' : ''}` : ''}"></i>`).join('')}</span>` : '';
  const head = `<div class="wk-head"><b>${esc(n.title)}</b>${pips}<span class="sp"></span>${n.status ? `<span class="sub">${esc(n.status)}</span>` : ''}${n.held && !n.plain ? '<span class="wk-held">Held</span>' : ''}</div>`;
  const notes = (n.notes ?? []).filter(Boolean).map(t => `<div class="wk-note">${esc(t)}</div>`).join('');
  const rows = (n.rows ?? []).map(r => {
    const head = `<span class="wk-to">${esc(r.to || 'No address')}</span>${r.folder ? `<span class="wk-folder${r.tag === 'same resume' ? ' same' : ''}">${esc(r.folder)}</span>` : ''}`;
    const sub = [r.place || 'No location', r.role].filter(Boolean).map(esc).join(' · ');
    return `<a class="wk-row" href="/sent?open=${r.id}" title="Open this email${r.sent_at ? ` (${esc(r.sent_at.slice(0, 16))})` : ''}">
<span class="wk-day${r.day === 'today' ? ' now' : ''}">${esc(r.day ? r.day[0].toUpperCase() + r.day.slice(1) : '–')}</span>
<span class="wk-what"><span class="wk-main">${head}</span><span class="wk-sub">${sub}</span></span>
<span class="wk-mark">${r.tag ? `<span>${esc(r.tag)}</span>` : ''}</span></a>`;
  }).join('');
  return `<div class="wk ${n.tone ?? 'info'}${n.held ? ' held' : ''}" data-notice="${esc(n.key)}">${head}${notes}${n.actions ?? ''}${rows}</div>`;
}

export function sentPage({ q = '', rowsOnly = false, open = 0 } = {}) {
  q = String(q).trim().slice(0, 200);
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  // A duplicate draft retired because nvoids reposted the job (see repostedAs in rules.js) was never your decision and
  // never sent: it isn't listed here. The newer copy is the one in the Queue.
  const where = `a.status IN ('sent','failed','skipped','sending','expired','queued') AND NOT (a.status = 'skipped' AND (a.error LIKE 'Reposted on nvoids as #%' OR a.error LIKE 'repost of #%'))${terms.map(() => ` AND ${SENT_FIELDS} LIKE ? ESCAPE '\\'`).join('')}`;
  // Body and JD only when searching (for the snippet); the plain list stays light.
  const rows = db.prepare(`SELECT a.id, a.to_email, a.resume_folder, a.match_score, a.error, a.status, a.sent_at, a.updated_at, a.delivered_as,
                                  j.title, j.recruiter_name, j.company${terms.length ? ', a.subject, a.body, j.jd_text' : ''}
                           FROM applications a JOIN jobs j ON j.id = a.job_id
                           WHERE ${where} ORDER BY COALESCE(a.sent_at, a.updated_at) DESC LIMIT 2000`).all(...terms.map(likeTerm));
  // The count is emails that actually went out. Skipped, expired, failed and queued rows stay in the list (with
  // their status) but never count as sent.
  const total = n(`SELECT COUNT(*) n FROM applications WHERE status = 'sent'`);
  const shownSent = rows.filter(r => r.status === 'sent').length;
  const told = toldPlaces();
  const list = rows.map(r => {
    const snip = terms.length ? sentSnippet(r, terms) : '';
    const st = r.status === 'sent' ? (r.delivered_as === 'draft' ? 'In your Drafts' : '') : r.status === 'failed' ? '<span class="bad">Send failed</span>' : r.status === 'expired' ? 'Expired, never sent' : r.status === 'queued' ? 'Waiting to send' : esc(r.status[0].toUpperCase() + r.status.slice(1));
    const isOpen = r.id === open;
    const detail = isOpen ? (() => { const a = getApp(r.id); return a ? `<div class="sdetail" data-for="${r.id}">${emailView(a, getJob(a.job_id))}</div>` : ''; })() : '';
    const places = told.get(String(r.to_email ?? '').toLowerCase()) ?? [];
    const loc = places.length ? `<span class="sloc" title="Location mentioned: ${esc(places.join(' · '))}">${esc(places[0])}</span>` : '';
    const sub = `<span class="s${snip ? ' clamp' : ''}">${snip || `${esc(r.recruiter_name || r.to_email)}${r.company ? ` · ${esc(r.company)}` : ''} · ${esc(r.resume_folder)}`}</span>${loc}`;
    const when = `<span class="when">${esc(shortWhen(r.sent_at ?? r.updated_at))}</span>`;
    // An email still waiting to send carries Stop and Edit right on its row, for as long as it waits. A button can't
    // sit inside a link, so this row is a box whose title is the link (⌘-click still opens it in a new tab).
    if (r.status === 'queued') return `<div class="srow${isOpen ? ' active' : ''}" data-id="${r.id}"><a class="t" href="/app/${r.id}">${esc(cleanTitle(r.title ?? ''))}</a>${when}
${sub}<span class="rst">${st}<button type="button" class="small" ${act('stopQueued', r.id, EL)} title="Take it out of the line and open it in Ready to edit">Stop and Edit</button></span></div>${detail}`;
    return `<a class="srow${isOpen ? ' active' : ''}" href="/app/${r.id}" data-id="${r.id}"><span class="t">${esc(cleanTitle(r.title ?? ''))}</span>${when}
${sub}<span class="rst">${st}</span></a>${detail}`;
  }).join('') || `<div class="empty small">${terms.length ? `No email matches “${esc(q)}”.` : 'Nothing has been sent yet.'}</div>`;
  const count = terms.length ? `${shownSent}${rows.length >= 2000 ? '+' : ''} of ${fmtN(total)} sent` : `${fmtN(total)} sent`;
  if (rowsOnly) return JSON.stringify({ list, count, stats: sendChart() });
  return `<div class="page"><div class="sent">
<h1 class="ptitle">Sent</h1>
${sendChart()}
<div class="searchrow"><label class="search">${icon('search')}<input type="search" id="st-q" value="${esc(q)}" placeholder="Search sent emails" title="Recruiter, address, company, subject, message or JD" aria-label="Search sent emails" autocomplete="off"></label><a class="btn" href="/export/applications.csv">Export CSV</a></div>
<details class="card fold listcard" id="st-card" open>
 <summary><span class="ft">${terms.length ? 'Results' : 'All sent emails'}</span><span class="fsub" id="st-count">${count}</span>${chev()}</summary>
 <div class="srows" id="st">${list}</div>
</details>
</div></div>`;
}

// ── Settings ────────────────────────────────────────────────────────────────
// No dots anywhere. A row that is fine is plain; one that needs a look says so in its description, in red (broken)
// or ochre (check this). A switch you turned off is a choice, not a problem, so it is always plain: the switch shows
// its own state, and the ones that matter (Dry run, paused sending or watching) are in the top bar or the banner.
const check = (ok, title, detail, right = '') => `<div class="row"><span class="lbl"><span>${title}</span><span class="sub${ok === true ? '' : ok === false ? ' bad' : ' warn'}">${detail}</span></span>${right}</div>`;

// Where you told recruiters you live: read from your sent Gmail twice a day (src/told.js).
function toldSettings() {
  const t = sweepStatus();
  const when = t.last ? new Date(t.last.replace(' ', 'T')).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' }).replace(',', '') : '';
  const detail = t.running ? 'Reading your sent mail now…' : t.error ? esc(t.error)
    : `${t.last ? `Last read ${esc(when)}: ${esc(t.result)}` : 'Not read yet: the first read covers all your sent mail'} · ${t.recruiters} recruiter${t.recruiters === 1 ? '' : 's'} on file${t.manual ? ` (${t.manual} typed by you)` : ''}`;
  return `<section><div class="sec">Locations mentioned</div>
 ${check(t.error ? false : true, 'Read from your sent Gmail', detail, `<button type="button" class="small" ${act('simple', '/api/told-sweep', {}, EL)}${t.running ? ' disabled' : ''}>Check Now</button>`)}
 <p class="foot" style="padding-left:0">Every day at ${esc(t.hours.join(' and '))} on this Mac's clock (or as soon as the Mac wakes), plus every 30 min for recruiters with an email waiting on you. A draft warns when the job is in a different city.</p>
 ${t.running ? '<span hidden data-reload-in="4000"></span>' : ''}
</section>`;
}

// Each recruiter's phone: the newest of their postings that has one (stored per posting when it is read).
function recruiterPhones() {
  // SQLite returns the phone from the row holding MAX(id): the newest posting with a number.
  return new Map(db.prepare(`SELECT lower(recruiter_email) addr, recruiter_phone phone, MAX(id) FROM jobs WHERE recruiter_phone != '' GROUP BY 1`).all().map(r => [r.addr, r.phone]));
}
const telHref = (p) => { const [num, ext] = p.split(' ext. '); return `tel:+1${num.replace(/\D/g, '')}${ext ? `,${ext}` : ''}`; };

// Everyone you've emailed (or told where you live), ones with a status first.
function recruiterRoster() {
  const statuses = new Map(db.prepare(`SELECT * FROM vendor_status`).all().map(s => [s.address, s]));
  const vendors = db.prepare(`SELECT lower(to_email) addr, COUNT(*) sends, MAX(sent_at) last_sent FROM applications WHERE status = 'sent' GROUP BY lower(to_email) ORDER BY last_sent DESC LIMIT 1000`).all();
  for (const a of statuses.keys()) if (!vendors.some(v => v.addr === a)) vendors.unshift({ addr: a, sends: 0, last_sent: '' });
  // Recruiters you told where you live but never emailed through Runner (replies in Gmail): listed too, at the end.
  const listed = new Set(vendors.map(v => v.addr));
  for (const a of toldPlaces().keys()) if (!listed.has(a)) vendors.push({ addr: a, sends: 0, last_sent: '' });
  vendors.sort((a, b) => Number(statuses.has(b.addr)) - Number(statuses.has(a.addr)));   // ones with a status first
  return { statuses, vendors };
}
// The recruiter list itself: hundreds of rows, so Settings loads it only when Recruiters is opened (public/settings.js).
export function recruiterList() {
  const { statuses, vendors } = recruiterRoster();
  const phones = recruiterPhones();
  const told = toldPlaces();
  const names = new Map(db.prepare(`SELECT lower(recruiter_email) addr, recruiter_name name, MAX(id) FROM jobs WHERE coalesce(recruiter_name, '') != '' GROUP BY 1`).all().map(r => [r.addr, r.name]));
  return ` ${vendors.length > 6 ? `<div class="filterbar"><input type="search" placeholder="Filter recruiters or phone numbers" aria-label="Filter recruiters" data-filter="#vt > a" style="width:100%"></div>` : ''}
 <div class="vgrid" id="vt"><div class="vhead"><span>Recruiter</span><span>Location mentioned</span><span>Phone</span><span></span></div>${vendors.map(v => { const s = statuses.get(v.addr); 
   const places = told.get(v.addr) ?? [];
   const name = names.get(v.addr) ?? '', ph = phones.get(v.addr);
   return `<a class="vrow" href="${recruiterHref(v.addr)}"><span class="vwho"><span class="vname">${esc(name || v.addr)}${s ? ` <span class="pill">${esc(VENDOR_STATUSES[s.status])}</span>` : ''}</span>${name ? `<span class="vaddr">${esc(v.addr)}</span>` : ''}</span><span class="vloc${places.length ? '' : ' none'}" title="${places.length ? `Location mentioned: ${esc(places.join(' · '))}` : 'No location mentioned yet'}">${places.length ? places.map(p => `<span>${esc(p)}</span>`).join('') : '–'}</span><span class="vphone${ph ? '' : ' none'}">${ph ? `${esc(ph)}<span hidden>${ph.replace(/\D/g, '')}</span>` : '–'}</span>${icon('right', 'vchev')}</a>`; }).join('') || '<p class="muted">No recruiters yet. They appear after your first send.</p>'}</div>`;
}

function recruiters() {
  const folders = listResumeFiles();
  const locks = db.prepare(`SELECT * FROM vendor_locks ORDER BY domain, local`).all();
  const { statuses, vendors } = recruiterRoster();
  const black = db.prepare(`SELECT * FROM vendor_blacklist ORDER BY term`).all();
  const withStatus = [...statuses.values()];
  const tally = Object.entries(VENDOR_STATUSES).map(([k, v]) => [v, withStatus.filter(s => s.status === k).length]).filter(([, c]) => c);
  const audit = db.prepare(`SELECT * FROM audit ORDER BY id DESC LIMIT 100`).all();
  return `<section><details class="fold-sec" id="recruiters"><summary class="sec">Recruiters <span class="aside">${tally.length ? tally.map(([v, c]) => `${v} ${c}`).join(' · ') : `${vendors.length} emailed`}</span>${icon('down', 'chev')}</summary>
 <div data-src="/settings/recruiters"><p class="muted">Loading…</p></div>
 </details>
</section>
<section><div class="sec">Resume locks <span class="aside">${locks.length}</span></div>
 ${locks.map(l => `<div class="row">${icon('lock')}<span class="lbl"><span>${esc(lockLabel(l))}</span><span class="sub">${esc(l.resume_folder)}${l.reason ? ` · ${esc(l.reason)}` : ''}</span></span><button type="button" class="small" ${act('simple', `/api/locks/${l.id}/delete`, {}, EL, 'Remove this lock?')}>Remove</button></div>`).join('')}
 <details id="lock-fold"><summary class="row" style="cursor:pointer;list-style:none"><span class="link">Add a lock…</span></summary><div id="lockform" class="fields" style="grid-template-columns:76px minmax(0,1fr)">
  <label>Domain</label><input type="text" name="domain" placeholder="company.com">
  <label>Recruiter</label><input type="text" name="local" placeholder="Optional, the part before @">
  <label>Resume</label><span class="popup"><select name="resume_folder" aria-label="Resume">${folders.map(f => `<option value="${esc(f.folder)}">${esc(f.name)}</option>`).join('')}</select></span>
  <label>Reason</label><input type="text" name="reason" placeholder="Submitted me to Acme">
  <span></span><div class="withbtn"><span class="sub" style="flex:1">A lock beats matching. Under ${config.minMatchScore}% fit, the email is held.</span><button type="button" class="primary small" ${act('addLock', EL)}>Add Lock</button></div>
 </div></details>
</section>
<section><div class="sec">Blocked <span class="aside">${black.length}</span></div>
 ${black.map(b => `<div class="row">${icon('block')}<span class="lbl"><span>${esc(b.term)}</span></span><button type="button" class="small" ${act('blrm', b.id)}>Unblock</button></div>`).join('')}
 <div class="row"><input type="text" id="bl-term" placeholder="Domain, address or company name" style="flex:1"><button type="button" class="small" ${act('bladd', EL)}>Block</button></div>
 <p class="foot" style="padding-left:0">An address blocks one person; a domain blocks everyone there. Blocked recruiters are never emailed or CC'd by any route.</p>
 <details><summary class="sec" style="cursor:pointer">Change history <span class="aside">${audit.length}</span></summary>${audit.map(r => `<div class="audit">${esc(r.ts)} · ${esc(r.action)} · ${esc(String(r.detail).slice(0, 140))}</div>`).join('') || '<p class="muted">None.</p>'}</details>
</section>`;
}

function updatesSection() {
  const u = updateStatus();
  const when = u.checked_at ? ` · checked ${esc(shortWhen(u.checked_at))}` : '';
  const detail = {
    current: 'You have the latest version.', available: `${u.behind} new change${u.behind === 1 ? '' : 's'}${u.latest ? `, latest: “${esc(u.latest)}”` : ''}.`,
    unknown: 'Not checked yet.',
  }[u.state] ?? esc(u.note ?? '');
  const btn = u.state === 'available'
    ? `<button type="button" class="small primary" ${act('simple', '/api/update', {}, EL, 'Update Runner now? It restarts by itself in a few seconds.')}>Update</button>`
    : `<button type="button" class="small" ${act('simple', '/api/update-check', {}, EL)}>Check Now</button>`;
  return `<section id="updates"><div class="sec">Updates</div>
 ${check(u.state === 'available' || u.state === 'blocked' ? null : u.state === 'error' ? false : true, 'Runner', `${detail}${when}`, btn)}
</section>`;
}

export function settingsPage() {
  const c = counts(), q = c.q;
  const watcherPaused = getState('watcher_paused', '0') === '1';
  const lastPoll = getState('last_poll_at', ''), pollOk = getState('last_poll_ok', '1') === '1';
  const pollAgeMin = lastPoll ? Math.round((Date.now() - Date.parse(lastPoll.replace(' ', 'T'))) / 60000) : null;
  // Refresh listings covers both sources at once, so "last refreshed" is whichever of the two ran more recently
  // (also true when the background watchers did it, not just the button).
  const lastDicePoll = config.diceWatch ? getState('dice_last_poll_at', '') : '';
  const lastRefresh = [lastPoll, lastDicePoll].filter(Boolean).sort().at(-1) ?? '';
  const refreshAgeMin = lastRefresh ? Math.round((Date.now() - Date.parse(lastRefresh.replace(' ', 'T'))) / 60000) : null;
  const resumes = listResumeFiles();
  const errors24 = n(`SELECT COUNT(*) n FROM events WHERE level = 'error' AND ts >= datetime('now','localtime','-1 day')`);
  const stuck = n(`SELECT COUNT(*) n FROM applications WHERE status = 'sending'`);
  const t0 = ymd(new Date());
  const today = {
    scraped: n(`SELECT COUNT(*) n FROM jobs WHERE scraped_at >= ? AND source IS NOT 'manual'`, t0),
    drafted: n(`SELECT COUNT(*) n FROM applications WHERE created_at >= ?`, t0),
    skipped: n(`SELECT COUNT(*) n FROM applications WHERE status = 'skipped' AND updated_at >= ?`, t0),
    expired: n(`SELECT COUNT(*) n FROM applications WHERE status = 'expired' AND updated_at >= ?`, t0),
  };
  let dbSize = '';
  try { dbSize = `${(statSync(DB_PATH).size / 1e6).toFixed(1)} MB`; } catch { /* unknown */ }
  const b = breakerState();
  // One line covers health: schedule + last check, and (only when something's actually wrong) why — the
  // circuit breaker's own state and a layout change nvoids made. Nothing to show here when all is well.
  const watchDetail = watcherPaused ? 'Paused: no new postings are read.'
    : !lastPoll ? 'Never checked.'
    : `Every ${config.pollSeconds}s · last check ${esc(lastPoll.slice(11, 16))} (${pollAgeMin} min ago)`
      + (pollOk ? '' : b.until > Date.now() ? `, failed — backing off after ${b.failures} failed check(s), retrying ${new Date(b.until).toLocaleTimeString()}` : `, failed (${b.failures || 1} in a row)`)
      + (getState('nvoids_layout', '') === 'old' ? ' · nvoids is on its old page layout, handled' : '');
  return `<h1 class="ptitle narrow">Settings</h1>
<div class="settings">
<section><div class="sec">Quick actions</div>
 <div class="row"><span class="lbl"><span>Refresh listings</span><span class="sub">Checks nvoids and Dice for new postings right away. ${lastRefresh ? `Last refreshed ${shortWhen(lastRefresh)} (${refreshAgeMin} min ago).` : 'Never refreshed.'} <span id="scan-msg" class="scan-msg" role="status"></span></span></span><button type="button" class="small" data-scan ${act('refreshListings', EL)}>${twoLabel('Refresh', 'Refreshing…')}</button></div>
 <div class="row"><span class="lbl"><span>Sync resumes</span><span class="sub">Re-reads your resume folder, re-matches everything in Ready, and re-scores every Apply on Dice / Low resume fit posting. Emails you edited keep their text.</span></span><button type="button" class="small" data-sync ${act('syncResumes', EL)}>${twoLabel('Sync Resumes', 'Syncing…')}</button></div>
 <div class="row"><span class="lbl"><span>Notify me about new jobs</span><span class="sub" id="notify-msg">A notification when new drafts are ready, while Runner is open in this browser (on a phone: added to the Home Screen).</span></span><label class="switch"><input type="checkbox" id="notify-on" aria-label="Notify me about new jobs"><span></span></label></div>
 <div class="row"><span class="lbl"><span>Single-key shortcuts</span><span class="sub">a approves, s skips, n starts a new email, j / k move… Turn off if a stray key press worries you; ⌘K and Esc still work.</span></span><label class="switch"><input type="checkbox" id="keys-on" checked aria-label="Single-key shortcuts"><span></span></label></div>
 <div class="row"><span class="lbl"><span>Appearance</span><span class="sub">Stays as you set it.</span></span><div class="seg" role="radiogroup" aria-label="Appearance"><span class="seg-thumb" aria-hidden="true"></span><button type="button" role="radio" data-theme-set="light" aria-checked="false">Light</button><button type="button" role="radio" data-theme-set="dark" aria-checked="false">Dark</button></div></div>
</section>
<section><div class="sec">Sending</div>
 ${check(true, 'Send approved emails', q.paused ? 'Paused: approved emails wait in the queue.' : 'One at a time, paced like a person.', toggle(!q.paused, '/api/pause-sending', true, 'Send approved emails'))}
 ${check(emailConfigured(), esc(config.mail.name), emailConfigured() ? `${esc(config.gmailUser)} <span id="vmsg"></span>` : 'Not set up: open /setup', emailConfigured() ? `<button type="button" class="small" ${act('verify', EL)}>Test Login</button>` : '')}
 ${check(true, 'Drafts mode', deliveryMode() === 'drafts' ? `On: approved emails are saved to your ${esc(config.mail.name)} Drafts for you to send yourself.` : 'Off: approved emails are sent for you.', toggle(deliveryMode() === 'drafts', '/api/delivery-mode', false, 'Drafts mode'))}
 ${check(true, 'Dry run', q.dryRun ? 'On: approved emails go through every step, but nothing is really sent.' : 'Off: emails really go out.', toggle(q.dryRun, '/api/dry-run', false, 'Dry run'))}
 ${check(!stuck, 'Stuck sends', stuck ? `${stuck} email(s) stuck in “sending”` : 'None')}
 ${check(true, 'Daily cap', `${q.dailyCapSentToday} of ${q.cap} today`)}
 ${check(true, 'Test email', 'A sample with a real resume, to your own address.', `<button type="button" class="small" ${act('testSend', EL)}>Send Test…</button>`)}
 <div class="sec">Cc on every email</div>
 <div class="row" style="align-items:flex-start"><span class="chipfield" id="cc-field">${getCcEmails().map(e => `<span class="chip" data-cc="${esc(e)}">${esc(e)}<button type="button" class="chip-x" data-cc-remove aria-label="Remove ${esc(e)}">${icon('close')}</button></span>`).join('')}<input type="text" id="cc-add" placeholder="${getCcEmails().length ? 'Add another\u2026' : 'name@example.com'}" aria-label="Add a Cc email" autocomplete="off"></span></div>
 <p class="foot" style="padding-left:0"><span id="cc-msg">Press Return after each address. Overrides CC_EMAILS in .env.</span></p>
</section>
<section id="watcher"><div class="sec">Watcher</div>
 ${check(watcherPaused ? true : pollAgeMin !== null && pollAgeMin < 10 && pollOk, 'Watch nvoids', watchDetail, toggle(!watcherPaused, '/api/pause-watcher', true, 'Watch nvoids'))}
</section>
${toldSettings()}
${updatesSection()}
<section><details class="fold-sec" id="lanes"><summary class="sec">Which resume for which jobs<span class="aside">${resumes.length}</span>${icon('down', 'chev')}</summary>
 <p class="foot" style="padding-left:0">Words that, when they appear in a job title, point to that resume. Runner still checks every resume’s skills against the job; these settle close calls. Separate with commas.</p>
 ${resumes.length ? resumes.map(r => `<div class="row lane"><span class="lbl"><span>${esc(r.name)}</span><input type="text" data-lane="${esc(r.folder)}" value="${esc(laneFor(r.folder).join(', '))}" placeholder="e.g. ml engineer, mlops, applied ml" aria-label="Title words for ${esc(r.name)}"><span class="sub" data-lane-msg="${esc(r.folder)}"></span></span><button type="button" class="small" ${act('saveLane', r.folder, EL)}>Save</button></div>`).join('') : '<p class="foot" style="padding-left:0">No resumes found yet.</p>'}
</details></section>
${recruiters()}
<section><div class="sec">Data</div>
 ${check(resumes.length > 0, 'Resumes', resumes.length ? `${resumes.length}: ${resumes.map(r => esc(r.name)).join(', ')}` : `None found in ${esc(config.resumesDir)}`)}
 ${check(true, 'Resume lanes', existsSync(join(ROOT, 'resume-lanes.json')) ? 'resume-lanes.json (yours)' : 'resume-lanes.example.json (copy it to resume-lanes.json to tune it)')}
 ${check(errors24 ? null : true, 'Errors in the last 24 hours', `${errors24}`, '<a class="btn small" href="/logs?level=error">Log</a>')}
 ${check(true, 'Postings', `Today: ${today.scraped} read · ${today.drafted} drafted · ${today.skipped} skipped${today.expired ? ` · ${today.expired} expired` : ''}`, '<a class="btn small" href="/scraped">Open</a>')}
 ${check(true, 'Database', `${dbSize} · ${n('SELECT COUNT(*) n FROM jobs')} postings · ${n('SELECT COUNT(*) n FROM applications')} emails`)}
 ${check(existsSync(HISTORY_PATH), 'Sent_History.md', existsSync(HISTORY_PATH) ? esc(HISTORY_PATH) : 'Not created yet', '<a class="btn small" href="/history">Open</a>')}
 <div class="row"><span class="lbl"><span>Export (CSV)</span><span class="chips exports"><a href="/export/applications.csv">Emails</a><a href="/export/jobs.csv">Postings</a><a href="/export/events.csv">Log</a><a href="/export/locks.csv">Locks</a><a href="/export/vendors.csv">Recruiter statuses</a></span></span></div>
</section>
</div>`;
}

// ── Log, Postings, Search, History ─────────────────────────────────────────
const ptitle = (title, right = '') => `<div class="filterbar"><h1 class="ptitle">${title}</h1>${right}</div>`;
const eventRow = (e, i = -1) => `<div class="row"${i > 0 && i % 300 === 0 ? ` id="at-${i}"` : ''}><span class="lbl"><span${e.level === 'error' ? ' class="bad"' : e.level === 'warn' ? ' class="warn"' : ''}>${esc(e.message)}</span><span class="sub">${esc(e.ts)} · ${esc(e.type)}${e.job_id ? ` · #${e.job_id}` : ''}</span></span></div>`;

// Long lists come a page at a time: the newest `step` rows, and Show Older adds the next page, landing on the first
// row that's new (#at-N), so the page stays fast however much has piled up.
const pageSize = (v, step, cap) => Math.min(cap, Math.max(step, Math.round(Number(v) / step) * step || step));
const showOlder = (href, shown, step, noun) => `<p class="more"><a class="btn small" href="${esc(href)}#at-${shown}">Show ${step} older ${noun}</a></p>`;
const rowsCard = (id, rows, empty) => `<div class="card rows"${id ? ` id="${id}"` : ''}>${rows || `<p class="muted">${empty}</p>`}</div>`;

export function logsPage({ limit = 0, level = '', rowsOnly = false } = {}) {
  const STEP = 300, max = pageSize(limit, STEP, 6000);
  const lvl = level === 'warn' || level === 'error' ? level : '';
  const rows = lvl
    ? db.prepare(`SELECT * FROM events WHERE level = ? ORDER BY id DESC LIMIT ?`).all(lvl, max + 1)
    : db.prepare(`SELECT * FROM events ORDER BY id DESC LIMIT ?`).all(max + 1);
  const more = rows.length > max; if (more) rows.pop();
  // All / Warnings / Errors: a routine check only logs when something happened, but a quiet day's "All" view
  // can still be mostly info noise (sent/skipped/etc.), so the two levels that actually need attention get
  // their own one-tap view instead of making you hunt through everything for them.
  const tab = (q, label, active) => `<a href="/logs${q}"${active ? ' class="on"' : ''}>${label}</a>`;
  const tabs = `<div class="chips lvltabs">${tab('', 'All', !lvl)}${tab('?level=warn', 'Warnings', lvl === 'warn')}${tab('?level=error', 'Errors', lvl === 'error')}</div>`;
  // The rows card + its "Show older" link are wrapped together (#lg-wrap) so a tab switch can swap both at once:
  // clicking All/Warnings/Errors is a filter change, not a new page, so it replaces this wrap and the URL in place
  // (history.replaceState in logs.js) instead of pushing a new history entry — Back then skips straight past the
  // tab you were just on, to whatever page you were on before you opened the Log at all.
  const body = rowsCard('lg', rows.map((e, i) => eventRow(e, i)).join(''), lvl ? `No ${lvl === 'error' ? 'errors' : 'warnings'} logged.` : 'Nothing logged yet.')
    + (more ? showOlder(`/logs?limit=${max + STEP}${lvl ? `&level=${lvl}` : ''}`, max, STEP, 'entries') : '');
  if (rowsOnly) return JSON.stringify({ body });
  return ptitle('Log', `<input type="search" class="grow" placeholder="Filter the entries shown" aria-label="Filter the log" data-filter="#lg > .row"><a class="btn small" href="/export/events.csv">Export</a>`)
    + tabs
    + `<div id="lg-wrap">${body}</div>`;
}

// Boards: pre-filtered job-board searches, one link per role, opened in Firefox by the server (see /api/open-board).
// Links only: nothing is fetched from the boards.
const diceUrl = (q) => diceSearchUrl(q);
// Insight Global has no date filter and its keyword search is loose (multi-word terms match any "engineer"),
// so: single terms, Contract only, newest first. Today's posts sit at the top.
const igUrl = (slug) => `https://insightglobal.com/jobs/search/all/${slug}?${new URLSearchParams({ jobTypes: 'Contract', sortBy: 'mostRecent', page: '1', size: '50' })}`;
// Indeed: last 24 hours, Contract job type, newest first. Quotes keep multi-word terms together.
const indeedUrl = (q) => `https://www.indeed.com/jobs?${new URLSearchParams({ q, l: 'United States', fromage: '1', sort: 'date', sc: '0kf:jt(contract);' })}`;
// Monster: today only, United States (otherwise it guesses a city and searches 30 miles around it). No contract filter.
const monsterUrl = (q) => `https://www.monster.com/jobs/search?${new URLSearchParams({ q, where: 'United States', page: '1', recency: 'today' })}`;
const BOARD_TERMS = [['Machine Learning Engineer', '"machine learning engineer"'], ['AI Engineer', '"AI engineer"'], ['LLM', 'LLM'], ['Generative AI', '"generative AI"'], ['MLOps', 'MLOps']];
const BOARDS = [
  { name: 'Dice', sub: 'Posted today · Third Party',
    foot: 'Machine Learning Engineer also covers AI/ML Engineer and ML Engineer (Dice returns the same jobs). Most Third Party posts are Easy Apply, so Apply happens on Dice; postings that link out show “Apply on company site” there.',
    // One link per search Runner reads (src/dice.js).
    searches: DICE_SEARCHES.map(([label, q]) => [label, diceUrl(q)]),
  },
  { name: 'InsightGlobal', sub: 'Contract · newest first (no date filter)',
    foot: 'No date filter on Insight Global: stop at the first post that isn’t today. Includes INTL / India / LATAM roles. Apply goes to Insight Global’s own form.',
    searches: [
      ['Machine Learning', igUrl('machine-learning')],
      ['LLM', igUrl('llm')],
      ['Generative AI', igUrl('generative-ai')],
      ['MLOps', igUrl('mlops')],
    ] },
  { name: 'Indeed', sub: 'Last 24 hours · Contract · newest first',
    foot: 'Indeed may ask you to verify you’re human first. No Third Party filter, so direct-client contracts show too; many posts repeat Dice and staffing-firm listings.',
    searches: BOARD_TERMS.map(([label, q]) => [label, indeedUrl(q)]) },
  { name: 'Monster', sub: 'Today · United States',
    foot: 'Monster has no contract filter, so full-time roles are mixed in. Apply is either Monster’s Instant Apply or the company’s site.',
    searches: BOARD_TERMS.map(([label, q]) => [label, monsterUrl(q)]) },
];
const BOARD_LINKS = BOARDS.flatMap(b => b.searches.map(([, url]) => url));
// The server opens a link by its place in this list, so a request can only ever open one of these searches.
export const boardLink = (i) => Number.isInteger(i) && BOARD_LINKS[i] ? BOARD_LINKS[i] : null;

// Apply on Dice: Dice jobs Runner read and matched that have no recruiter email (those go to the Queue as emails).
// Each row: the job, the resume to attach, and Open / Applied / Skip. Newest first, up to 3 days old.
// done: 'applied' (Undo) or 'skipped' (Restore): a finished row, with its one way back.
function diceRow(j, done = false) {
  const best = JSON.parse(j.ranking_json ?? '[]')[0];
  const when = postedWhen(j);
  const meta = [j.company, j.location_jd || j.location_listed, when, j.apply_kind === 'easy' ? 'Easy Apply' : 'Apply on company site'].filter(Boolean).map(esc).join(' · ');
  const resume = best ? `<span class="dj-fit"><button type="button" class="small ghost" title="Show this resume in Finder" ${act('simple', `/api/dice/${j.id}/resume`, {}, EL)}>${esc(best.folder)}</button><span class="sub">${best.score}% match</span></span>` : '';
  const actions = done
    ? `<button type="button" class="small ghost" title="${done === 'skipped' ? 'Put it back in Apply on Dice' : 'Not applied after all: back in Apply on Dice'}" ${act('simple', `/api/dice/${j.id}/undo`, {}, EL)}>${done === 'skipped' ? 'Restore' : 'Undo'}</button>`
    : `<button type="button" class="small" ${act('simple', `/api/dice/${j.id}/skip`, {}, EL)}>Skip</button><button type="button" class="small primary" ${act('simple', `/api/dice/${j.id}/applied`, {}, EL)}>Applied</button>`;
  return `<div class="row dj"><span class="lbl"><a href="${esc(j.url)}" target="_blank" rel="noopener noreferrer" ${act('openDice', '@event', j.id)} title="Opens in Firefox (⌘-click: default browser)">${esc(cleanTitle(j.title))}</a><span class="sub">${meta}</span></span>${done ? '' : resume}<span class="dj-act">${actions}</span></div>`;
}
function diceSection() {
  if (!config.diceWatch) return '';
  const { rows, applied, skipped } = diceApplyList();
  const last = getState('dice_last_poll_at');
  const sub = last ? `Checked ${esc(last.slice(11, 16))} · jobs with a recruiter email go to the Queue instead` : 'First check runs a minute after Runner starts';
  return `<section class="card dice" aria-labelledby="dice-h"><header><h2 id="dice-h">Apply on Dice</h2><span class="sub">${sub}</span></header>`
    + (rows.length ? rows.map(j => diceRow(j)).join('') : '<p class="muted">Nothing to apply to right now.</p>')
    + (applied.length ? `<details class="dj-done"><summary class="sub">Applied today (${applied.length})</summary>${applied.map(j => diceRow(j, 'applied')).join('')}</details>` : '')
    + (skipped.length ? `<details class="dj-done"><summary class="sub">Skipped (${skipped.length})</summary>${skipped.map(j => diceRow(j, 'skipped')).join('')}</details>` : '')
    + '</section>';
}

export function boardsPage() {
  let i = 0;
  return '<h1 class="ptitle">Boards</h1>' + diceSection() + '<p class="lede">Today’s searches on each board. Opens in Firefox; ⌘-click opens your default browser.</p>'
    + '<div class="boards">' + BOARDS.map(b => `<section class="board card" aria-labelledby="bd-${i}"><header><h2 id="bd-${i}">${esc(b.name)}</h2><span class="sub">${esc(b.sub)}</span></header>`
      + b.searches.map(([label, url, note]) => `<a class="row" href="${esc(url)}" target="_blank" rel="noopener noreferrer" ${act('openBoard', '@event', i++)} title="Opens in Firefox (⌘-click: default browser)"><span class="lbl"><span>${esc(label)}</span>${note ? `<span class="sub">${esc(note)}</span>` : ''}</span>${icon('external')}</a>`).join('')
      + `<p class="foot">${esc(b.foot)}</p></section>`).join('') + '</div>';
}

// The file grows with every send (it's megabytes by now), so the page shows the newest entries, newest first, and the
// whole file is a download away.
export function historyPage({ limit = 0 } = {}) {
  const STEP = 30, max = pageSize(limit, STEP, 3000);
  const text = existsSync(HISTORY_PATH) ? readFileSync(HISTORY_PATH, 'utf8') : '';
  const entries = text.split(/\n(?=## )/).slice(1).reverse();   // the first piece is the file's header
  const shown = entries.slice(0, max);
  return ptitle('Sent history', `<a class="btn small" href="/history/raw" download>Download Sent_History.md</a>`)
    + `<p class="lede">${entries.length ? `Newest ${fmtN(shown.length)} of ${fmtN(entries.length)} entries · ` : ''}${esc(HISTORY_PATH)}</p>`
    + (shown.length ? shown.map((e, i) => `<section class="card hist"${i > 0 && i % STEP === 0 ? ` id="at-${i}"` : ''}><pre>${esc(e.trim())}</pre></section>`).join('') : rowsCard('', '', 'Nothing sent yet.'))
    + (entries.length > max ? showOlder(`/history?limit=${max + STEP}`, max, STEP, 'entries') : '');
}

// Postings: every posting the bot has read, with what it decided.
const SCRAPE_GROUPS = {
  drafted: ['In Queue or sent', ['pending_approval', 'queued', 'sent', 'held', 'sending', 'failed', 'expired', 'approved']],
  dice: ['Apply on Dice', ['dice_apply', 'applied_site']], filtered: ['Filtered out', ['filtered_out']], low: ['Low resume fit', ['low_match']], noemail: ['No email', ['no_email']],
  skipped: ['Skipped by you', ['skipped']], error: ['Errors', ['error', 'no_resume']], waiting: ['Not read yet', ['new']],
};
export function scrapedPage({ show = '', day = 'today', q = '', limit = 0 } = {}) {
  const STEP = 200, max = pageSize(limit, STEP, 5000);
  const dayWhere = day === 'all' ? '1' : day === 'hour' ? `scraped_at >= datetime('now','localtime','-1 hour')` : `scraped_at >= date('now','localtime')`;
  // One pass over the day's postings for every chip count.
  const byStatus = db.prepare(`SELECT source = 'manual' manual, status, COUNT(*) n FROM jobs WHERE ${dayWhere} GROUP BY 1, 2`).all();
  const sum = (f) => byStatus.filter(f).reduce((a, r) => a + r.n, 0);
  const manualCount = sum(r => r.manual), total = sum(r => !r.manual);
  const terms = String(q).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  const statusSql = SCRAPE_GROUPS[show] ? `status IN (${SCRAPE_GROUPS[show][1].map(s => `'${s}'`).join(',')})` : '1';
  const where = [show === 'manual' ? `source = 'manual' AND ${dayWhere}` : `source IS NOT 'manual' AND ${dayWhere}`, show === 'manual' ? '1' : statusSql,
    ...terms.map(() => `lower(coalesce(title,'') || ' ' || coalesce(company,'') || ' ' || coalesce(recruiter_email,'') || ' ' || coalesce(recruiter_name,'') || ' ' || coalesce(location_jd, location_listed, '') || ' ' || coalesce(status_reason,'') || ' ' || id) LIKE ? ESCAPE '\\'`)].join(' AND ');
  // Only the columns the list shows; the JD text is most of each row's size.
  const rows = db.prepare(`SELECT j.*, a.id app_id, a.status app_status, a.resume_folder, a.match_score app_match_score, a.ranking_json app_ranking_json
                           FROM (SELECT id, source, url, title, company, posted_raw, posted_utc, location_jd, location_listed, recruiter_email, status, status_reason, match_score, ranking_json
                                 FROM jobs WHERE ${where} ORDER BY id DESC LIMIT ?) j LEFT JOIN applications a ON a.job_id = j.id
                           ORDER BY j.id DESC`).all(...terms.map(likeTerm), max + 1);
  const more = rows.length > max; if (more) rows.pop();
  const url = (o) => '/scraped?' + new URLSearchParams({ show, day, q, ...o }).toString();
  const chip = (on, href, label) => `<a href="${esc(href)}"${on ? ' class="on" aria-current="true"' : ''}>${label}</a>`;
  const open = (r) => !r.app_id ? '' : ['draft', 'held', 'failed', 'queued'].includes(r.app_status) ? `<a href="/?open=${r.app_id}">Open in Queue</a>` : `<a href="/sent?open=${r.app_id}">View Email</a>`;
  return ptitle('Postings', '<a class="btn small" href="/export/jobs.csv">Export</a>')
    + `<div class="filterbar"><form method="get" action="/scraped" class="grow"><input type="hidden" name="show" value="${esc(show)}"><input type="hidden" name="day" value="${esc(day)}"><input type="search" name="q" value="${esc(q)}" placeholder="Filter postings" aria-label="Filter postings"></form>
  <div class="chips" role="group" aria-label="When">${chip(day === 'hour', url({ day: 'hour' }), 'Last hour')}${chip(day === 'today', url({ day: 'today' }), 'Today')}${chip(day === 'all', url({ day: 'all' }), 'All time')}</div></div>`
    + `<div class="filterbar chips" role="group" aria-label="Show">${chip(!show, url({ show: '' }), `All <b>${total}</b>`)}${Object.entries(SCRAPE_GROUPS).map(([k, [label, sts]]) => chip(show === k, url({ show: k }), `${label} <b>${sum(r => !r.manual && sts.includes(r.status))}</b>`)).join('')}${chip(show === 'manual', url({ show: 'manual' }), `Manual <b>${manualCount}</b>`)}</div>`
    + rowsCard('', rows.map((r, i) => {
      const ranking = JSON.parse(r.app_ranking_json ?? r.ranking_json ?? '[]');
      const sel = ranking.find(x => x.folder === r.resume_folder) ?? ranking[0];
      const score = r.app_match_score ?? r.match_score;
      const missing = r.status === 'low_match' && sel?.missing?.length ? ` · missing ${sel.missing.slice(0, 10).map(esc).join(', ')}${sel.missing.length > 10 ? '…' : ''}` : '';
      const action = `${open(r)}${r.status === 'low_match' ? ` <button type="button" class="small" ${act('applyAnyway', r.id, EL)} title="Add it to Ready with your best resume, whatever the match. It still waits for you to approve.">${twoLabel('Apply Anyway', 'Adding…')}</button>` : ''}`;
      return `<div class="row"${i > 0 && i % STEP === 0 ? ` id="at-${i}"` : ''}><span class="lbl"><span class="one ttl">${postingLink(r)}</span>
       <span class="sub one">#${r.id} · ${esc(postedWhen(r).replace(/^posted /, ''))}${r.company ? ' · ' + esc(r.company) : ''}${(r.location_jd || r.location_listed) ? ' · ' + esc(r.location_jd || r.location_listed) : ''}${r.recruiter_email ? ' · ' + esc(r.recruiter_email) : ''}</span>
       <span class="sub one">${esc(POSTING_STATUS[r.status] ?? r.status.replace(/_/g, ' '))}${r.status_reason ? ` · ${esc(r.status_reason)}` : ''}${missing}</span></span>
       ${score != null ? `<span class="val">${score}%</span>` : ''}${action ? `<span class="nw">${action}</span>` : ''}</div>`;
    }).join(''), 'Nothing here for this filter.')
    + (more ? showOlder(url({ limit: max + STEP }), max, STEP, 'postings') : '');
}

// Search: job/manual numbers, titles, recruiter names and emails, companies, phone numbers (digits only, so
// "212-555-0123" = "(212) 555 0123"), the JD, subjects and bodies, vendor locks and the log. Exact phrase first,
// then every word anywhere.
// What became of a posting, in the Queue's words (Postings page).
const POSTING_STATUS = { new: 'not read yet', filtered_out: 'skipped by your filters', low_match: 'low match, not added', no_email: 'no recruiter email', no_resume: 'no resume found',
  pending_approval: 'in Ready', queued: 'approved, in Queued', held: 'in Needs attention', sending: 'sending', sent: 'sent', skipped: 'skipped', failed: 'send failed', expired: 'expired, never sent', error: 'error' };
const SEARCH_STATUS = { draft: 'in Ready', queued: 'in Queued', sending: 'sending', sent: 'sent', held: 'in Needs attention', failed: 'send failed', skipped: 'skipped', expired: 'expired (never sent)' };
export function searchPage(qRaw) {
  const q = String(qRaw ?? '').trim().slice(0, 200);
  if (!q) return ptitle('Search') + rowsCard('', '', 'Press ⌘K and type an email, name, phone number, company, job title or job number.');
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  const digits = q.replace(/\D/g, '');
  const isPhone = digits.length >= 6 && /^[\d\s()+.-]+$/.test(q);
  const fields = `lower(coalesce(j.title,'') || ' ' || coalesce(j.recruiter_email,'') || ' ' || coalesce(j.recruiter_name,'') || ' ' ||
                  coalesce(j.company,'') || ' ' || coalesce(j.location_jd,'') || ' ' || coalesce(j.location_listed,'') || ' ' ||
                  coalesce(j.ref_id,'') || ' ' || coalesce(a.to_email,'') || ' ' || coalesce(a.subject,'') || ' ' || coalesce(a.body,'') || ' ' ||
                  coalesce(j.jd_text,''))`;
  const SELECT = `SELECT j.*, a.id app_id, a.status app_status, a.resume_folder, a.match_score, a.sent_at, a.to_email FROM jobs j LEFT JOIN applications a ON a.job_id = j.id`;
  let jobRows, matchMode = '';
  if (/^\d+$/.test(q) && !isPhone) jobRows = db.prepare(`${SELECT} WHERE j.id = ? OR j.ref_id = ? LIMIT 1`).all(Number(q), q);
  else if (isPhone) {
    jobRows = db.prepare(`${SELECT} WHERE j.jd_text LIKE ? ESCAPE '\\' ORDER BY j.id DESC LIMIT 2000`).all(likeTerm(digits.slice(-4)))
      .filter(j => String(j.jd_text ?? '').replace(/\D/g, '').includes(digits.slice(-10)));
  } else {
    const find = (list) => db.prepare(`${SELECT} WHERE ${list.map(() => `${fields} LIKE ? ESCAPE '\\'`).join(' AND ')} ORDER BY j.id DESC LIMIT 300`).all(...list.map(likeTerm));
    jobRows = terms.length > 1 ? find([q.toLowerCase().replace(/\s+/g, ' ')]) : [];
    if (jobRows.length) matchMode = 'exact phrase'; else jobRows = find(terms);
  }
  const locks = isPhone ? [] : db.prepare(`SELECT * FROM vendor_locks WHERE ${terms.map(() => `lower(domain || ' ' || local || ' ' || coalesce(reason,'')) LIKE ? ESCAPE '\\'`).join(' AND ')}`).all(...terms.map(likeTerm));
  const evTerms = isPhone ? [digits] : terms;
  const events = db.prepare(`SELECT * FROM events WHERE ${evTerms.map(() => `lower(message) LIKE ? ESCAPE '\\'`).join(' AND ')} ORDER BY id DESC LIMIT 50`).all(...evTerms.map(likeTerm));
  const snippet = (j) => {
    const text = String(j.jd_text ?? ''); const needle = isPhone ? null : terms.find(t => text.toLowerCase().includes(t));
    if (!needle) return '';
    const at = text.toLowerCase().indexOf(needle), from = Math.max(0, at - 60), to = Math.min(text.length, at + needle.length + 60);
    return `<span class="sub clamp">${from ? '…' : ''}${esc(text.slice(from, to).replace(/\s+/g, ' ').trim())}${to < text.length ? '…' : ''}</span>`;
  };
  const link = (j) => !j.app_id ? (j.source === 'manual' ? '' : `<a href="${esc(j.url)}" target="_blank" rel="noopener">Posting</a>`)
    : ['draft', 'held', 'failed', 'queued'].includes(j.app_status) ? `<a href="/?open=${j.app_id}">Open in Queue</a>` : `<a href="/sent?open=${j.app_id}">View Email</a>`;
  const how = isPhone ? 'phone number, any format' : matchMode || (terms.length > 1 ? 'all words' : '');
  const plus = (k, cap) => `${k}${k >= cap ? '+' : ''}`;
  const told = jobRows.length ? toldPlaces() : null;
  return ptitle('Search', `<span class="muted">Results for <b>${esc(q)}</b>${how ? ` (${how})` : ''}</span>`)
    + (jobRows.length ? `<section class="card rows"><div class="sec">Jobs and emails <span class="aside">${plus(jobRows.length, 300)}</span></div>` + jobRows.map(j => {
      const who = [j.recruiter_name, j.to_email || j.recruiter_email, j.company].filter(Boolean).map(esc).join(' · ');
      const status = `${esc(SEARCH_STATUS[j.app_status] ?? String(j.status ?? '').replace(/_/g, ' '))}${j.sent_at ? ` · sent ${esc(j.sent_at)}` : ''}${j.resume_folder ? ` · ${esc(j.resume_folder)} (${j.match_score ?? '?'}%)` : ''} · scraped ${esc(j.scraped_at)}`;
      const places = told.get(String(j.to_email || j.recruiter_email || '').toLowerCase()) ?? [];
      const loc = places.length ? `<span class="sloc" title="Location mentioned: ${esc(places.join(' · '))}">${esc(places[0])}</span>` : '';
      return `<div class="row"><span class="lbl"><span class="ttl">${j.source === 'manual' ? '<span class="tag">Manual</span> ' : ''}${esc(j.title)}${loc}</span><span class="sub one">#${j.id}${who ? ` · ${who}` : ''}</span><span class="sub one">${status}</span>${snippet(j)}</span><span class="nw">${link(j)}</span></div>`;
    }).join('') + '</section>' : '')
    + (locks.length ? `<section class="card rows"><div class="sec">Resume locks <span class="aside">${locks.length}</span></div>` + locks.map(l => `<div class="row"><span class="lbl"><span>${esc(lockLabel(l))}</span><span class="sub">${esc(l.resume_folder)}${l.reason ? ` · ${esc(l.reason)}` : ''}</span></span><a href="/settings">Manage</a></div>`).join('') + '</section>' : '')
    + (events.length ? `<section class="card rows"><div class="sec">Log entries <span class="aside">${plus(events.length, 50)}</span></div>` + events.map(e => eventRow(e)).join('') + '</section>' : '')
    + (!jobRows.length && !locks.length && !events.length ? rowsCard('', '', `Nothing found for “${esc(q)}”.`) : '');
}

// ── Back (every page below a tab) ───────────────────────────────────────────
// Like iOS / macOS: a chevron and the title of the page you came from, top-left above the large title. The page you
// came from is read from the Referer header, so the label is right however you got here (Settings → a recruiter →
// an email → its resume); with no usable Referer (opened from a bookmark), the page's natural parent. A long title
// becomes "Back", as Apple does. In the browser, clicking it goes back in history when that's the same page, so the
// page you return to keeps its scroll and open sections.
export const recruiterHref = (addr) => `/recruiter/${encodeURIComponent(String(addr).toLowerCase())}`;
function recruiterName(addr) {
  return db.prepare(`SELECT recruiter_name FROM jobs WHERE lower(recruiter_email) = ? AND coalesce(recruiter_name, '') != '' ORDER BY id DESC LIMIT 1`).get(addr)?.recruiter_name ?? '';
}
const PAGE_TITLES = [
  [/^\/$/, () => 'Queue'], [/^\/sent$/, (u) => u.searchParams.get('q') ? 'Results' : 'Sent'], [/^\/boards$/, () => 'Boards'],
  [/^\/settings$/, () => 'Settings'], [/^\/logs$/, () => 'Log'], [/^\/scraped$/, () => 'Postings'], [/^\/search$/, () => 'Search'],
  [/^\/history$/, () => 'Sent history'], [/^\/app\/\d+$/, () => 'Email'],
  [/^\/recruiter\/([^/]+)$/, (u, m) => { const a = decodeURIComponent(m[1]); return recruiterName(a) || a; }],
];
export function backBar(referer, here, [href, label]) {
  try {
    const u = new URL(String(referer ?? ''));
    const local = ['127.0.0.1', 'localhost'].includes(u.hostname) && Number(u.port) === Number(config.port);
    if (local && u.pathname + u.search !== here) {
      for (const [re, title] of PAGE_TITLES) {
        const m = re.exec(u.pathname);
        if (m) { href = u.pathname + u.search; label = title(u, m); break; }
      }
    }
  } catch { /* no Referer: the natural parent */ }
  if (label.length > 24) label = 'Back';
  return `<nav class="navbar"><a class="navback" href="${esc(href)}" data-back aria-label="Back to ${esc(label === 'Back' ? 'the previous page' : label)}">${icon('back')}<span>${esc(label)}</span></a></nav>`;
}

// ── A recruiter ─────────────────────────────────────────────────────────────
// Everything about one address: where you told them you live (and the email you said it in), your status with them,
// the resume lock, and every email you sent them. Opened from Settings → Recruiters.
export function recruiterPage(addrRaw) {
  const addr = String(addrRaw ?? '').trim().toLowerCase();
  const v = parseVendor(addr);
  if (!v) return notFound(`“${esc(addrRaw)}” isn't an email address.`);
  const name = recruiterName(addr);
  const company = db.prepare(`SELECT company FROM jobs WHERE lower(recruiter_email) = ? AND coalesce(company, '') != '' ORDER BY id DESC LIMIT 1`).get(addr)?.company ?? '';
  const phone = recruiterPhones().get(addr);
  const status = db.prepare(`SELECT * FROM vendor_status WHERE address = ?`).get(addr);
  const lock = lockFor(addr);
  const blocked = blockedAddress(addr);
  const emails = db.prepare(`SELECT a.id, a.status, a.subject, a.sent_at, a.updated_at, a.resume_folder, a.match_score, j.title, j.location_jd, j.location_listed, j.jd_text
                             FROM applications a JOIN jobs j ON j.id = a.job_id WHERE lower(a.to_email) = ? AND a.status IN ('sent','sending','queued','draft','held','failed')
                             ORDER BY coalesce(a.sent_at, a.updated_at) DESC`).all(addr);
  const sent = emails.filter(e => e.status === 'sent' || e.status === 'sending');
  const waiting = emails.filter(e => !(e.status === 'sent' || e.status === 'sending'));
  const history = toldHistory(addr);
  const current = toldFor(addr);
  const folders = listResumeFiles();

  const emailRow = (e) => {
    const place = cityState(e);
    const st = { sent: '', sending: 'Sending', queued: 'Queued', draft: 'In Ready', held: 'Needs attention', failed: 'Send failed' }[e.status] ?? e.status;
    const href = e.status === 'sent' || e.status === 'sending' ? `/app/${e.id}` : `/?open=${e.id}`;
    return `<a class="srow" href="${href}"><span class="t">${esc(cleanTitle(e.title ?? ''))}</span><span class="when">${esc(shortWhen(e.sent_at ?? e.updated_at))}</span>
<span class="s">${esc([place || 'No location', e.resume_folder].filter(Boolean).join(' · '))}</span><span class="rst">${esc(st)}</span></a>`;
  };
  const toldRow = (t) => {
    const link = t.source === 'gmail' && !String(t.message_id).startsWith('nomid:') ? gmailLink(t.message_id) : '';
    const sub = [shortWhen(t.said_at), t.source === 'manual' ? 'typed by you' : t.quote ? `“${t.quote}”` : ''].filter(Boolean).map(esc).join(' · ');
    return `<div class="row"><span class="lbl"><span>${esc(t.place)}</span><span class="sub">${sub}</span></span>${link ? `<a class="btn small ghost" href="${esc(link)}" target="_blank" rel="noopener" title="Opens the email in Gmail">Open Email</a>` : ''}</div>`;
  };
  const statusOpts = `<option value="">No status</option>` + Object.entries(VENDOR_STATUSES).map(([k, t]) => `<option value="${k}"${status?.status === k ? ' selected' : ''}>${t}</option>`).join('');
  const cities = [...new Set(history.map(h => h.place))];

  return `<div class="recruiter" data-addr="${esc(addr)}">
<header class="rhead"><h1 class="ptitle">${esc(name || addr)}</h1>
<p class="lede">${[name ? esc(addr) : '', esc(company), phone ? `<a href="${telHref(phone)}">${esc(phone)}</a>` : ''].filter(Boolean).join(' · ') || '&nbsp;'}</p>
<div class="chips rfacts"><span>${sent.length} sent</span>${sent[0] ? `<span>Last ${esc(shortWhen(sent[0].sent_at ?? sent[0].updated_at))}</span>` : ''}<span>${sent.filter(e => (e.sent_at ?? '') >= mondayYmd()).length} this week</span>${cities.length ? `<span>Location mentioned: ${esc(cities.join(', '))}</span>` : ''}${status ? `<span>${esc(VENDOR_STATUSES[status.status])}</span>` : ''}${lock ? `<span>Locked to ${esc(lock.resume_folder)}</span>` : ''}${blocked ? '<span class="bad">Blocked</span>' : ''}</div></header>
<div class="settings">
<section><div class="sec">Location mentioned <span class="aside">${history.length ? `${history.length} time${history.length === 1 ? '' : 's'}` : ''}</span></div>
 ${history.map(toldRow).join('') || '<div class="row"><span class="lbl"><span class="muted">Not found in your sent Gmail.</span></span></div>'}
 <div class="row"><span class="lbl"><span>Mentioned somewhere else?</span><span class="sub">On a call or WhatsApp. This beats Gmail until you clear it.</span></span><input type="text" id="r-told" value="${esc(current?.source === 'manual' ? current.place : '')}" placeholder="City, ST" autocomplete="off" style="width:180px"><button type="button" class="small" ${act('rtold', EL)}>Save</button></div>
</section>
<section><div class="sec">Emails you sent <span class="aside">${sent.length}</span></div>
 ${waiting.length ? `<div class="srows">${waiting.map(emailRow).join('')}</div>` : ''}
 <div class="srows">${sent.map(emailRow).join('') || '<div class="empty small">Nothing sent to them yet.</div>'}</div>
</section>
<section><div class="sec">Status</div>
 <div class="row rstatus"><span class="popup"><select id="r-status" aria-label="Status">${statusOpts}</select></span><input type="text" id="r-date" value="${esc(status?.on_date ?? '')}" placeholder="YYYY-MM-DD" inputmode="numeric" maxlength="10" autocomplete="off" aria-label="Date" style="width:136px"><input type="text" id="r-note" value="${esc(status?.note ?? '')}" placeholder="Note" aria-label="Note" style="flex:1;min-width:140px"><button type="button" class="small" ${act('rsave', EL)}>Save</button></div>
</section>
<section><div class="sec">Resume lock</div>
 ${lock ? `<div class="row">${icon('lock')}<span class="lbl"><span>${esc(lockLabel(lock))}</span><span class="sub">${esc(lock.resume_folder)}${lock.reason ? ` · ${esc(lock.reason)}` : ''}</span></span><button type="button" class="small" ${act('simple', `/api/locks/${lock.id}/delete`, {}, EL, 'Remove this lock?')}>Remove</button></div>`
   : `<div class="row rstatus" id="r-lock" data-domain="${esc(v.domain)}" data-local="${esc(v.local)}"><span class="popup"><select name="resume_folder" aria-label="Resume">${folders.map(f => `<option value="${esc(f.folder)}">${esc(f.name)}</option>`).join('')}</select></span><span class="popup"><select name="scope" aria-label="Who">${['gmail.com','googlemail.com','yahoo.com','outlook.com','hotmail.com'].includes(v.domain) ? '' : `<option value="domain">Everyone at ${esc(v.domain)}</option>`}<option value="local">Only ${esc(addr)}</option></select></span><input type="text" name="reason" placeholder="Reason" style="flex:1;min-width:120px"><button type="button" class="small" ${act('rlock', EL)}>Lock</button></div>`}
</section>
<section><div class="sec">Block</div>
 <div class="row"><span class="lbl"><span>${blocked ? `Blocked (“${esc(blocked)}”)` : 'Never email them again'}</span><span class="sub">${blocked ? 'Unblock in Settings → Blocked.' : 'Their unsent emails are skipped too.'}</span></span>${blocked ? '' : `<button type="button" class="small danger" ${act('blockAddr', addr, EL)}>Block…</button>`}</div>
</section>
</div></div>`;
}
