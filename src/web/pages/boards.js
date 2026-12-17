// Boards: Apply on Dice (Dice jobs Runner read and matched that have no recruiter email), then fixed searches on the
// job boards you'd otherwise check by hand. Links only: nothing is fetched from the boards. A plain click asks the
// server to open the search in Firefox (/api/open-board), which can only open one of these fixed links, by index.
import { config } from '../../core/config.js';
import { getState } from '../../core/db.js';
import { DICE_SEARCHES, diceApplyList, diceSearchUrl } from '../../sources/dice.js';
import { libraryNames, liveRanking } from '../../matching/resumes.js';
import { cleanTitle, postedWhen } from '../format.js';
import { EL, EVENT, action, esc, joinParts } from '../html.js';
import { icon } from '../icons.js';

// Insight Global has no date filter and a loose keyword search, so: single terms, Contract only, newest first.
const insightGlobalUrl = (slug) => `https://insightglobal.com/jobs/search/all/${slug}?${new URLSearchParams({ jobTypes: 'Contract', sortBy: 'mostRecent', page: '1', size: '50' })}`;
// Indeed: last 3 days, Contract, newest first, nationwide. Quotes keep multi-word terms together.
// Each of these was a way to get "no results": l='United States' (Indeed wants a city, ZIP, "Remote" or nothing, and an
// unparsed location returns zero jobs), the contract filter packed into sc= (jt=contract is the plain filter), and a
// 24-hour window on top of an exact phrase and Contract (Indeed's day buckets are 1, 3, 7, 14; 1 is too thin for niche contracts).
const indeedUrl = (q) => `https://www.indeed.com/jobs?${new URLSearchParams({ q, l: '', jt: 'contract', fromage: '3', sort: 'date' })}`;
// Monster: today only, United States (otherwise it guesses a city and searches around it). No contract filter.
const monsterUrl = (q) => `https://www.monster.com/jobs/search?${new URLSearchParams({ q, where: 'United States', page: '1', recency: 'today' })}`;

const TERMS = [['Machine Learning Engineer', '"machine learning engineer"'], ['AI Engineer', '"AI engineer"'], ['LLM', 'LLM'], ['Generative AI', '"generative AI"'], ['MLOps', 'MLOps']];

const BOARDS = [
  {
    name: 'Dice', sub: 'Posted today · Third Party',
    note: 'Machine Learning Engineer also covers AI/ML Engineer and ML Engineer (Dice returns the same jobs). Most Third Party posts are Easy Apply, so Apply happens on Dice; postings that link out show “Apply on company site” there.',
    searches: DICE_SEARCHES.map(([label, q]) => [label, diceSearchUrl(q)]),   // one per search Runner reads (src/sources/dice.js)
  },
  {
    name: 'InsightGlobal', sub: 'Contract · newest first (no date filter)',
    note: 'No date filter on Insight Global: stop at the first post that isn’t today. Includes INTL / India / LATAM roles. Apply goes to Insight Global’s own form.',
    searches: [['Machine Learning', insightGlobalUrl('machine-learning')], ['LLM', insightGlobalUrl('llm')], ['Generative AI', insightGlobalUrl('generative-ai')], ['MLOps', insightGlobalUrl('mlops')]],
  },
  {
    name: 'Indeed', sub: 'Last 3 days · Contract · newest first',
    note: 'Indeed may ask you to verify you’re human first. No Third Party filter, so direct-client contracts show too; many posts repeat Dice and staffing-firm listings.',
    searches: TERMS.map(([label, q]) => [label, indeedUrl(q)]),
  },
  {
    name: 'Monster', sub: 'Today · United States',
    note: 'Monster has no contract filter, so full-time roles are mixed in. Apply is either Monster’s Instant Apply or the company’s site.',
    searches: TERMS.map(([label, q]) => [label, monsterUrl(q)]),
  },
];
const LINKS = BOARDS.flatMap((b) => b.searches.map(([, url]) => url));

/** The board search at index i, or null: the only URLs /api/open-board will open. */
export const boardLink = (i) => (Number.isInteger(i) && LINKS[i] ? LINKS[i] : null);

const OPENS_IN_FIREFOX = 'Opens in Firefox (⌘-click: default browser)';

// ── Apply on Dice ───────────────────────────────────────────────────────────
// done: 'applied' (Undo) or 'skipped' (Restore): a finished row, with its one way back.
function diceRow(job, done = false, names = null) {
  const best = done ? null : liveRanking(JSON.parse(job.ranking_json ?? '[]'), names ?? libraryNames())[0];   // never a resume deleted since it was matched
  const meta = joinParts([job.company, job.location_jd || job.location_listed, postedWhen(job), job.apply_kind === 'easy' ? 'Easy Apply' : 'Apply on company site'].map((p) => p && esc(p)));
  const resume = best && !done
    ? `<span class="dice-job__resume"><button type="button" class="btn btn--small btn--ghost" title="Show this resume in Finder" ${action('post', `/api/dice/${job.id}/resume`, {}, EL)}>${esc(best.folder)}</button><span class="muted">${best.score}% match</span></span>`
    : '';
  const actions = done
    ? `<button type="button" class="btn btn--small btn--ghost" title="${done === 'skipped' ? 'Put it back in Apply on Dice' : 'Not applied after all: back in Apply on Dice'}" ${action('post', `/api/dice/${job.id}/undo`, {}, EL)}>${done === 'skipped' ? 'Restore' : 'Undo'}</button>`
    : `<button type="button" class="btn btn--small" ${action('post', `/api/dice/${job.id}/skip`, {}, EL)}>Skip</button><button type="button" class="btn btn--small btn--primary" ${action('post', `/api/dice/${job.id}/applied`, {}, EL)}>Applied</button>`;
  return `<div class="setting dice-job">
  <span class="setting__text"><a href="${esc(job.url)}" target="_blank" rel="noopener noreferrer" ${action('openDice', EVENT, job.id)} title="${OPENS_IN_FIREFOX}">${esc(cleanTitle(job.title))}</a><span class="setting__detail">${meta}</span></span>
  ${resume}<span class="dice-job__actions">${actions}</span>
</div>`;
}

function applyOnDice() {
  if (!config.diceWatch) return '';
  const { rows, applied, skipped } = diceApplyList();
  const names = libraryNames();
  const last = getState('dice_last_poll_at');
  const sub = last ? `Checked ${esc(last.slice(11, 16))} · jobs with a recruiter email go to Drafts instead` : 'First check runs a minute after Runner starts';
  const finished = (label, list, kind) => (list.length ? `<details class="disclosure"><summary>${label} (${list.length})</summary>${list.map((j) => diceRow(j, kind)).join('')}</details>` : '');
  return `<section class="card board board--wide" aria-labelledby="dice-title">
  <header class="board__head"><h2 id="dice-title">Apply on Dice</h2><span class="muted">${sub}</span></header>
  ${rows.length ? rows.map((j) => diceRow(j, false, names)).join('') : '<p class="muted">Nothing to apply to right now.</p>'}
  ${finished('Applied today', applied, 'applied')}
  ${finished('Skipped', skipped, 'skipped')}
</section>`;
}

export function boardsPage() {
  let index = 0;
  const boards = BOARDS.map((b, n) => `<section class="card board" aria-labelledby="board-${n}">
  <header class="board__head"><h2 id="board-${n}">${esc(b.name)}</h2><span class="muted">${esc(b.sub)}</span></header>
  <ul class="board__links" role="list">${b.searches.map(([label, url]) => `<li><a class="board__link" href="${esc(url)}" target="_blank" rel="noopener noreferrer" ${action('openBoard', EVENT, index++)} title="${OPENS_IN_FIREFOX}"><span>${esc(label)}</span>${icon('external')}</a></li>`).join('')}</ul>
  <p class="board__note">${esc(b.note)}</p>
</section>`).join('');
  return `<h1 class="page-title">Boards</h1>
${applyOnDice()}
<p class="lede">Today’s searches on each board. Opens in Firefox; ⌘-click opens your default browser.</p>
<div class="board-grid">${boards}</div>`;
}
