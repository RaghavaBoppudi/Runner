// Runevoid dashboard: everything that draws a page. server.js only routes requests here.
//
// Three places, all full width so the screen is used for content:
//   Queue     the drafts (left) | the open email | its job description and match details. Opens on the top draft.
//   Sent      every email that went out (left) | the one you pick, exactly as sent.
//   Settings  switches, connections, after-hours replies, recruiters, locks, the blocked list and your data.
// Log, Postings and search are reached from Settings and the ⌘K command bar. Pasting a job description anywhere
// opens the new-draft screen (public/app.js).
import { config, emailConfigured, dailyCap, ROOT } from './config.js';
import { db, getState, DB_PATH } from './db.js';
import { ccFor, getCcEmails, HISTORY_PATH, sentBodyHtml } from './email.js';
import { listResumeFiles } from './resumes.js';
import { draftWarnings, lockFor, lockLabel, parseVendor } from './rules.js';
import { isPriority, queueStatus, queuedInOrder } from './mailer.js';
import { breakerState } from './pipeline.js';
import { autoReplyStatus, afterHoursEnd } from './autoreply.js';
import { extractPhone } from './scraper.js';
import { VENDOR_STATUSES, rematchStatus } from './actions.js';
import { icon } from './icons.js';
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
const ASSETS = { css: assetUrl('runevoid.css'), favicon: assetUrl('favicon.svg'), favicon32: assetUrl('favicon-32.png'), touchIcon: assetUrl('apple-touch-icon.png') };
// Page scripts loaded only where they are used.
export const SCRIPTS = { queue: assetUrl('queue.js'), sent: assetUrl('sent.js'), settings: assetUrl('settings.js') };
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
const twoLabel = (text, alt) => `<span class="bl" data-alt="${esc(alt)}"><span>${esc(text)}</span></span>`;
const toggle = (on, url, data, label) => `<label class="switch"><input type="checkbox" ${on ? 'checked' : ''} onchange="flip(this,'${url}',${data})" aria-label="${esc(label)}"><span></span></label>`;
const manualTag = (job) => job.source === 'manual' ? `<span class="tag">Manual #${job.id ?? job.job_id}</span>` : '';
const postingLink = (job) => job.source === 'manual' ? esc(job.title) : `<a href="${esc(job.url)}" target="_blank" rel="noopener">${esc(job.title)}</a>`;
export const notFound = (text) => `<div class="empty"><h3>Not found</h3><p>${text}</p><p><a href="/">Go to the Queue</a></p></div>`;

function jobLine(job) {
  const loc = [job.location_jd, job.location_listed].filter(Boolean);
  const who = [job.recruiter_name, job.company].filter(Boolean).map(esc).join(', ');
  return [`#${job.id}`, job.source === 'manual' ? 'pasted by you' : `posted ${esc(job.posted_raw)}`,
    `${esc(loc[0] ?? 'location unknown')}${loc[1] && loc[1] !== loc[0] ? ` (listed: ${esc(loc[1])})` : ''}`, who].filter(Boolean).join(' · ');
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
const TABS = [['/', 'queue', 'Queue'], ['/sent', 'sent', 'Sent'], ['/settings', 'settings', 'Settings']];
const TITLES = { queue: 'Queue', sent: 'Sent', settings: 'Settings', logs: 'Log', scraped: 'Postings', search: 'Search', history: 'Sent history' };

// One line of state in the top bar; problems first, in red, each linking to where it is fixed.
function statusLine(c, watcherPaused, pollOk) {
  const q = c.q, bits = [];
  if (!emailConfigured()) bits.push('<a class="bad" href="/settings">Gmail not connected</a>');
  if (!pollOk) bits.push('<a class="bad" href="/logs">Last nvoids check failed</a>');
  if (c.failed) bits.push(`<a class="bad" href="/">${c.failed} failed</a>`);
  if (q.dryRun) bits.push('<span class="tag accent" title="DRY_RUN=true in .env: nothing is really sent">Dry run</span>');
  bits.push(`<span${watcherPaused ? ' class="bad"' : ''}>${watcherPaused ? 'Watcher paused' : 'Watching nvoids'}</span>`);
  bits.push(q.paused ? '<span class="bad">Sending paused</span>'
    : q.queued ? `<span>Next send <b data-countdown data-idle="at cap">—</b> · ${q.queued} queued</span>` : '<span>Nothing queued</span>');
  bits.push(`<span>${q.dailyCapSentToday}/${q.cap} today · ${c.week} this week</span>`);
  const rm = rematchStatus();
  if (rm.running) bits.push(`<span><span data-rm-text>${rm.stopping ? 'Stopping…' : 'Re-matching…'} ${rm.done}/${rm.total}</span> <button type="button" class="small ghost" data-rm-stop onclick="stopRematch(this)">Stop</button></span>`);
  return bits.join('');
}

// full: the body fills the area under the top bar (split views); otherwise it scrolls as a page.
export function layout(active, body, { searchText = '', script = '', full = false } = {}) {
  const c = counts();
  const watcherPaused = getState('watcher_paused', '0') === '1';
  const pollOk = getState('last_poll_ok', '1') === '1';
  const pending = pendingCount(c);
  const tabs = TABS.map(([href, k, label]) =>
    `<a href="${href}"${active === k ? ' class="on" aria-current="page"' : ''}>${label}${k === 'queue' && pending ? `<b>${pending}</b>` : ''}</a>`).join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<script>try { if (localStorage.getItem('rv-theme') === 'dark') document.documentElement.dataset.theme = 'dark'; } catch { /* storage blocked: light */ }</script>
<title>${TITLES[active] ? `${TITLES[active]} · ` : ''}Runevoid</title>
<link rel="preload" href="/static/fonts/archivo-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${ASSETS.css}">
<link rel="icon" type="image/svg+xml" href="${ASSETS.favicon}">
<link rel="icon" type="image/png" sizes="32x32" href="${ASSETS.favicon32}">
<link rel="apple-touch-icon" href="${ASSETS.touchIcon}">
<script type="speculationrules">{"prefetch":[{"where":{"selector_matches":".tabs a"},"eagerness":"moderate"}]}</script>
</head>
<body data-next-at="${c.q.paused ? 0 : (c.q.nextAt ?? 0)}" data-send-paused="${c.q.paused ? 1 : 0}" data-watcher-paused="${watcherPaused ? 1 : 0}">
<header class="top">
 <a class="brand" href="/">Runevoid</a>
 <nav class="tabs" aria-label="Main">${tabs}</nav>
 <div class="status">${statusLine(c, watcherPaused, pollOk)}</div>
 <span class="sp"></span>
 <div class="tools">
  <span id="scan-msg" class="scan-msg" role="status"></span>
  <button type="button" data-scan onclick="pollNow(this)" title="Check nvoids for new postings now">${icon('refresh')}${twoLabel('Scan', 'Scanning…')}</button>
  <button type="button" data-paste title="New draft from a job description (n, or paste anywhere)">${icon('manual')}New</button>
  <button type="button" class="kbar" data-palette aria-label="Search and commands">${searchText ? esc(searchText) : 'Search or command'} <kbd>⌘K</kbd></button>
  <button type="button" class="ghost" data-theme-toggle aria-pressed="false" aria-label="Dark theme" title="Switch to dark theme"><span class="on">${icon('moon')}</span><span class="off">${icon('sun')}</span></button>
 </div>
</header>
<main>${full ? body : `<div class="page">${body}</div>`}</main>
<script src="${APP_JS_URL}"></script>
${script ? `<script src="${script}"></script>` : ''}
</body>
</html>`;
}

// ── Queue ───────────────────────────────────────────────────────────────────
const byMatch = (a, b) => (b.best_match_score ?? b.match_score ?? -1) - (a.best_match_score ?? a.match_score ?? -1) || b.job_id - a.job_id;
const isHot = (r) => r.status === 'draft' && r.source !== 'manual' && isPriority(r);

function queueRows() {
  return db.prepare(`SELECT a.id, a.job_id, a.status, a.resume_folder, a.match_score, a.ranking_json, a.to_email, a.created_at, a.hold_kind,
                            j.title, j.company, j.recruiter_name, j.posted_utc, j.source
                     FROM applications a JOIN jobs j ON j.id = a.job_id
                     WHERE a.status IN ('draft','held','failed') ORDER BY a.job_id DESC`).all().map(row => {
    const best = JSON.parse(row.ranking_json || '[]').reduce((cur, c) => Number.isFinite(c.score) && (!cur || c.score > cur.score) ? c : cur, null);
    return { ...row, best_match_score: best?.score ?? row.match_score, best_resume_folder: best?.folder ?? row.resume_folder };
  });
}

function itemHtml(r, kind) {
  const who = r.company || r.recruiter_name || r.to_email;
  const s = `${r.title} ${r.company ?? ''} ${r.recruiter_name ?? ''} ${r.to_email} ${r.resume_folder} #${r.job_id}${r.source === 'manual' ? ' manual' : ''}`.toLowerCase();
  const tag = r.status === 'held' ? '<span class="tag accent">Held</span> ' : r.status === 'failed' ? '<span class="tag bad">Failed</span> ' : r.source === 'manual' ? '<span class="tag">Manual</span> ' : '';
  const match = kind === 'queued' ? null : r.best_match_score ?? r.match_score;
  const tip = kind === 'queued' ? `To ${r.to_email} with ${r.resume_folder}`
    : r.best_resume_folder && r.best_resume_folder !== r.resume_folder ? `Best: ${r.best_resume_folder} · selected: ${r.resume_folder} (${r.match_score ?? '?'}%)` : `Resume: ${r.resume_folder}`;
  return `<div class="item ${kind}" data-id="${r.id}" data-posted="${r.posted_utc ? Date.parse(r.posted_utc) || 0 : 0}" data-match="${match ?? ''}" data-s="${esc(s)}" tabindex="0" title="${esc(tip)}">
<input type="checkbox" aria-label="Select"><div class="t">${esc(r.title)}</div><div class="n">${kind === 'queued' ? `#${r.pos}` : `${match ?? '–'}%`}</div><div class="s">${tag}${esc(who)} · ${age(r)}</div></div>`;
}

export function freshItems(after) {
  return queueRows().filter(r => r.id > after && r.status === 'draft').reverse().slice(-50)
    .map(r => { const kind = isHot(r) ? 'hot' : 'std'; return { id: r.id, kind, html: itemHtml(r, kind) }; });
}

const LIST_LIMIT = 250;   // drafts rendered per group; the rest are counted and found by filtering
export function queuePage() {
  const rows = queueRows();
  const queued = queuedInOrder().map((r, i) => ({ ...r, pos: i + 1 }));
  const groups = [
    ['hot', `New · last ${config.priorityWindowMinutes} min`, rows.filter(isHot).sort(byMatch)],
    ['fix', 'Needs attention', rows.filter(r => r.status !== 'draft').sort(byMatch)],
    ['std', 'Ready', rows.filter(r => r.status === 'draft' && !isHot(r)).sort(byMatch)],
    ['queued', 'Queued · in sending order', queued],
  ];
  const group = ([kind, label, list]) => (list.length || kind === 'hot' || kind === 'std')
    ? `<div class="group" data-kind="${kind}"${list.length || kind !== 'hot' ? '' : ' hidden'}>${label} <b>${list.length}</b></div>${list.slice(0, LIST_LIMIT).map(r => itemHtml(r, kind)).join('')}${list.length > LIST_LIMIT ? `<div class="foot">Newest ${LIST_LIMIT} of ${list.length}. Filter to find older ones.</div>` : ''}` : '';
  const rm = rematchStatus();
  return `<div class="split">
<aside class="side listtools">
 <div class="bar"><input id="filter" type="search" placeholder="Filter  /" aria-label="Filter drafts (press /)">
  <button type="button" class="small" onclick="toggleSelect(this)">${twoLabel('Select', 'Cancel')}</button>
  ${rows.length ? `<button type="button" class="small" ${rm.running ? 'disabled' : ''} onclick="simple('/api/rematch-all',{},this,'Re-score all ${rows.length} drafts against your current resumes? Unedited drafts switch to the best resume.')" title="Re-score every draft against your current resumes">Re-match</button>` : ''}</div>
 <div class="bar bulk" id="bulk"><b id="bulk-n">0</b> selected<span class="sp"></span><button type="button" class="small" onclick="selectAllShown(true)">All</button><button type="button" class="small" onclick="bulk('rematch',this)">${twoLabel('Re-match', 'Re-matching…')}</button><button type="button" class="small danger" onclick="bulk('skip',this)">${twoLabel('Skip', 'Skipping…')}</button></div>
 <div class="scroll list" id="list" data-prio-ms="${config.priorityWindowMinutes * 60_000}">${groups.map(group).join('')}</div>
 <div class="foot"><kbd>j</kbd> <kbd>k</kbd> move · <kbd>a</kbd> approve · <kbd>s</kbd> skip · <kbd>r</kbd> re-match · <kbd>n</kbd> new</div>
</aside>
<section class="pane" id="pane" aria-live="polite"></section>
</div>`;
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
function phoneField(job) {
  const p = extractPhone(job.jd_text, job.recruiter_email);
  if (!p) return '';
  const [num, ext] = p.split(' ext. ');
  return `<label>Phone</label><div class="withbtn"><a href="tel:+1${num.replace(/\D/g, '')}${ext ? `,${ext}` : ''}">${esc(p)}</a>
   <button type="button" class="small ghost" onclick="navigator.clipboard.writeText('${esc(p)}');setLabel(this,'Copied');setTimeout(()=>setLabel(this,'Copy'),1200)">${twoLabel('Copy', 'Copied')}</button></div>`;
}

const jdBlock = (job, open = true) => `<details${open ? ' open' : ''}><summary>Job description</summary><pre>${esc(job.jd_text)}</pre></details>`;
const head = (job, kicker, callouts = '') => `<div class="d-head"><div class="kicker">${kicker}</div><h2>${postingLink(job)}</h2><div class="meta">${jobLine(job)}</div>${callouts}</div>`;

// A draft (or a held / failed email) in the Queue: the email to approve beside the JD and why this resume.
export function draftView(app, job) {
  const priority = app.status === 'draft' && job.source !== 'manual' && isPriority({ posted_utc: job.posted_utc });
  const ranked = JSON.parse(app.ranking_json || '[]');
  const chosen = ranked.find(r => r.folder === app.resume_folder) ?? ranked[0] ?? { matched: [], missing: [] };
  const lock = lockFor(app.to_email);
  const held = app.status === 'held';
  const opts = ranked.map(r => `<option value="${esc(r.folder)}" ${r.folder === app.resume_folder ? 'selected' : ''} ${lock && r.folder !== lock.resume_folder ? 'disabled' : ''}>${esc(r.name ?? r.folder)} (${r.score}%${r === ranked[0] ? ', best' : ''}${lock && r.folder === lock.resume_folder ? ', locked' : ''})</option>`).join('');
  const holdButtons = {
    same_day: [['tomorrow', 'Send Tomorrow'], ['use_today', 'Use Same Resume'], ['send_anyway_today', 'Send Anyway']],
    lock_edited: [['use_lock', 'Switch to Locked Resume']], lock_missing: [['retry', 'Retry']], job_details: [['to_draft', 'Edit the Email']],
    lock_low_fit: [['retry', 'Retry']], weekly_cap: [['next_week', 'Send Next Week']],
    repost: app.todays_folder ? [['send_same_resume', `Send Same Resume (${app.todays_folder})`], ['send_anyway', `Send Anyway (${app.resume_folder})`]] : [['send_anyway', 'Send Anyway']],
    dry_run: [['retry', 'Queue Again']], blacklist: [], same_jd_edited: [['to_draft', 'Back to Draft']],
  }[app.hold_kind] ?? [['retry', 'Retry']];
  const dis = held ? 'disabled' : '';
  const warnings = draftWarnings(app, job);
  const cc = app.cc_emails ?? ccFor(app.to_email).join(', ');
  const edited = app.body !== app.auto_body;
  // Match details for every resume, so switching the Resume menu updates them at once (no request).
  const kwHtml = (r) => `${r.why ? `<i>${esc(r.why)}</i><br>` : ''}${formulaLine(r)}In this resume: ${(r.matched ?? []).map(k => `<span class="m">${esc(k)}</span>`).join('') || '–'}${r.related?.length ? `<br>Partial credit: ${r.related.map(esc).join(', ')}` : ''}<br>
   Not found: ${(r.missing ?? []).map(k => `<span>${esc(k)}</span>`).join('') || '–'}`;
  const kwData = Object.fromEntries(ranked.map(r => [r.folder, { html: kwHtml(r), found: (r.matched ?? []).length, missing: (r.missing ?? []).length, score: r.score }]));
  const skip = `<button type="button" data-act="skip" onclick="cardAction('/api/skip/${app.id}',${app.id},this,'Skipped','Skip this job?')" title="Skip (s)">Skip</button>`;
  const actions = held
    ? [skip, '<span class="msg"></span><span class="sp"></span>', ...holdButtons.map(([d, label], i, all) => `<button type="button" class="${i === all.length - 1 ? 'primary' : ''}" onclick="holdAction(${app.id},'${d}',this)">${esc(label)}</button>`)]
    : [skip, `<button type="button" data-act="rematch" onclick="cardAction('/api/rematch/${app.id}',${app.id},this,'')" title="Re-match (r)">Re-match</button>`,
       '<span class="msg"></span><span class="sp"></span>', `<button type="button" class="primary" data-act="approve" onclick="approveCard(${app.id},this)" title="Approve and queue (a)">Approve <kbd>a</kbd></button>`];
  const callouts = `${held ? `<div class="callout"><b>Held.</b> ${esc(app.hold_reason)}</div>` : ''}${app.status === 'failed' ? `<div class="callout"><b>Last send failed.</b> ${esc(app.error)}</div>` : ''}`
    + (warnings.length ? `<ul class="warns">${warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : '');
  return `<div class="draft" id="app-${app.id}">
<div class="d-main"><div class="d-body">
 ${head(job, `${priority ? '<span class="tag accent">New</span>' : ''}${manualTag(job)}<span class="kw-score">${app.match_score ?? chosen.score ?? '–'}% match</span>${edited ? '<span>· edited by you</span>' : ''}`, callouts)}
 <div class="fields">
  <label>Resume</label><span class="popup"><select name="resume_folder" aria-label="Resume">${opts}</select></span>
  <label for="to-${app.id}">To</label><input id="to-${app.id}" name="to_email" type="email" value="${esc(app.to_email)}" ${dis}>
  <label for="cc-${app.id}">Cc</label><input id="cc-${app.id}" name="cc_emails" type="email" multiple value="${esc(cc)}" placeholder="None" ${dis}>
  <label for="su-${app.id}">Subject</label><input id="su-${app.id}" type="text" name="subject" value="${esc(app.subject)}" ${dis}>
  ${phoneField(job)}
 </div>
 <textarea name="body" aria-label="Message" ${dis}>${esc(app.body)}</textarea>
</div><div class="d-actions">${actions.join('')}</div></div>
<div class="d-side">
 <details open><summary>Match details<span class="val kw-count">${(chosen.matched ?? []).length} found, ${(chosen.missing ?? []).length} missing</span></summary><div class="kw">${kwHtml(chosen)}</div></details>
 <script type="application/json" class="kw-data">${JSON.stringify(kwData).replace(/</g, '\\u003c')}</script>
 ${jdBlock(job)}
</div></div>`;
}

// A queued email: still editable (it keeps its place in line) until it goes out.
export function queuedView(app, job) {
  const pos = queuedInOrder().findIndex(r => r.id === app.id) + 1;
  return `<div class="draft" id="app-${app.id}">
<div class="d-main"><div class="d-body">
 ${head(job, `<span class="tag accent">Queued${pos ? ` · #${pos}` : ''}</span>${manualTag(job)}<span>${esc(app.resume_folder)} · ${app.match_score ?? '?'}%</span>`)}
 <div class="fields">
  <label for="to-${app.id}">To</label><input id="to-${app.id}" name="to_email" type="email" value="${esc(app.to_email)}">
  <label for="cc-${app.id}">Cc</label><input id="cc-${app.id}" name="cc_emails" type="email" multiple value="${esc(app.cc_emails ?? ccFor(app.to_email).join(', '))}" placeholder="None">
  <label for="su-${app.id}">Subject</label><input id="su-${app.id}" type="text" name="subject" value="${esc(app.subject)}">
 </div>
 <textarea name="body" aria-label="Message">${esc(app.body)}</textarea>
</div><div class="d-actions"><button type="button" onclick="pullBack(${app.id},this)">Pull Back to Drafts</button><span class="msg"></span><span class="sp"></span><button type="button" class="primary" onclick="saveQueued(${app.id},this)">Save</button></div></div>
<div class="d-side">${jdBlock(job)}</div></div>`;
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
  const when = [app.sent_at && `Sent ${esc(app.sent_at)}`, app.approved_at && `approved ${esc(app.approved_at)}`].filter(Boolean).join(' · ');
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
  const status = app.status[0].toUpperCase() + app.status.slice(1);
  return `<div class="email">
${standalone ? `<p style="margin-bottom:10px"><a href="/sent${q ? `?q=${encodeURIComponent(q)}` : ''}">‹ ${q ? `Results for “${esc(q)}”` : 'Sent'}</a></p>` : ''}
${head(job, `<span class="tag${app.status === 'failed' ? ' bad' : ''}">${esc(status)}</span>${manualTag(job)}${when ? `<span>${when}</span>` : ''}`, app.error ? `<div class="callout">${esc(app.error)}</div>` : '')}
<div class="fields">
 <label>From</label><span>${esc(from)}</span>
 <label>To</label><span>${esc(job.recruiter_name ? `${job.recruiter_name} <${app.to_email}>` : app.to_email)}</span>
 ${phoneField(job)}
 <label>Cc</label><span>${cc === null ? `<span class="muted">${ccNote}</span>` : `${cc.length ? esc(cc.join(', ')) : 'None'}${ccNote && cc.length ? ` <span class="muted">(${ccNote})</span>` : ''}`}</span>
 <label>Subject</label><span><b>${esc(app.subject.replace(/\*\*/g, ''))}</b></span>
 <label>Resume</label><span>${esc(app.resume_folder)} · ${app.match_score ?? '?'}%${app.locked ? ' · locked' : ''}</span>
 <label>Attached</label><span class="withbtn"><span class="${att.state === 'changed' || att.state === 'missing' ? 'bad' : ''}">${esc(name || '—')} <span class="muted">· ${attNote}</span></span>${att.state === 'missing' ? '' : `<a class="btn small" href="/app/${app.id}/attachment">Open</a><a class="btn small" href="/app/${app.id}/attachment/file" download>Download</a>`}</span>
</div>
<div class="body"><pre style="font-size:13px;line-height:20px">${sentBodyHtml(app.body)}</pre></div>
${app.auto_body && app.auto_body !== app.body ? '<p class="foot" style="padding-left:0">You edited this message before it was sent.</p>' : ''}
<div style="margin-top:14px">${jdBlock(job, false)}</div>
${app.message_id ? `<p class="foot" style="padding-left:0">Message-ID ${esc(app.message_id)}</p>` : ''}
${app.status === 'queued' ? `<p style="margin-top:12px"><button type="button" onclick="simple('/api/cancel/${app.id}',{},this)">Pull Back from Queue</button></p>` : ''}
</div>`;
}

// The attached resume, read in place. Links are limited to web and mail addresses so a document can't run script.
export function resumePreview(app, att, html) {
  const safe = String(html).replace(/\s(href|src)="([^"]*)"/gi, (m, k, v) => (k.toLowerCase() === 'src' ? /^data:image\//i.test(v) : /^(https?:|mailto:)/i.test(v)) ? m : '');
  const note = { exact: 'The exact file attached to this email.', same: 'Unchanged since this email was sent.',
    changed: 'Edited after the email was sent: this is the newer version, not the one the recruiter got.', pending: 'The file this email will attach.' }[att.state] ?? '';
  return `<div class="filterbar"><a href="/sent?open=${app.id}">‹ Back to the email</a><span class="sp"></span><span class="muted">${esc(att.path.split('/').pop())} · ${esc(note)}</span><a class="btn small" href="/app/${app.id}/attachment/file" download>Download</a></div>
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

export function sentPage({ q = '', rowsOnly = false } = {}) {
  q = String(q).trim().slice(0, 200);
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  const where = `a.status IN ('sent','failed','skipped','sending','expired','queued')${terms.map(() => ` AND ${SENT_FIELDS} LIKE ? ESCAPE '\\'`).join('')}`;
  // Body and JD only when searching (for the snippet); the plain list stays light.
  const rows = db.prepare(`SELECT a.id, a.to_email, a.resume_folder, a.match_score, a.error, a.status, a.sent_at, a.updated_at,
                                  j.title, j.recruiter_name, j.company${terms.length ? ', a.subject, a.body, j.jd_text' : ''}
                           FROM applications a JOIN jobs j ON j.id = a.job_id
                           WHERE ${where} ORDER BY COALESCE(a.sent_at, a.updated_at) DESC LIMIT 2000`).all(...terms.map(likeTerm));
  const total = terms.length ? n(`SELECT COUNT(*) n FROM applications WHERE status IN ('sent','failed','skipped','sending','expired','queued')`) : rows.length;
  const list = rows.map(r => {
    const snip = terms.length ? sentSnippet(r, terms) : '';
    const st = r.status === 'sent' ? '' : r.status === 'failed' ? '<span class="bad">Failed</span>' : esc(r.status[0].toUpperCase() + r.status.slice(1));
    return `<a class="srow" href="/app/${r.id}" data-id="${r.id}"><span class="when">${esc(shortWhen(r.sent_at ?? r.updated_at))}</span><span class="t">${esc(r.title ?? '')}</span><span class="stat">${st}</span>
<span class="s${snip ? ' clamp' : ''}">${snip || `${esc(r.recruiter_name ? `${r.recruiter_name} · ` : '')}${esc(r.to_email)}${r.company ? ` · ${esc(r.company)}` : ''} · ${esc(r.resume_folder)} · ${r.match_score ?? '?'}%`}</span></a>`;
  }).join('') || `<div class="empty">${terms.length ? `No email matches “${esc(q)}”.` : 'Nothing has been sent yet.'}</div>`;
  const count = terms.length ? `${rows.length}${rows.length >= 2000 ? '+' : ''} of ${total}` : `${total}`;
  if (rowsOnly) return JSON.stringify({ list, count });
  return `<div class="split wide">
<aside class="side">
 <div class="bar"><input type="search" id="st-q" value="${esc(q)}" placeholder="Search sent emails  /" title="Recruiter, address, company, subject, message or JD" aria-label="Search sent emails" autocomplete="off">
  <span class="sub" id="st-count">${count}</span><a class="btn small" href="/export/applications.csv">CSV</a></div>
 <div class="scroll" id="st">${list}</div>
</aside>
<section class="pane" id="spane"><div class="empty">Pick an email to see exactly what went out.</div></section>
</div>`;
}

// ── Settings ────────────────────────────────────────────────────────────────
const check = (ok, title, detail, right = '') => `<div class="row"><span class="st ${ok === true ? '' : ok === false ? 'bad' : 'warn'}"></span><span class="lbl"><span>${title}</span><span class="sub">${detail}</span></span>${right}</div>`;

function afterHours() {
  const s = autoReplyStatus(), w = s.window;
  const here = (t) => new Date(t).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' }).replace(',', '');
  const et = (t) => new Date(t).toLocaleString('en-US', { timeZone: config.autoreplyEndTz, weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).replace(',', '');
  const when = w.active ? `Running now, until ${esc(et(w.end))} (${esc(here(w.end))} here)` : w.next ? `Next: ${esc(here(w.next))} until ${esc(et(afterHoursEnd(w.next)))}` : 'No weekday window set';
  const tally = w.active ? ` · tonight: ${s.tonight.sent ?? 0} sent${s.tonight.dry_run ? `, ${s.tonight.dry_run} dry run` : ''}, ${s.tonight.skipped ?? 0} skipped${s.tonight.failed ? `, ${s.tonight.failed} failed` : ''}` : '';
  const detail = !s.on ? 'Off' : s.lastError ? esc(s.lastError) : `${when}${tally}${s.lastCheck ? ` · inbox checked ${esc(s.lastCheck.slice(11, 16))}` : ''}${config.dryRun || config.autoreplyDryRun ? ' · DRY RUN' : ''}`;
  const hr = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
  const recent = s.recent.map(r => check(r.status === 'sent' ? true : r.status === 'failed' ? false : null,
    `${esc(r.sender_name || r.sender)} <span class="muted">${esc(r.sender_name ? r.sender : '')}</span>`,
    `${esc((r.received_at ?? '').slice(5, 16))} · ${esc(r.subject || '(no subject)')} · <b>${esc(r.status === 'dry_run' ? 'dry run' : r.status)}</b>${r.reason && r.status !== 'dry_run' ? `: ${esc(r.reason)}` : ''}`)).join('');
  return `<section><div class="sec">After-hours replies</div>
 ${check(!s.on ? null : !s.lastError, 'Acknowledgement replies', detail, toggle(s.on, '/api/autoreply', '{on:this.checked}', 'After-hours replies'))}
 <p class="foot" style="padding-left:0">Weekdays from ${hr(config.autoreplyStartHour)} on this Mac's clock until ${hr(config.autoreplyEndHour)} New York time; one reply per sender per evening, while Runevoid runs. Text: templates/autoreply.txt.</p>
 ${recent ? `<details><summary class="sec" style="cursor:pointer">Latest decisions <span class="aside">${s.recent.length}</span></summary>${recent}</details>` : ''}
</section>`;
}

function recruiters() {
  const folders = listResumeFiles();
  const locks = db.prepare(`SELECT * FROM vendor_locks ORDER BY domain, local`).all();
  const statuses = new Map(db.prepare(`SELECT * FROM vendor_status`).all().map(s => [s.address, s]));
  const vendors = db.prepare(`SELECT lower(to_email) addr, COUNT(*) sends, MAX(sent_at) last_sent FROM applications WHERE status = 'sent' GROUP BY lower(to_email) ORDER BY last_sent DESC LIMIT 1000`).all();
  for (const a of statuses.keys()) if (!vendors.some(v => v.addr === a)) vendors.unshift({ addr: a, sends: 0, last_sent: '' });
  vendors.sort((a, b) => Number(statuses.has(b.addr)) - Number(statuses.has(a.addr)));   // ones with a status first
  const weekly = new Map(db.prepare(`SELECT lower(to_email) addr, COUNT(*) n FROM applications WHERE status = 'sent' AND sent_at >= ? GROUP BY 1`).all(mondayYmd()).map(r => [r.addr, r.n]));
  const lockOf = (addr) => { const v = parseVendor(addr); return v ? (locks.find(l => l.domain === v.domain && l.local === v.local) ?? locks.find(l => l.domain === v.domain && l.local === '')) : null; };
  const black = db.prepare(`SELECT * FROM vendor_blacklist ORDER BY term`).all();
  const opts = `<option value="">No status</option>` + Object.entries(VENDOR_STATUSES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  const withStatus = [...statuses.values()];
  const tally = Object.entries(VENDOR_STATUSES).map(([k, v]) => [v, withStatus.filter(s => s.status === k).length]).filter(([, c]) => c);
  const audit = db.prepare(`SELECT * FROM audit ORDER BY id DESC LIMIT 100`).all();
  return `<section class="full"><div class="sec">Recruiters <span class="aside">${tally.length ? tally.map(([v, c]) => `${v} ${c}`).join(' · ') : `${vendors.length} emailed`}</span></div>
 ${vendors.length > 6 ? `<div class="filterbar"><input type="search" placeholder="Filter recruiters" aria-label="Filter recruiters" data-filter="#vt > details" style="width:320px"></div>` : ''}
 <div class="vgrid" id="vt">${vendors.map(v => { const s = statuses.get(v.addr); const l = lockOf(v.addr);
   return `<details data-addr="${esc(v.addr)}" data-status="${esc(s?.status ?? '')}" data-date="${esc(s?.on_date ?? '')}" data-note="${esc(s?.note ?? '')}"${l ? ' data-locked' : ` data-domain="${esc(parseVendor(v.addr)?.domain ?? '')}"`}><summary><span class="lbl" style="flex:1;min-width:0"><span class="one" style="display:block">${esc(v.addr)}</span><span class="sub">${v.sends} sent${v.last_sent ? ` · last ${esc(v.last_sent.slice(0, 10))}` : ''} · ${weekly.get(v.addr) ?? 0} this week${l ? ` · locked to ${esc(l.resume_folder)}` : ''}</span></span>${s ? `<span class="pill">${esc(VENDOR_STATUSES[s.status])}</span>` : ''}</summary></details>`; }).join('') || '<p class="muted">No recruiters yet. They appear after your first send.</p>'}</div>
 <template id="vt-body"><div class="vbody"><span class="popup"><select aria-label="Status">${opts}</select></span><input type="text" class="vt-date" placeholder="YYYY-MM-DD" inputmode="numeric" maxlength="10" autocomplete="off" aria-label="Date"><input type="text" class="vt-note" placeholder="Note" aria-label="Note"><button type="button" class="small" data-act="save">Save</button><button type="button" class="small" data-act="lock" data-unlocked>Lock resume…</button><button type="button" class="small danger" data-act="block">Block…</button></div></template>
</section>
<section><div class="sec">Resume locks <span class="aside">${locks.length}</span></div>
 ${locks.map(l => `<div class="row">${icon('lock')}<span class="lbl"><span>${esc(lockLabel(l))}</span><span class="sub">${esc(l.resume_folder)}${l.reason ? ` · ${esc(l.reason)}` : ''}</span></span><button type="button" class="small" onclick="simple('/api/locks/${l.id}/delete',{},this,'Remove this lock?')">Remove</button></div>`).join('')}
 <details id="lock-fold"><summary class="row" style="cursor:pointer;list-style:none"><a>Add a lock…</a></summary><div id="lockform" class="fields" style="grid-template-columns:76px minmax(0,1fr)">
  <label>Domain</label><input type="text" name="domain" placeholder="company.com">
  <label>Recruiter</label><input type="text" name="local" placeholder="Optional, the part before @">
  <label>Resume</label><span class="popup"><select name="resume_folder" aria-label="Resume">${folders.map(f => `<option value="${esc(f.folder)}">${esc(f.name)}</option>`).join('')}</select></span>
  <label>Reason</label><input type="text" name="reason" placeholder="Submitted me to Acme">
  <span></span><div class="withbtn"><span class="sub" style="flex:1">A lock beats matching. Under ${config.minMatchScore}% fit, the email is held.</span><button type="button" class="primary small" onclick="simple('/api/locks', lockFields(), this)">Add Lock</button></div>
 </div></details>
</section>
<section><div class="sec">Blocked <span class="aside">${black.length}</span></div>
 ${black.map(b => `<div class="row">${icon('block')}<span class="lbl"><span>${esc(b.term)}</span></span><button type="button" class="small" onclick="blrm(${b.id})">Unblock</button></div>`).join('')}
 <div class="row"><input type="text" id="bl-term" placeholder="Domain, address or company name" style="flex:1"><button type="button" class="small" onclick="bladd(this)">Block</button></div>
 <p class="foot" style="padding-left:0">An address blocks one person; a domain blocks everyone there. Blocked recruiters are never emailed or CC'd by any route.</p>
 <details><summary class="sec" style="cursor:pointer">Change history <span class="aside">${audit.length}</span></summary>${audit.map(r => `<div class="audit">${esc(r.ts)} · ${esc(r.action)} · ${esc(String(r.detail).slice(0, 140))}</div>`).join('') || '<p class="muted">None.</p>'}</details>
</section>`;
}

export function settingsPage() {
  const c = counts(), q = c.q;
  const watcherPaused = getState('watcher_paused', '0') === '1';
  const lastPoll = getState('last_poll_at', ''), pollOk = getState('last_poll_ok', '1') === '1';
  const pollAgeMin = lastPoll ? Math.round((Date.now() - Date.parse(lastPoll.replace(' ', 'T'))) / 60000) : null;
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
  const ramp = [0, 2, 4, 6, 8].map(d => { const x = new Date(Date.now() + d * 86_400_000); return `${ymd(x).slice(5)}: ${dailyCap(x)}`; }).join(' · ');
  const b = breakerState();
  return `<div class="settings">
<section><div class="sec">Sending</div>
 ${check(!q.paused, 'Send approved emails', q.paused ? 'Paused: approved emails wait in the queue.' : 'One at a time, paced like a person.', toggle(!q.paused, '/api/pause-sending', '{on:!this.checked}', 'Send approved emails'))}
 ${check(emailConfigured(), 'Gmail', emailConfigured() ? `${esc(config.gmailUser)} <span id="vmsg"></span>` : 'GMAIL_USER / GMAIL_APP_PASSWORD missing in .env', emailConfigured() ? '<button type="button" class="small" onclick="verify(this)">Test Login</button>' : '')}
 ${check(q.dryRun ? null : true, 'Dry run', q.dryRun ? 'On: nothing is really sent (DRY_RUN=true in .env)' : 'Off: emails really go out')}
 ${check(!stuck, 'Stuck sends', stuck ? `${stuck} email(s) stuck in “sending”` : 'None')}
 ${check(true, 'Daily cap', `${q.dailyCapSentToday} of ${q.cap} today · next days ${ramp}`)}
 ${check(true, 'Test email', 'A sample with a real resume, to your own address.', '<button type="button" class="small" onclick="testSend(this)">Send Test…</button>')}
 <div class="sec">Cc on every email</div>
 <div class="row"><input id="cc-emails" type="text" value="${esc(getCcEmails().join(', '))}" placeholder="name@example.com, another@example.com" style="flex:1"><button type="button" class="small" onclick="saveCc(this)">Save</button></div>
 <p class="foot" style="padding-left:0"><span id="cc-msg">Comma-separated. Overrides CC_EMAILS in .env.</span></p>
</section>
<section id="watcher"><div class="sec">Watcher</div>
 ${check(watcherPaused ? null : pollAgeMin !== null && pollAgeMin < 10 && pollOk, 'Watch nvoids', watcherPaused ? 'Paused: no new postings are read.' : lastPoll ? `Every ${config.pollSeconds}s · last check ${esc(lastPoll.slice(11, 16))} (${pollAgeMin} min ago)${pollOk ? '' : ', failed'}` : 'Never checked', toggle(!watcherPaused, '/api/pause-watcher', '{on:!this.checked}', 'Watch nvoids'))}
 ${check(b.until > Date.now() ? false : b.failures ? null : true, 'Circuit breaker', b.until > Date.now() ? `Open after ${b.failures} failed checks; retrying at ${new Date(b.until).toLocaleTimeString()}` : b.failures ? `${b.failures} failed check(s) in a row` : 'Closed: nvoids is reachable')}
 ${check(true, 'nvoids layout', getState('nvoids_layout', '') === 'old' ? 'Old site (job_details.jsp), handled' : getState('nvoids_layout', '') ? 'New site (j_details.jsp)' : 'Not checked yet')}
 ${check(true, 'Rescue missed postings', 'Read back the listing after the Mac slept. <span id="rmsg"></span>', '<input id="rh" type="number" min="1" max="48" value="6" style="width:46px" aria-label="Hours"><span class="sub">h</span><button type="button" class="small" onclick="doRescue(this)">Rescue</button>')}
 <div class="sec">Today</div>
 <a class="row" href="/sent"><span class="lbl">Sent</span><span class="val">${q.dailyCapSentToday} of ${q.cap} · ${c.week} this week · ${c.total} all time</span></a>
 <a class="row" href="/"><span class="lbl">Waiting for review</span><span class="val">${pendingCount(c)}</span></a>
 <a class="row" href="/scraped"><span class="lbl">Postings read</span><span class="val">${today.scraped} read · ${today.drafted} drafted · ${today.skipped} skipped${today.expired ? ` · ${today.expired} expired` : ''}</span></a>
</section>
${afterHours()}
<section><div class="sec">Data</div>
 ${check(resumes.length > 0, 'Resumes', resumes.length ? `${resumes.length}: ${resumes.map(r => esc(r.name)).join(', ')}` : `None found in ${esc(config.resumesDir)}`)}
 ${check(existsSync(join(ROOT, 'resume-lanes.json')) ? true : null, 'Resume lanes', 'resume-lanes.json')}
 ${check(errors24 ? null : true, 'Errors in the last 24 hours', `${errors24}`, '<a class="btn small" href="/logs">Log</a>')}
 ${check(true, 'Postings', 'Every posting read from nvoids and what was decided', '<a class="btn small" href="/scraped">Open</a>')}
 ${check(true, 'Database', `${dbSize} · ${n('SELECT COUNT(*) n FROM jobs')} postings · ${n('SELECT COUNT(*) n FROM applications')} drafts and emails`)}
 ${check(existsSync(HISTORY_PATH), 'Sent_History.md', existsSync(HISTORY_PATH) ? esc(HISTORY_PATH) : 'Not created yet', '<a class="btn small" href="/history">Open</a>')}
 ${check(true, 'Export (CSV)', '<a href="/export/applications.csv">Emails</a> · <a href="/export/jobs.csv">Postings</a> · <a href="/export/events.csv">Log</a> · <a href="/export/locks.csv">Locks</a> · <a href="/export/vendors.csv">Recruiter statuses</a>')}
</section>
${recruiters()}
</div>`;
}

// ── Log, Postings, Search, History ─────────────────────────────────────────
const ptitle = (title, right = '') => `<div class="filterbar"><h1 style="font:700 16px/22px var(--font);margin-right:8px">${title}</h1>${right}</div>`;
const eventRow = (e) => `<div class="row"><span class="dot ${e.level === 'error' ? 'bad' : e.level === 'warn' ? 'warn' : ''}"></span><span class="lbl"><span>${esc(e.message)}</span><span class="sub">${esc(e.ts)} · ${esc(e.type)}${e.job_id ? ` · #${e.job_id}` : ''}</span></span></div>`;

export function logsPage() {
  const rows = db.prepare(`SELECT * FROM events ORDER BY id DESC LIMIT 1500`).all();
  return ptitle('Log', `<input type="search" placeholder="Filter log" aria-label="Filter the log" data-filter="#lg > .row" style="width:320px"><span class="sp"></span><a class="btn small" href="/export/events.csv">Export</a>`)
    + `<div id="lg">${rows.map(eventRow).join('') || '<p class="muted">Nothing logged yet.</p>'}</div>`;
}

export function historyPage() {
  const text = existsSync(HISTORY_PATH) ? readFileSync(HISTORY_PATH, 'utf8') : 'Nothing sent yet.';
  return ptitle('Sent_History.md', `<span class="sub">${esc(HISTORY_PATH)}</span>`) + `<pre>${esc(text)}</pre>`;
}

// Postings: every posting the bot has read, with what it decided.
const SCRAPE_GROUPS = {
  drafted: ['Drafted / applied', ['pending_approval', 'queued', 'sent', 'held', 'sending', 'failed', 'expired', 'approved']],
  filtered: ['Filtered out', ['filtered_out']], low: ['Low resume fit', ['low_match']], noemail: ['No email', ['no_email']],
  skipped: ['Skipped by you', ['skipped']], error: ['Errors', ['error', 'no_resume']], waiting: ['Not read yet', ['new']],
};
export function scrapedPage({ show = '', day = 'today', q = '' } = {}) {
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
                           FROM (SELECT id, source, url, title, company, posted_raw, location_jd, location_listed, recruiter_email, status, status_reason, match_score, ranking_json
                                 FROM jobs WHERE ${where} ORDER BY id DESC LIMIT 1000) j LEFT JOIN applications a ON a.job_id = j.id
                           ORDER BY j.id DESC`).all(...terms.map(likeTerm));
  const url = (o) => '/scraped?' + new URLSearchParams({ show, day, q, ...o }).toString();
  const chip = (on, href, label) => `<a href="${esc(href)}"${on ? ' class="on" aria-current="true"' : ''}>${label}</a>`;
  const open = (r) => !r.app_id ? '' : ['draft', 'held', 'failed', 'queued'].includes(r.app_status) ? `<a href="/?open=${r.app_id}">Open in Queue</a>` : `<a href="/sent?open=${r.app_id}">View Email</a>`;
  return ptitle('Postings', `<form method="get" action="/scraped" style="margin:0"><input type="hidden" name="show" value="${esc(show)}"><input type="hidden" name="day" value="${esc(day)}"><input type="search" name="q" value="${esc(q)}" placeholder="Filter postings" aria-label="Filter postings" style="width:260px"></form>
  <div class="chips">${chip(day === 'hour', url({ day: 'hour' }), 'Last hour')}${chip(day === 'today', url({ day: 'today' }), 'Today')}${chip(day === 'all', url({ day: 'all' }), 'All time')}</div><span class="sp"></span><a class="btn small" href="/export/jobs.csv">Export</a>`)
    + `<div class="filterbar chips" role="group" aria-label="Show">${chip(!show, url({ show: '' }), `All <b>${total}</b>`)}${Object.entries(SCRAPE_GROUPS).map(([k, [label, sts]]) => chip(show === k, url({ show: k }), `${label} <b>${sum(r => !r.manual && sts.includes(r.status))}</b>`)).join('')}${chip(show === 'manual', url({ show: 'manual' }), `Manual <b>${manualCount}</b>`)}</div>`
    + rows.map(r => {
      const ranking = JSON.parse(r.app_ranking_json ?? r.ranking_json ?? '[]');
      const sel = ranking.find(x => x.folder === r.resume_folder) ?? ranking[0];
      const score = r.app_match_score ?? r.match_score;
      const missing = r.status === 'low_match' && sel?.missing?.length ? ` · missing ${sel.missing.slice(0, 10).map(esc).join(', ')}${sel.missing.length > 10 ? '…' : ''}` : '';
      const action = `${open(r)}${r.status === 'low_match' ? ` <button type="button" class="small" onclick="applyAnyway(${r.id},this)" title="Draft it with your best resume, whatever the match. It still waits in the Queue for your approval.">${twoLabel('Apply Anyway', 'Drafting…')}</button>` : ''}`;
      return `<div class="row"><span class="lbl"><span class="one">${postingLink(r)}</span>
       <span class="sub one">#${r.id} · ${esc((r.posted_raw || '').replace(/\s+/g, ' ').trim())}${r.company ? ' · ' + esc(r.company) : ''}${(r.location_jd || r.location_listed) ? ' · ' + esc(r.location_jd || r.location_listed) : ''}${r.recruiter_email ? ' · ' + esc(r.recruiter_email) : ''}</span>
       <span class="sub one">${esc(r.status.replace(/_/g, ' '))}${r.status_reason ? ` · ${esc(r.status_reason)}` : ''}${missing}</span></span>
       ${score != null ? `<span class="val">${score}%</span>` : ''}${action ? `<span class="nw">${action}</span>` : ''}</div>`;
    }).join('') + (rows.length ? '' : '<p class="muted">Nothing here for this filter.</p>') + (rows.length >= 1000 ? '<p class="foot">Showing the newest 1000. Narrow it with the filter.</p>' : '');
}

// Search: job/manual numbers, titles, recruiter names and emails, companies, phone numbers (digits only, so
// "212-555-0123" = "(212) 555 0123"), the JD, subjects and bodies, vendor locks and the log. Exact phrase first,
// then every word anywhere.
const SEARCH_STATUS = { draft: 'draft', queued: 'queued', sending: 'sending', sent: 'sent', held: 'held', failed: 'failed', skipped: 'skipped', expired: 'expired (not sent)' };
export function searchPage(qRaw) {
  const q = String(qRaw ?? '').trim().slice(0, 200);
  if (!q) return ptitle('Search') + '<p class="muted">Press ⌘K and type an email, name, phone number, company, job title or job number.</p>';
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
  return ptitle('Search', `<span class="muted">Results for <b>${esc(q)}</b>${how ? ` (${how})` : ''}</span>`)
    + (jobRows.length ? `<div class="sec">Jobs and emails <span class="aside">${plus(jobRows.length, 300)}</span></div>` + jobRows.map(j => {
      const who = [j.recruiter_name, j.to_email || j.recruiter_email, j.company].filter(Boolean).map(esc).join(' · ');
      const status = `${esc(SEARCH_STATUS[j.app_status] ?? String(j.status ?? '').replace(/_/g, ' '))}${j.sent_at ? ` · sent ${esc(j.sent_at)}` : ''}${j.resume_folder ? ` · ${esc(j.resume_folder)} (${j.match_score ?? '?'}%)` : ''} · scraped ${esc(j.scraped_at)}`;
      return `<div class="row"><span class="lbl"><span>${j.source === 'manual' ? '<span class="tag">Manual</span> ' : ''}${esc(j.title)}</span><span class="sub one">#${j.id}${who ? ` · ${who}` : ''}</span><span class="sub one">${status}</span>${snippet(j)}</span><span class="nw">${link(j)}</span></div>`;
    }).join('') : '')
    + (locks.length ? `<div class="sec">Resume locks <span class="aside">${locks.length}</span></div>` + locks.map(l => `<div class="row"><span class="lbl"><span>${esc(lockLabel(l))}</span><span class="sub">${esc(l.resume_folder)}${l.reason ? ` · ${esc(l.reason)}` : ''}</span></span><a href="/settings">Manage</a></div>`).join('') : '')
    + (events.length ? `<div class="sec">Log entries <span class="aside">${plus(events.length, 50)}</span></div>` + events.map(eventRow).join('') : '')
    + (!jobRows.length && !locks.length && !events.length ? `<p class="muted">Nothing found for “${esc(q)}”.</p>` : '');
}
