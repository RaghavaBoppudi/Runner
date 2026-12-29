// The email in the middle of the screen: which draft is open, moving to its neighbours (fetched ahead, so they appear at
// once), and what opens next when one leaves the list.
import { getJSON } from '../core/api.js';
import { closest } from '../core/dom.js';
import { createDrawer } from '../ui/drawer.js';
import { enter } from '../ui/motion.js';
import { updateBulk } from './bulk.js';
import { applyFilter, filterBox, list, recount, visibleRows } from './list.js';

export const stage = document.getElementById('queue-stage');
const positionText = document.getElementById('queue-position');
export const params = new URLSearchParams(location.search);

export let current = null;   // the row whose email is on screen

// ── The drawer ──────────────────────────────────────────────────────────────
export const drawer = createDrawer({
  drawer: document.getElementById('queue-drawer'),
  scrim: document.querySelector('.scrim'),
  toggles: [...document.querySelectorAll('[data-drawer-toggle]')],
  onOpen: () => { current?.scrollIntoView({ block: 'center' }); (current ?? filterBox).focus({ preventScroll: true }); },
});

document.addEventListener('click', (event) => {
  if (closest(event.target, '[data-drawer-toggle]')) drawer.set(!drawer.isOpen());
  else if (closest(event.target, '[data-drawer-close]')) drawer.set(false);
  else {
    const step = closest(event.target, '[data-move]');
    if (step) move(Number(step.dataset.move));
  }
});

/** The rows shown, and where the open one is among them (-1 when it isn't). */
function place() {
  const rows = visibleRows();
  return { rows, i: rows.indexOf(current) };
}

// ── Showing one email ───────────────────────────────────────────────────────
const prefetched = new Map();   // draft id → its card HTML (a promise), fetched before you get there (each used once)

export async function fetchCard(id) {
  try { return (await getJSON(`/api/card/${id}`)).html || null; } catch { return null; }
}
// Both neighbours, so ‹ and › (or ↑ ↓) show the next email at once in either direction.
function prefetchNext() {
  const { rows, i } = place();
  for (const row of [rows[i + 1], rows[i - 1]]) {
    const id = row?.dataset.id;
    if (id && !prefetched.has(id)) prefetched.set(id, fetchCard(id));
  }
}
function neighbour() {
  const { rows, i } = place();
  return rows[i + 1] ?? rows[i - 1] ?? null;
}

// "3 of 70": where you are. Updated when you move, never while you read.
export function updatePosition() {
  const { rows, i } = place();
  positionText.textContent = !rows.length ? '' : i >= 0 ? `${i + 1} of ${rows.length}` : `${rows.length} waiting`;
  for (const button of document.querySelectorAll('[data-move]')) {
    const back = Number(button.dataset.move) < 0;
    button.disabled = !rows.length || (i >= 0 && (back ? i === 0 : i === rows.length - 1));
  }
}

let shownAt = 0;
export function showHtml(html) {
  stage.innerHTML = html;
  shownAt = performance.now();
}

/** Open a row's email. refetch: draw it fresh even if it is already on screen (after it changed). */
export async function openRow(row, { focus = false, refetch = false } = {}) {
  if (!row) return;
  current?.setAttribute('aria-selected', 'false');
  row.setAttribute('aria-selected', 'true');
  current = row;
  if (drawer.isOpen()) { row.scrollIntoView({ block: 'nearest' }); if (focus) row.focus({ preventScroll: true }); }
  updatePosition();
  const id = row.dataset.id;
  history.replaceState(history.state, '', `/queue?open=${id}`);

  // The server draws the first email into the page: keep it rather than fetching and redrawing it.
  if (!refetch && stage.querySelector(`#app-${id}`)) {
    shownAt ||= performance.now();
    prefetchNext();
    return;
  }
  // A prefetch still on its way is waited for rather than asked again. "Loading…" shows only for a real wait.
  const pending = refetch ? null : prefetched.get(id);
  prefetched.delete(id);
  const loading = setTimeout(() => { if (current === row) stage.innerHTML = '<p class="empty-state">Loading…</p>'; }, 100);
  let html = pending && await pending;
  if (!html && current === row) html = await fetchCard(id);
  clearTimeout(loading);
  if (current !== row) return;   // moved on meanwhile
  showHtml(html || '<p class="empty-state">Could not load this email. Pick it again from All drafts.</p>');
  enter(stage);
  scrollTo(0, 0);
  prefetchNext();
}

/** Draws this row's email again after it changed, if it is the one on screen. */
export function redraw(row) {
  if (row && row === current) openRow(row, { refetch: true });
}

function showEmpty(heading) {
  current = null;
  history.replaceState(history.state, '', '/queue');
  stage.innerHTML = `<div class="empty-state"><h2>${heading}</h2><p>Nothing waiting. Paste a job description anywhere to add one.</p></div>`;
  updatePosition();
}

export function move(delta) {
  const { rows, i } = place();
  if (!rows.length) return;
  openRow(rows[i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + delta))], { focus: true });
}

// A card's buttons ignore clicks for 350 ms after it appears, so the second click of a double-click (or a quick
// second key press) can't act on the next email, which you haven't read.
stage.addEventListener('click', (event) => {
  if (closest(event.target, 'button') && performance.now() - shownAt < 350) { event.preventDefault(); event.stopImmediatePropagation(); }
}, true);

list.addEventListener('click', (event) => {
  if (event.target instanceof HTMLInputElement && event.target.type === 'checkbox') { updateBulk(); return; }
  const row = closest(event.target, '.draft-item');
  if (!row) return;
  openRow(row);
  if (!list.classList.contains('is-selecting')) drawer.set(false);
});

// ── After an email leaves the list ──────────────────────────────────────────
// A draft opened straight from its address (a JD just pasted, a link from Sent) is outside the order you were
// working in, so finishing it returns you to the draft you were on (?back=id), else to the top.
let detour = params.get('open') ? { id: params.get('open'), back: params.get('back') } : null;

/** row: the row the action was for; it may no longer be the open one if you moved on while the request ran. */
export function markDone(row, emptyHeading) {
  if (!row) return;
  const wasOpen = row === current;
  const next = neighbour();
  row.classList.add('is-done');
  row.setAttribute('aria-selected', 'false');
  const box = row.querySelector('input');
  if (box) box.checked = false;
  updateBulk();
  recount();
  if (!wasOpen) { updatePosition(); return; }
  current = null;
  let to = next;
  if (detour && detour.id === row.dataset.id) {
    const back = detour.back && list.querySelector(`.draft-item[data-id="${detour.back}"]:not(.is-done)`);
    to = back && !back.hidden ? back : visibleRows()[0] ?? null;
    detour = null;
  }
  if (to) openRow(to, { focus: true });
  else showEmpty(emptyHeading);
}

export function restore(row, id) {
  if (!row) { location.href = `/queue?open=${id}`; return; }
  row.classList.remove('is-done');
  applyFilter();
  recount();
  openRow(row, { refetch: true });
}
