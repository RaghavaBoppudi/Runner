// The fixed searches on the job boards you'd otherwise check by hand. Links only: nothing is fetched from the boards.
import { DICE_SEARCHES, diceSearchUrl } from '../../../sources/dice/search.js';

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

/** The boards, in the order the page lists them. Each search carries its index, which is what the page sends to open it. */
const BOARDS_LIST = [
  {
    id: 'dice', name: 'Dice', sub: 'Posted today · Third Party',
    note: 'Machine Learning Engineer also covers AI/ML Engineer and ML Engineer (Dice returns the same jobs). Most Third Party posts are Easy Apply, so Apply happens on Dice; postings that link out show “Apply on company site” there.',
    searches: DICE_SEARCHES.map(([label, q]) => [label, diceSearchUrl(q)]),   // one per search Runner reads (src/sources/dice/search.js)
  },
  {
    id: 'insightglobal', name: 'InsightGlobal', sub: 'Contract · newest first (no date filter)',
    note: 'No date filter on Insight Global: stop at the first post that isn’t today. Includes INTL / India / LATAM roles. Apply goes to Insight Global’s own form.',
    searches: [['Machine Learning', insightGlobalUrl('machine-learning')], ['LLM', insightGlobalUrl('llm')], ['Generative AI', insightGlobalUrl('generative-ai')], ['MLOps', insightGlobalUrl('mlops')]],
  },
  {
    id: 'indeed', name: 'Indeed', sub: 'Last 3 days · Contract · newest first',
    note: 'Indeed may ask you to verify you’re human first. No Third Party filter, so direct-client contracts show too; many posts repeat Dice and staffing-firm listings.',
    searches: TERMS.map(([label, q]) => [label, indeedUrl(q)]),
  },
  {
    id: 'monster', name: 'Monster', sub: 'Today · United States',
    note: 'Monster has no contract filter, so full-time roles are mixed in. Apply is either Monster’s Instant Apply or the company’s site.',
    searches: TERMS.map(([label, q]) => [label, monsterUrl(q)]),
  },
];
const LINKS = BOARDS_LIST.flatMap((b) => b.searches.map(([, url]) => url));
export const BOARDS = BOARDS_LIST.map((b) => ({ ...b, searches: b.searches.map(([label, url]) => ({ label, url, index: LINKS.indexOf(url) })) }));

/** The board search at index i, or null: the only URLs /api/open-board will open. */
export const boardLink = (i) => (Number.isInteger(i) && LINKS[i] ? LINKS[i] : null);

export const OPENS_IN_FIREFOX = 'Opens in Firefox (⌘-click: default browser)';
