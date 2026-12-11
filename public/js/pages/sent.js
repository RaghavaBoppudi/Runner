// Sent: every email that left the Queue, in one folding card. Click an email to open it in place, exactly as it went
// out; click it again (or Esc) to fold it. Typing in the search box filters the list in place, and the query stays in
// the address so a reload or Back keeps it. ↑ ↓ move. Markup: src/web/pages/sent.js.
import { getJSON } from '../core/api.js';
import { closest, dialogOpen, plainClick, typingIn } from '../core/dom.js';
import { collapse, grow } from '../ui/motion.js';

const search = document.getElementById('sent-search');
const list = document.getElementById('sent-list');
const card = list.closest('details');
const heading = card.querySelector('.fold__title');
const countText = card.querySelector('.fold__summary');

let current = null;   // the open row
let detail = null;    // its expanded email
let searchTimer = 0;
let searchRequest = null;
let lastList = list.innerHTML;

const pageUrl = (query, id) => {
  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (id) params.set('open', id);
  return `/sent${params.size ? `?${params}` : ''}`;
};
const rows = () => [...list.querySelectorAll('.list-row')];

/** animate: fold the open email away (clicking it again, Esc). Moving to another email swaps at once. */
function close(animate = false) {
  const open = detail;
  current?.classList.remove('is-active');
  if (open) { if (animate) collapse(open, () => open.remove()); else open.remove(); }
  current = null;
  detail = null;
  history.replaceState(history.state, '', pageUrl(search.value.trim()));
}

async function open(row, scroll) {
  if (!row) return;
  if (row === current) { close(true); return; }
  close();
  card.open = true;
  row.classList.add('is-active');
  current = row;
  const mine = document.createElement('div');
  mine.className = 'list-row__detail';
  mine.dataset.for = row.dataset.id;
  mine.innerHTML = '<p class="empty-state empty-state--small">Loading…</p>';
  detail = mine;
  row.after(mine);
  history.replaceState(history.state, '', pageUrl(search.value.trim(), row.dataset.id));
  if (scroll) row.scrollIntoView({ block: scroll });
  try {
    const { html } = await getJSON(`/api/card/${row.dataset.id}?view=sent`);
    if (detail !== mine) return;
    const fromHeight = mine.getBoundingClientRect().height;
    mine.innerHTML = html;
    grow(mine, fromHeight);
  } catch {
    if (detail === mine) mine.innerHTML = '<p class="empty-state empty-state--small">Could not load this email.</p>';
  }
}

list.addEventListener('click', (event) => {
  if (closest(event.target, 'button')) return;   // Stop and Edit on a waiting email is its own action
  const row = closest(event.target, '.list-row');
  if (!row || !plainClick(event)) return;          // ⌘-click opens the email's own page in a new tab
  event.preventDefault();
  open(row);
});
card.addEventListener('toggle', () => { if (!card.open) close(); });

document.addEventListener('keydown', (event) => {
  if (dialogOpen()) return;
  if (event.key === 'Escape') { if (typingIn(event.target)) event.target.blur(); else if (current) close(true); return; }
  if (typingIn(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
  const all = rows();
  const i = all.indexOf(current);
  if (event.key === 'ArrowDown') { event.preventDefault(); open(all[Math.min(all.length - 1, i + 1)], 'nearest'); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); open(all[Math.max(0, i - 1)], 'nearest'); }
});

search.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    searchTimer = 0;
    const query = search.value.trim();
    searchRequest?.abort();
    searchRequest = new AbortController();
    try {
      const reply = await getJSON(`/sent/rows?q=${encodeURIComponent(query)}`, { signal: searchRequest.signal });
      current = null;
      detail = null;
      list.innerHTML = lastList = reply.list;
      countText.textContent = reply.count;
      heading.textContent = query ? 'Results' : 'All sent emails';
      if (query) card.open = true;
      history.replaceState(history.state, '', pageUrl(query));
    } catch (error) {
      if (error.name !== 'AbortError') countText.textContent = 'Search failed';
    }
  }, 180);
});

// Sends keep happening while the page is open: every 15 s (and on returning to the tab) the meters, the count and the
// list catch up. The list is not redrawn while an email is open or a search is being typed.
async function catchUp() {
  if (document.visibilityState !== 'visible' || searchTimer) return;
  const query = search.value.trim();
  let reply;
  try { reply = await getJSON(`/sent/rows?q=${encodeURIComponent(query)}`); } catch { return; }
  if (query !== search.value.trim()) return;   // typed meanwhile: the search answers instead
  const meters = document.getElementById('send-meters');
  if (meters && reply.stats) meters.outerHTML = reply.stats;
  countText.textContent = reply.count;
  if (!current && reply.list !== lastList) list.innerHTML = lastList = reply.list;
}
setInterval(catchUp, 15_000);
document.addEventListener('visibilitychange', catchUp);

// A link to one email (?open=id) arrives with it already open, drawn by the server: adopt it rather than redraw it.
const wanted = new URLSearchParams(location.search).get('open');
const drawn = wanted && list.querySelector(`.list-row__detail[data-for="${wanted}"]`);
if (drawn) {
  current = drawn.previousElementSibling;
  detail = drawn;
  current.scrollIntoView({ block: 'start' });
} else if (wanted) {
  open(list.querySelector(`.list-row[data-id="${wanted}"]`), 'start');
}
