// The frame around every dashboard page: the sidebar, the attention banner, the activity heatmap (at the bottom, so the
// jobs come first; Home has its own place for it), the status line, and the floating "new email from a JD" button.
//
// Calm by design: nothing in the frame moves or counts. Anything that needs you (mail not connected, sending paused,
// a failed send) is said once, in the banner, with a link to where it is fixed.
import { config, emailConfigured } from '../core/config.js';
import { getState } from '../core/db.js';
import { runnerKind } from '../core/runner-art.js';
import { diceHealth } from '../sources/dice/watcher.js';
import { nvoidsHealth } from '../sources/nvoids/site.js';
import { watcherPaused } from '../sources/paused.js';
import { activityHeatmap } from './components/activity-heatmap.js';
import { SECTIONS, sidebar } from './components/sidebar.js';
import { hasStatusLine, statusLine } from './components/status-line.js';
import { documentHead } from './document.js';
import { esc, plural } from './html.js';
import { icon } from './icons.js';
import { counts } from './queries.js';

const isSection = (page) => SECTIONS.some((s) => s.page === page);

const TITLES = {
  queue: 'Drafts', sent: 'Sent', boards: 'Boards', recruiters: 'Recruiters', submissions: 'Submissions', settings: 'Settings', logs: 'Log',
  scraped: 'Postings', search: 'Search', history: 'Sent history',
};

/** Only what needs attention, each linking to where it is fixed. Empty when all is well. */
function attentionItems(c, noNewPostings) {
  const items = [];
  const bad = (href, text) => items.push(`<a class="text-bad" href="${href}">${esc(text)}</a>`);
  if (!emailConfigured()) bad('/settings#mail', `${config.mail.name} is not connected`);
  if (getState('last_poll_ok', '1') !== '1') bad('/logs?level=error', 'The last nvoids check failed');
  if (nvoidsHealth.problem()) bad('/logs?level=error', nvoidsHealth.problem());
  if (diceHealth.problem()) bad('/logs?level=error', diceHealth.problem());
  else if (config.diceWatch && !noNewPostings && getState('dice_last_poll_ok') === '0') bad('/logs?level=error', 'The last Dice check failed');
  if (c.failed) bad('/queue', `${plural(c.failed, 'email')} failed to send`);
  if (noNewPostings) items.push('<a href="/settings#sources">The nvoids watcher is paused</a>');
  if (c.queue.dryRun) items.push('<a href="/settings#sending">Dry run: nothing is really sent</a>');
  if (c.queue.paused) items.push('<a href="/settings#sending">Sending is paused</a>');
  return items;
}

/**
 * A whole page. page: which page this is (marks it in the sidebar and picks the title); body: the page's HTML;
 * script: the page's own module in public/js/pages/, if it has one.
 */
export function layout(page, body, { script = '' } = {}) {
  const c = counts();
  const noNewPostings = watcherPaused();
  const attention = attentionItems(c, noNewPostings);

  // The heatmap is history, not work: it sits below the page, out of the way of the jobs.
  return `${documentHead({
    title: TITLES[page] ? `${TITLES[page]} · Runner` : 'Runner',
    page,
    runner: runnerKind(config),
    bodyData: { 'send-paused': c.queue.paused ? 1 : 0, 'dry-run': c.queue.dryRun ? 1 : 0, 'watcher-paused': noNewPostings ? 1 : 0 },
  })}<a class="skip-link" href="#main">Skip to content</a>
${sidebar(page)}
<main id="main" class="app-main"><div class="container">
${attention.length ? `<div class="banner" role="status">${attention.join('')}</div>` : ''}
<div class="page">${body}</div>
${isSection(page) ? `<footer class="app-footer">${activityHeatmap()}</footer>` : ''}
</div></main>
${hasStatusLine(body) ? '' : statusLine()}
<button type="button" class="fab" data-open-paste aria-label="New email from a job description" title="New email from a job description (or paste one anywhere)">${icon('pen')}</button>
${script ? `<script type="module" src="/static/js/pages/${script}.js"></script>` : ''}
</body>
</html>`;
}

export const notFound = (text) => `<div class="empty-state"><h1>Not found</h1><p>${text}</p><p><a href="/queue">Go to Drafts</a></p></div>`;
