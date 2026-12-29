// Sent: the list on the left, the picked email on the right, exactly as it went out. Esc or Close goes back to the
// overview. Typing in the search box filters the list in place, and the query and the open email stay in the address, so
// a reload or Back keeps them. ↑ ↓ move. Markup: src/web/pages/sent.js.
import { getJSON } from '../core/api.js';
import { closest, dialogOpen, plainClick, typingIn } from '../core/dom.js';
import { enter } from '../ui/motion.js';

const reader = document.getElementById('sent-reader');
const search = document.getElementById('sent-search');
const list = document.getElementById('sent-list');
const email = document.getElementById('sent-email');
const countText = document.getElementById('sent-count');

let openId = reader.dataset.open ?? '';   // the email on the right, also while a search leaves it out of the list
let listScroll = 0;                        // where a narrow window's list was before an email took its place
let searchTimer = 0;
let searchRequest = null;
let lastStats = document.getElementById('send-meters')?.outerHTML ?? '';
let stamp = list.dataset.stamp ?? '';   // the database version the list was drawn at (see sentList on the server)

const rows = () => [...list.querySelectorAll('.list-row')];
const rowOf = (id) => (id ? list.querySelector(`.list-row[data-id="${id}"]`) : null);

function keepAddress() {
  const params = new URLSearchParams();
  const query = search.value.trim();
  if (query) params.set('q', query);
  if (openId) params.set('open', openId);
  history.replaceState(history.state, '', `/sent${params.size ? `?${params}` : ''}`);
}

function markRow() {
  for (const row of list.querySelectorAll('[aria-current]')) row.removeAttribute('aria-current');
  rowOf(openId)?.setAttribute('aria-current', 'true');
}

function close() {
  const row = rowOf(openId);
  openId = '';
  delete reader.dataset.open;
  email.replaceChildren();
  markRow();
  keepAddress();
  if (listScroll) scrollTo(0, listScroll);
  listScroll = 0;
  (row?.matches('a') ? row : row?.querySelector('a'))?.focus({ preventScroll: true });
}

async function open(row) {
  const id = row?.dataset.id;
  if (!id || id === openId) return;
  openId = id;
  markRow();
  keepAddress();
  row.scrollIntoView({ block: 'nearest' });
  let html;
  // The email before it stays until this one is here, so moving through the list never flashes.
  try { ({ html } = await getJSON(`/api/card/${id}?view=sent`)); } catch { html = '<p class="empty-state empty-state--small">Could not load this email.</p>'; }
  if (openId !== id) return;   // moved on meanwhile
  if (!reader.dataset.open) listScroll = scrollY;
  reader.dataset.open = id;
  email.innerHTML = html;
  scrollTo(0, 0);
  enter(email);
}

list.addEventListener('click', (event) => {
  if (closest(event.target, 'button')) return;   // Stop and Edit on a waiting email is its own action
  const row = closest(event.target, '.list-row');
  if (!row || !plainClick(event)) return;          // ⌘-click opens the email's own page in a new tab
  event.preventDefault();
  open(row);
});
document.getElementById('sent-close').addEventListener('click', close);

document.addEventListener('keydown', (event) => {
  if (dialogOpen() || document.querySelector('.menu:popover-open')) return;
  if (event.key === 'Escape') { if (typingIn(event.target)) event.target.blur(); else if (openId) close(); return; }
  if (typingIn(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (!step) return;
  event.preventDefault();
  const all = rows();
  const at = all.indexOf(rowOf(openId));
  open(all[at < 0 ? 0 : Math.max(0, Math.min(all.length - 1, at + step))]);
});

// The whole list (no search) is kept aside while a search shows, so clearing the box puts it back at once, without
// fetching and re-reading a couple of thousand rows. catchUp then asks the server whether it changed meanwhile.
let fullList = null;   // { rows: [nodes], stamp, count, top }
let showingResults = Boolean(search.value.trim());   // the list on screen is a search's results

function showList(query, rowsOrHtml, replyStamp, count, top = 0) {
  if (query && !showingResults) fullList = { rows: [...list.childNodes], stamp, count: countText.textContent, top: list.scrollTop };
  if (typeof rowsOrHtml === 'string') list.innerHTML = rowsOrHtml; else list.replaceChildren(...rowsOrHtml);
  list.scrollTop = top;
  stamp = replyStamp;
  countText.textContent = count;
  showingResults = Boolean(query);
  markRow();
  keepAddress();
}

search.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchRequest?.abort();
  if (!search.value.trim() && fullList) {   // cleared: the whole list, straight away
    const saved = fullList;
    fullList = null;
    searchTimer = 0;
    showList('', saved.rows, saved.stamp, saved.count, saved.top);
    catchUp();
    return;
  }
  searchTimer = setTimeout(async () => {
    searchTimer = 0;
    const query = search.value.trim();
    searchRequest = new AbortController();
    try {
      const reply = await getJSON(`/sent/rows?q=${encodeURIComponent(query)}`, { signal: searchRequest.signal });
      showList(query, reply.list, reply.stamp, reply.count);
    } catch (error) {
      if (error.name !== 'AbortError') countText.textContent = 'Search failed';
    }
  }, 120);
});

// Sends keep happening while the page is open: every 15 s (and on returning to the tab) the meters, the count and the
// list catch up. The server sends the list only when something changed since it was drawn (stamp).
async function catchUp() {
  if (document.visibilityState !== 'visible' || searchTimer) return;
  const query = search.value.trim();
  let reply;
  try { reply = await getJSON(`/sent/rows?q=${encodeURIComponent(query)}&stamp=${encodeURIComponent(stamp)}`); } catch { return; }
  if (query !== search.value.trim()) return;   // typed meanwhile: the search answers instead
  const meters = document.getElementById('send-meters');
  if (meters && reply.stats && reply.stats !== lastStats) { meters.outerHTML = lastStats = reply.stats; }
  if (reply.count) countText.textContent = reply.count;
  if (reply.unchanged) return;
  const top = list.scrollTop;
  list.innerHTML = reply.list;
  list.scrollTop = top;
  stamp = reply.stamp;
  markRow();
}
setInterval(catchUp, 15_000);
document.addEventListener('visibilitychange', catchUp);

// A link to one email (?open=id) arrives with it already open, drawn by the server: show where it is in the list.
const linked = rowOf(openId);
if (linked) list.scrollTop = linked.offsetTop - list.offsetTop - list.clientHeight / 3;
