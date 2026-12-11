// Log: All / Warnings / Errors filter this page in place. The address is updated with replaceState, never a new
// history entry, so Back leaves the Log instead of stepping back through each level tried. Markup: src/web/pages/logs.js.
import { getJSON } from '../core/api.js';
import { closest } from '../core/dom.js';

const levels = document.querySelector('.log-levels');
const entries = document.getElementById('log-entries');
const filterBox = document.getElementById('log-filter');
let request = null;

levels.addEventListener('click', async (event) => {
  const link = closest(event.target, 'a');
  if (!link || link.hasAttribute('aria-current') || event.metaKey || event.ctrlKey) return;
  event.preventDefault();
  const href = link.getAttribute('href');
  for (const tab of levels.querySelectorAll('a')) {
    if (tab === link) tab.setAttribute('aria-current', 'true'); else tab.removeAttribute('aria-current');
  }
  request?.abort();
  request = new AbortController();
  try {
    const { body } = await getJSON(href.replace('/logs', '/logs/rows'), { signal: request.signal });
    entries.innerHTML = body;
    history.replaceState(history.state, '', href);
    filterBox.dispatchEvent(new Event('input', { bubbles: true }));   // keep the typed filter applied
  } catch (error) {
    if (error.name !== 'AbortError') location.href = href;
  }
});
