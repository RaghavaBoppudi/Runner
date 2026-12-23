// The frame around every dashboard page: header, the attention banner, the section tabs, the activity heatmap (at the
// bottom, so the jobs come first), and the floating "new email from a JD" button.
//
// Calm by design: nothing in the frame moves or counts. Anything that needs you (mail not connected, sending paused,
// a failed send) is said once, in the banner, with a link to where it is fixed.
import { config, emailConfigured } from '../core/config.js';
import { getState } from '../core/db.js';
import { updateStatus } from '../core/updates.js';
import { rematchStatus } from '../drafts/rematch.js';
import { DICE_PROBLEM } from '../sources/dice/watcher.js';
import { activityHeatmap } from './components/activity-heatmap.js';
import { documentHead } from './document.js';
import { action, EL, esc, plural } from './html.js';
import { icon } from './icons.js';
import { counts } from './queries.js';

/** The five sections, reachable from the home tiles and from the tab row on each of them. */
export const SECTIONS = [
  { page: 'queue', href: '/queue', label: 'Drafts', icon: 'inbox' },
  { page: 'sent', href: '/sent', label: 'Sent', icon: 'send' },
  { page: 'boards', href: '/boards', label: 'Boards', icon: 'boards' },
  { page: 'recruiters', href: '/recruiters', label: 'Recruiters', icon: 'people' },
  { page: 'submissions', href: '/submissions', label: 'Submissions', icon: 'submissions' },
];
const isSection = (page) => SECTIONS.some((s) => s.page === page);

const TITLES = {
  queue: 'Drafts', sent: 'Sent', boards: 'Boards', recruiters: 'Recruiters', submissions: 'Submissions', settings: 'Settings', logs: 'Log',
  scraped: 'Postings', search: 'Search', history: 'Sent history',
};

const sectionTabs = (active) => `<nav class="section-tabs" aria-label="Sections">${SECTIONS.map((s) =>
  `<a href="${s.href}"${s.page === active ? ' aria-current="page"' : ''}>${icon(s.icon)}<span>${s.label}</span></a>`).join('')}</nav>`;

/** Only what needs attention, each linking to where it is fixed. Empty when all is well. */
function attentionItems(c, watcherPaused) {
  const items = [];
  const bad = (href, text) => items.push(`<a class="text-bad" href="${href}">${esc(text)}</a>`);
  if (!emailConfigured()) bad('/settings', `${config.mail.name} is not connected`);
  if (getState('last_poll_ok', '1') !== '1') bad('/logs?level=error', 'The last nvoids check failed');
  const sourceProblem = getState('source_problem', '');
  if (sourceProblem) bad('/logs?level=error', sourceProblem);
  const diceProblem = getState(DICE_PROBLEM, '');
  if (diceProblem) bad('/logs?level=error', diceProblem);
  else if (config.diceWatch && !watcherPaused && getState('dice_last_poll_ok') === '0') bad('/logs?level=error', 'The last Dice check failed');
  if (c.failed) bad('/queue', `${plural(c.failed, 'email')} failed to send`);
  if (watcherPaused) items.push('<a href="/settings">The nvoids watcher is paused</a>');
  if (c.queue.paused) items.push('<a href="/settings">Sending is paused</a>');
  return items;
}

/** Re-match progress beside Refresh while it runs ("Re-matching… 42/116"), with Stop. Updated in place by the page. */
function rematchProgress() {
  const r = rematchStatus();
  if (!r.running) return '';
  return `<span class="pill" data-rematch-text>${r.stopping ? 'Stopping…' : 'Re-matching…'} ${r.done}/${r.total}</span>`
    + `<button type="button" class="btn btn--small btn--ghost" data-rematch-stop ${action('stopRematch', EL)}>Stop</button>`;
}

function header(c) {
  return `<header class="app-header"><div class="app-header__inner container">
  <a class="brand" href="/">Runner</a>
  <button type="button" class="header-search" data-open-palette aria-keyshortcuts="Meta+K" title="Search and commands (⌘K)">${icon('search')}<span>Search…</span></button>
  <div class="app-header__actions">
    ${c.queue.dryRun ? '<a class="pill pill--warn" href="/settings" title="Approved emails go through every step, but nothing is really sent. Turn it off in Settings.">Dry run</a>' : ''}
    ${rematchProgress()}
    <span class="pill js-refresh-status" role="status"></span>
    ${rematchStatus().running ? '' : `<button type="button" class="btn btn--icon" data-rescan ${action('rescanResumes', EL)} aria-label="Rescan resumes" title="Rescan resumes: re-match every waiting draft and Dice posting against your resume folder">${icon('rescan')}</button>`}
    <button type="button" class="btn btn--icon" data-refresh ${action('refreshAll', EL)} aria-label="Refresh" title="Check nvoids and Dice for new postings">${icon('refresh')}</button>
    <a class="btn btn--icon" href="/settings" aria-label="Settings" title="Settings">${icon('settings')}</a>
  </div>
</div></header>`;
}

/**
 * A whole page. page: which page this is (marks the current tab and picks the title); body: the page's HTML;
 * script: the page's own module in public/js/pages/, if it has one.
 */
export function layout(page, body, { script = '' } = {}) {
  const c = counts();
  const watcherPaused = getState('watcher_paused', '0') === '1';
  const attention = attentionItems(c, watcherPaused);
  // A pending update is offered once per browser session, on whichever page opens first (public/js/ui/update-offer.js).
  const u = updateStatus();
  const update = u.state === 'available' ? `${plural(u.behind, 'new change')}${u.latest ? `, latest: “${u.latest}”` : ''}` : '';
  const top = page === 'home' || isSection(page);

  // The banner comes first and the tabs follow on the sections only, so moving between pages shifts nothing above the
  // page's own content. The heatmap is history, not work: it sits below the page, out of the way of the jobs.
  return `${documentHead({
    title: TITLES[page] ? `${TITLES[page]} · Runner` : 'Runner',
    page,
    bodyData: { 'send-paused': c.queue.paused ? 1 : 0, 'dry-run': c.queue.dryRun ? 1 : 0, 'watcher-paused': watcherPaused ? 1 : 0, update },
  })}<a class="skip-link" href="#main">Skip to content</a>
${header(c)}
<main id="main" class="app-main"><div class="container">
${attention.length ? `<div class="banner" role="status">${attention.join('')}</div>` : ''}
${isSection(page) ? sectionTabs(page) : ''}
<div class="page">${body}</div>
${top ? `<footer class="app-footer">${activityHeatmap()}</footer>` : ''}
</div></main>
<button type="button" class="fab" data-open-paste aria-label="New email from a job description" title="New email from a job description (or paste one anywhere)">${icon('pen')}</button>
${script ? `<script type="module" src="/static/js/pages/${script}.js"></script>` : ''}
</body>
</html>`;
}

export const notFound = (text) => `<div class="empty-state"><h1>Not found</h1><p>${text}</p><p><a href="/queue">Go to the Queue</a></p></div>`;
