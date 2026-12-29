// Small navigation behaviours every page shares.
import { closest, plainClick } from '../core/dom.js';

// Remember where you are, so a landing on "/" with no referrer (an installed app relaunching, a hard refresh of the
// bare address) resumes where you left off. Any in-app link to "/" carries a referrer, so a deliberate trip home is
// never overridden.
const LAST_PAGE_KEY = 'runnerLastPage';
const page = document.body.dataset.page;
try {
  const here = location.pathname + location.search;
  if (page && page !== 'home') localStorage.setItem(LAST_PAGE_KEY, here);
  else if (page === 'home' && !document.referrer) {
    const last = localStorage.getItem(LAST_PAGE_KEY);
    if (last && last !== '/' && last !== here) location.replace(last);
  }
} catch { /* storage blocked: always start at home */ }

// A pressed tab is marked as the current one at once, and stays so while its page loads. Otherwise its pill lights up on
// the press, fades on release and lights up again with the new page, which looks like a double click.
const currentTab = document.querySelector('a.tab-button[aria-current="page"]');
function markTab(tab) {
  for (const other of document.querySelectorAll('a.tab-button[aria-current="page"]')) other.removeAttribute('aria-current');
  tab?.setAttribute('aria-current', 'page');
}
document.addEventListener('click', (event) => {
  const tab = closest(event.target, 'a.tab-button');
  if (tab && plainClick(event)) markTab(tab);
});
// Back to this page, kept by the browser as it was left: its own tab is the current one again.
addEventListener('pageshow', (event) => { if (event.persisted) markTab(currentTab); });

// Back links: when the link is the page you just came from, go back in history instead, so that page returns as you
// left it (scroll position, open folds, filters). Otherwise it is an ordinary link.
document.addEventListener('click', (event) => {
  const link = closest(event.target, 'a[data-back]');
  if (!link || !plainClick(event)) return;
  try {
    const from = new URL(document.referrer);
    const to = new URL(link.href);
    if (from.origin === location.origin && from.pathname + from.search === to.pathname + to.search && history.length > 1) {
      event.preventDefault();
      history.back();
    }
  } catch { /* no referrer: follow the link */ }
});
