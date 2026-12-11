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
