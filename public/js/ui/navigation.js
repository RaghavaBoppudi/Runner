// Small navigation behaviours every page shares.
import { closest, plainClick } from '../core/dom.js';

// A pressed section is marked as the current one at once, and stays so while its page loads. Otherwise its highlight lights up on
// the press, fades on release and lights up again with the new page, which looks like a double click.
const currentTab = document.querySelector('a.sidebar__item[aria-current="page"]');
function markTab(tab) {
  for (const other of document.querySelectorAll('a.sidebar__item[aria-current="page"]')) other.removeAttribute('aria-current');
  tab?.setAttribute('aria-current', 'page');
}
document.addEventListener('click', (event) => {
  const tab = closest(event.target, 'a.sidebar__item');
  if (tab && !tab.matches('.sidebar__home') && plainClick(event)) markTab(tab);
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
