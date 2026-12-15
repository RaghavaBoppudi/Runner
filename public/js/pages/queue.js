// Drafts (the Queue): one email at a time in the middle of the screen, the full list in a drawer. Approve or Skip moves
// straight to the next email, which was fetched ahead so it appears at once. ‹ › or the arrow keys step through the
// list; Esc closes the drawer. Markup: src/web/pages/queue.js and src/web/components/draft.js.
import { register } from '../core/actions.js';
import { getJSON, post } from '../core/api.js';
import { closest, dialogOpen, el, setLabel, typingIn } from '../core/dom.js';
import { alert, confirm, pickRecipients } from '../ui/dialogs.js';
import { createDrawer } from '../ui/drawer.js';
import { enter } from '../ui/motion.js';
import { DRAFTED_EVENT } from '../ui/refresh.js';
import { showToast, toastAction } from '../ui/toast.js';

const list = document.getElementById('draft-list');
const stage = document.getElementById('queue-stage');
const filterBox = document.getElementById('draft-filter');
const positionText = document.getElementById('queue-position');
const bulkBar = document.getElementById('bulk-bar');
const params = new URLSearchParams(location.search);

const rowFor = (id) => list.querySelector(`.draft-item[data-id="${id}"]`);
const visibleRows = () => [...list.querySelectorAll('.draft-item:not(.is-done)')].filter((row) => !row.hidden);
const groupHead = (kind) => list.querySelector(`.draft-list__group[data-kind="${kind}"]`);
const rowTitle = (row) => row?.querySelector('.draft-item__title')?.textContent ?? '';

let current = null;   // the row whose email is on screen

// ── The drawer ──────────────────────────────────────────────────────────────
const drawer = createDrawer({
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

// ── Rows never move under the pointer ───────────────────────────────────────
// New drafts and demotions wait until the pointer rests (1.5 s still) or leaves the list.
let hovering = false;
let pressing = false;
let lastPointerMove = 0;
let steadyTimer = 0;
const waiting = new Set();
list.addEventListener('pointerenter', () => { hovering = true; });
list.addEventListener('pointerleave', () => { hovering = false; flushWhenSteady(); });
list.addEventListener('pointermove', () => { lastPointerMove = performance.now(); }, { passive: true });
list.addEventListener('pointerdown', () => { pressing = true; }, { passive: true });
addEventListener('pointerup', () => { if (pressing) { pressing = false; flushWhenSteady(); } }, { passive: true });
addEventListener('pointercancel', () => { pressing = false; }, { passive: true });
const aiming = () => pressing || (hovering && performance.now() - lastPointerMove < 1500);

function whenSteady(fn) { waiting.add(fn); flushWhenSteady(); }
function flushWhenSteady() {
  clearTimeout(steadyTimer);
  if (!waiting.size) return;
  if (aiming()) { steadyTimer = setTimeout(flushWhenSteady, 500); return; }
  const fns = [...waiting];
  waiting.clear();
  for (const fn of fns) fn();
}

// ── Showing one email ───────────────────────────────────────────────────────
const prefetched = new Map();   // draft id → its card HTML (a promise), fetched before you get there (each used once)

async function fetchCard(id) {
  try { return (await getJSON(`/api/card/${id}`)).html || null; } catch { return null; }
}
// Both neighbours, so ‹ and › (or ↑ ↓) show the next email at once in either direction.
function prefetchNext() {
  const rows = visibleRows();
  const i = rows.indexOf(current);
  for (const row of [rows[i + 1], rows[i - 1]]) {
    const id = row?.dataset.id;
    if (id && !prefetched.has(id)) prefetched.set(id, fetchCard(id));
  }
}
function neighbour() {
  const rows = visibleRows();
  const i = rows.indexOf(current);
  return rows[i + 1] ?? rows[i - 1] ?? null;
}

// "3 of 70": where you are. Updated when you move, never while you read.
function updatePosition() {
  const rows = visibleRows();
  const i = rows.indexOf(current);
  positionText.textContent = !rows.length ? '' : i >= 0 ? `${i + 1} of ${rows.length}` : `${rows.length} waiting`;
  for (const button of document.querySelectorAll('[data-move]')) {
    const back = Number(button.dataset.move) < 0;
    button.disabled = !rows.length || (i >= 0 && (back ? i === 0 : i === rows.length - 1));
  }
}

let shownAt = 0;
function showHtml(html) {
  stage.innerHTML = html;
  shownAt = performance.now();
}

/** Open a row's email. refetch: draw it fresh even if it is already on screen (after it changed). */
async function openRow(row, { focus = false, refetch = false } = {}) {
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

function showEmpty(heading) {
  current = null;
  history.replaceState(history.state, '', '/queue');
  stage.innerHTML = `<div class="empty-state"><h2>${heading}</h2><p>Nothing waiting. Paste a job description anywhere to add one.</p></div>`;
  updatePosition();
}

function move(delta) {
  const rows = visibleRows();
  if (!rows.length) return;
  const i = rows.indexOf(current);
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
function markDone(row, emptyHeading) {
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

function restore(row, id) {
  if (!row) { location.href = `/queue?open=${id}`; return; }
  row.classList.remove('is-done');
  applyFilter();
  recount();
  openRow(row, { refetch: true });
}

// After an approval, keep an eye on that email for a while: if a send-time rule holds it (a repost, a second resume
// to the same recruiter today, the weekly limit…) or the send fails, say so and put it back under Needs attention,
// so it never looks as if it was skipped.
function watchApproved(id) {
  let tries = 0;
  const check = async () => {
    tries++;
    let reply = null;
    try { reply = await getJSON(`/api/status/${id}`); } catch { /* offline: try again */ }
    if (reply?.ok && (reply.status === 'held' || reply.status === 'failed')) { flagged(reply); return; }
    if (reply?.ok && reply.status !== 'queued' && reply.status !== 'sending') return;   // sent, or moved on
    if (tries < 45) setTimeout(check, 2000);   // about 90 s: pasted JDs go out within seconds
  };
  setTimeout(check, 1500);
}

function flagged(reply) {
  const what = reply.status === 'held' ? 'went to Needs attention, not sent' : 'failed to send and is in Needs attention';
  showToast({
    text: `“${reply.title}” → ${reply.to_email} ${what}: ${reply.hold_reason || reply.error || ''}`,
    alert: true,
    actions: [
      { label: 'Open', primary: true, run: () => { const row = rowFor(reply.id); if (row) { restore(row, reply.id); } else location.href = `/queue?open=${reply.id}`; } },
      { label: 'Dismiss', run: () => {} },
    ],
  });
  const row = rowFor(reply.id);
  if (!row) return;
  let head = groupHead('attention');
  if (!head) {
    head = el('div', { className: 'draft-list__group' }, 'Needs attention ', el('span', { className: 'draft-list__count' }, '0'));
    head.dataset.kind = 'attention';
    head.setAttribute('role', 'presentation');
    list.insertBefore(head, groupHead('ready') ?? list.firstChild);
  }
  row.classList.remove('is-done');
  row.dataset.kind = 'attention';
  const meta = row.querySelector('.draft-item__meta');
  if (meta && !meta.querySelector('.tag--bad')) meta.prepend(el('span', { className: 'tag tag--bad' }, reply.status === 'held' ? 'Held' : 'Failed'), ' ');
  whenSteady(() => { head.after(row); recount(); applyFilter(); });
}

// Skipping asks nothing: it happens at once and offers Undo for a few seconds (⌘Z works too). Approving offers Stop
// the same way, for a typo spotted right after: the email leaves the send line and opens in Ready to fix.
function offerUndo(row, id, kind) {
  const skip = kind === 'skip';
  const title = rowTitle(row);
  showToast({
    text: `${skip ? 'Skipped' : 'Approved'}${title ? ` “${title}”` : ''}${skip ? '' : '. It waits at least 10 seconds before sending.'}`,
    timeout: skip ? 6000 : 10000,
    actions: [{
      label: skip ? 'Undo' : 'Stop',
      run: async () => {
        const reply = await post(skip ? `/api/unskip/${id}` : `/api/stop/${id}`);
        if (!reply.ok) { alert(reply.error || (skip ? 'Could not undo the skip.' : 'Could not stop it.')); return; }
        restore(row, id);
      },
    }],
  });
}

// ── Card actions (named in the card's markup) ───────────────────────────────

// Approve is two screens. The card has no To or Cc: Next opens the second screen, where you pick the recruiter and the
// Cc (nothing is picked for you, whatever the email came from), and only its Approve sends the request. The choices
// are the addresses on the posting and in the JD, and your saved Cc list.
function recipientChoicesOf(card) {
  try {
    const data = JSON.parse(card.querySelector('.js-recipients')?.textContent || '{}');
    return { recruiters: data.recruiters ?? [], cc: data.cc ?? [] };
  } catch { return { recruiters: [], cc: [] }; }
}

async function approveCard(id, button) {
  const card = document.getElementById(`app-${id}`);
  const data = {};
  for (const field of card.querySelectorAll('[name]')) {
    if (field.name === 'body') { if (field.value !== field.defaultValue) data.body = field.value; } else data[field.name] = field.value;
  }
  const title = card.querySelector('.job-header__title')?.textContent.trim() ?? '';
  const picked = await pickRecipients(recipientChoicesOf(card), { title });
  if (!picked) return;
  data.recipient = picked.to;
  data.cc_emails = picked.cc;
  button.disabled = true;
  const row = rowFor(id);
  const reply = await post(`/api/approve/${id}`, data);
  if (reply.ok) { markDone(row, 'All caught up'); watchApproved(id); offerUndo(row, id, 'approve'); return; }
  const message = card.isConnected && card.querySelector('.draft__message');
  if (message) message.textContent = reply.error;
  else alert(reply.error || 'Approve failed.');
  button.disabled = false;
}

/** Skip or Re-match. doneText: the row leaves the list (and Skip offers Undo); empty: the card is redrawn. */
async function cardAction(url, id, button, doneText, confirmText) {
  if (confirmText && !(await confirm(confirmText))) return;
  if (button) button.disabled = true;
  const row = rowFor(id);
  const reply = await post(url);
  if (!reply.ok) { alert(reply.error || 'That didn’t work.'); if (button) button.disabled = false; return; }
  if (doneText) markDone(row, doneText);
  else if (row === current) openRow(current, { refetch: true });
  if (doneText === 'Skipped') offerUndo(row, id, 'skip');
}

async function holdAction(id, decision, button) {
  const resume = button.closest('.draft')?.querySelector('select[name=resume_folder]');
  const row = rowFor(id);
  button.disabled = true;
  const reply = await post(`/api/hold/${id}`, { decision, resume_folder: resume?.value ?? '' });
  if (!reply.ok) { alert(reply.error); button.disabled = false; return; }
  if (decision === 'to_draft') { if (row === current) openRow(current, { refetch: true }); }
  else { markDone(row, 'Back in the queue'); watchApproved(id); }
}

// "Location mentioned: Dallas": add the sentence to the end of your intro paragraph ("I am Jane…"), or after the
// greeting if there isn't one. It's an edit like any other, so it stays if you switch resumes.
function addToldLine(button) {
  const textarea = button.closest('.draft')?.querySelector('textarea[name=body]');
  if (!textarea) return;
  const line = button.dataset.line;
  if (!textarea.value.includes(line)) {
    const paragraphs = textarea.value.split(/\n\s*\n/);
    let i = paragraphs.findIndex((p) => /^\s*(?:I am|I'm|I’m)\b/.test(p));
    if (i < 0) i = paragraphs.length > 1 ? 1 : 0;
    paragraphs[i] = `${paragraphs[i].replace(/\s+$/, '')} ${line}`;
    textarea.value = paragraphs.join('\n\n');
    textarea.closest('details').open = true;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }
  setLabel(button, 'Added');
  button.disabled = true;
}

async function saveTold(input) {
  input.disabled = true;
  const reply = await post('/api/told-location', { address: input.dataset.told, place: input.value });
  input.disabled = false;
  if (!reply.ok) { alert(reply.error || 'Could not save.'); return; }
  if (current) openRow(current, { refetch: true });
}

// Upload a resume for this email only: the server saves it, scores it against this job and picks it (unless a resume
// lock says otherwise); the card is then reloaded so the menu, score, warnings and message all match it.
async function uploadResume(id, input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (!/\.(docx|pdf)$/i.test(file.name)) { alert('Upload a .docx or .pdf resume.'); return; }
  // The Resume menu shows a spinner in place of its chevron and can't be changed while the file is scored.
  const menu = input.closest('.field')?.querySelector('select[name=resume_folder]');
  menu?.parentElement.classList.add('is-busy');
  if (menu) menu.disabled = true;
  let reply;
  try {
    const response = await fetch(`/api/resume-upload/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Runner': '1', 'X-Filename': encodeURIComponent(file.name) },
      body: file,
    });
    reply = await response.json();
  } catch (error) {
    reply = { ok: false, error: `Could not reach Runner: ${error.message}` };
  }
  menu?.parentElement.classList.remove('is-busy');
  if (menu) menu.disabled = false;
  if (!reply.ok) { alert(reply.error || 'Could not upload the resume.'); return; }
  if (reply.locked) alert(`Scored ${reply.score}%, but this recruiter is locked to the ${reply.locked} resume, so it was not picked (Settings → Resume locks).`);
  else showToast({ text: `Uploaded resume: ${reply.score}% match`, timeout: 4000 });
  const row = rowFor(id);
  if (row && row === current) openRow(current, { refetch: true });
}

// Switching the resume updates the whole card at once (match, warnings, buttons, message) from the variants the
// server embedded for every ranked resume, so the page always shows what Approve would send. A message you edited
// stays as you wrote it. The choice is saved straight away; if the server refuses (a resume lock), the menu goes back.
document.addEventListener('change', async (event) => {
  const select = event.target;
  if (!(select instanceof HTMLSelectElement) || select.name !== 'resume_folder') return;
  const card = select.closest('.draft');
  if (!card) return;
  let variants = null;
  try { variants = JSON.parse(card.querySelector('.js-variants').textContent); } catch { /* no variants */ }
  const previous = card.dataset.folder ?? [...select.options].find((o) => o.defaultSelected)?.value ?? '';

  const show = (folder) => {
    const v = variants?.[folder];
    if (!v) return;
    card.dataset.folder = folder;
    const keywords = card.querySelector('.keywords');
    if (keywords) keywords.innerHTML = v.keywords;
    const keywordCount = card.querySelector('.js-keyword-count');
    if (keywordCount) keywordCount.textContent = `${v.found} found, ${v.missing} missing`;
    const score = card.querySelector('[data-score]');
    if (score) score.textContent = `${v.score}% match`;
    const notices = card.querySelector('.notices');
    if (notices) { notices.innerHTML = v.notices; notices.hidden = !v.notices; }
    const actions = card.querySelector('.draft__actions');
    if (actions && v.actions) actions.innerHTML = v.actions;
    const body = card.querySelector('textarea[name=body]');
    if (body && v.body != null && body.value === body.defaultValue) {   // untouched: take this resume's text
      body.value = body.defaultValue = v.body;
      body.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const row = rowFor(card.dataset.id);
    if (row) row.title = `${row.title.split('\n')[0]}\n${v.tip}`;
  };

  show(select.value);
  const reply = await post(`/api/resume/${card.dataset.id}`, { resume_folder: select.value });
  if (!reply.ok && select.isConnected) {
    alert(reply.error || 'Could not change the resume.');
    select.value = previous;
    show(previous);
  }
});

// ── Filter, counts and bulk ─────────────────────────────────────────────────

/** The rows under a group heading, up to the next heading. */
function rowsUnder(head) {
  const rows = [];
  for (let node = head.nextElementSibling; node && !node.matches('.draft-list__group'); node = node.nextElementSibling) {
    if (node.matches('.draft-item')) rows.push(node);
  }
  return rows;
}

// Counts include drafts beyond the first few hundred the server renders: the difference is kept per group.
for (const head of list.querySelectorAll('.draft-list__group')) {
  head.dataset.unrendered = String(Number(head.querySelector('.draft-list__count').textContent) - rowsUnder(head).length);
}
function recount() {
  for (const head of list.querySelectorAll('.draft-list__group')) {
    const rendered = rowsUnder(head).filter((row) => !row.classList.contains('is-done')).length;
    head.querySelector('.draft-list__count').textContent = String(rendered + Number(head.dataset.unrendered || 0));
  }
}

function applyFilter() {
  const query = filterBox.value.trim().toLowerCase();
  for (const row of list.querySelectorAll('.draft-item')) row.hidden = Boolean(query) && !row.dataset.search.includes(query);
  for (const head of list.querySelectorAll('.draft-list__group')) {
    const shown = rowsUnder(head).filter((row) => !row.hidden && !row.classList.contains('is-done')).length;
    if (query) head.querySelector('.draft-list__count').textContent = String(shown);
    head.hidden = (Boolean(query) && !shown) || (head.dataset.kind === 'hot' && !rowsUnder(head).some((r) => !r.classList.contains('is-done')));
  }
  if (!query) recount();
}
filterBox.addEventListener('input', applyFilter);

const selectedIds = () => [...list.querySelectorAll('.draft-item:not(.is-done) input:checked')].map((box) => Number(box.closest('.draft-item').dataset.id));

function updateBulk() {
  const selecting = list.classList.contains('is-selecting');
  list.setAttribute('aria-multiselectable', String(selecting));
  for (const row of list.querySelectorAll('.draft-item')) {
    const box = row.querySelector('input');
    if (selecting && box) row.setAttribute('aria-checked', String(box.checked)); else row.removeAttribute('aria-checked');
  }
  const n = selectedIds().length;
  bulkBar.hidden = n === 0;
  document.getElementById('bulk-count').textContent = String(n);
}

async function bulk(action, button) {
  const ids = selectedIds();
  if (!ids.length) return;
  if (action === 'skip' && !(await confirm(`Skip ${ids.length} email${ids.length === 1 ? '' : 's'}?`, { ok: 'Skip' }))) return;
  button.disabled = true;
  setLabel(button, action === 'rematch' ? 'Re-matching…' : 'Skipping…');
  const reply = await post('/api/bulk', { action, ids });
  if (!reply.ok) await alert(reply.error);
  else if (reply.errors?.length) await alert(`${reply.done} of ${ids.length} done. Not changed:\n${reply.errors.join('\n')}`);
  location.reload();
}

function selectAllShown(on) {
  for (const row of visibleRows()) { const box = row.querySelector('input'); if (box) box.checked = on; }
  list.classList.toggle('is-selecting', on);
  updateBulk();
}

function toggleSelect(button) {
  const on = list.classList.toggle('is-selecting');
  if (on) updateBulk(); else selectAllShown(false);
  setLabel(button, on ? 'Cancel' : 'Select');
}

register({ addToldLine, approveCard, bulk, cardAction, holdAction, saveTold, selectAllShown, toggleSelect, uploadResume });

// ── Keyboard ────────────────────────────────────────────────────────────────
document.addEventListener('keydown', (event) => {
  if (dialogOpen()) return;
  const target = event.target;
  const typing = typingIn(target);
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && !typing) {
    const undo = toastAction();
    if (undo) { event.preventDefault(); undo.click(); }
    return;
  }
  if (event.key === 'Escape') { if (drawer.isOpen()) drawer.set(false); else if (typing) target.blur(); return; }
  if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
  else if (event.key === '/' && drawer.isOpen()) { event.preventDefault(); filterBox.focus(); }
  else if (event.key === 'Enter' && target.matches?.('.draft-item')) { openRow(target); drawer.set(false); }
});

// ── New drafts join quietly ─────────────────────────────────────────────────
// Every few seconds new drafts are added to the list (no flash, no counter). After the priority window they move
// down from New to Ready. The open email never changes under you.
const PRIORITY_MS = Number(list.dataset.priorityMs || 600_000);
const hotHead = groupHead('hot');
const readyHead = groupHead('ready');
let newestId = Math.max(0, ...[...list.querySelectorAll('.draft-item')].map((row) => Number(row.dataset.id)));

// New: best match first. Ready: newest listing first.
const byMatch = (a, b) => (Number(b.dataset.match || -1) - Number(a.dataset.match || -1)) || Number(b.dataset.id) - Number(a.dataset.id);
const byNewest = (a, b) => (Number(b.dataset.listed || 0) - Number(a.dataset.listed || 0)) || Number(b.dataset.id) - Number(a.dataset.id);

function sortGroup(head) {
  if (!head) return;
  const rows = rowsUnder(head).sort(head.dataset.kind === 'ready' ? byNewest : byMatch);
  head.after(...rows);
}

function demote() {
  whenSteady(() => {
    if (!hotHead || !readyHead) return;
    let moved = false;
    for (const row of rowsUnder(hotHead)) {
      if (Date.now() - Number(row.dataset.posted) < PRIORITY_MS) continue;
      row.dataset.kind = 'ready';
      readyHead.after(row);
      moved = true;
    }
    if (moved) { sortGroup(readyHead); applyFilter(); }
  });
}

function pullFresh() {
  whenSteady(async () => {
    if (!readyHead || document.hidden) return;
    let reply;
    try { reply = await getJSON(`/api/fresh?after=${newestId}`); } catch { return; }   // offline: next time
    if (!reply.ok || !reply.items.length) return;
    const template = document.createElement('template');
    for (const item of reply.items) {
      newestId = Math.max(newestId, item.id);
      if (rowFor(item.id)) continue;
      template.innerHTML = item.html;
      const row = template.content.firstElementChild;
      (item.kind === 'hot' && hotHead ? hotHead : readyHead).after(row);
      // A repost replaced an older draft of the same job: that row leaves, and if it was open, this one opens.
      for (const old of (item.replaces ?? []).map(rowFor).filter(Boolean)) {
        const wasOpen = old === current;
        old.remove();
        if (wasOpen) { current = null; openRow(row); }
      }
    }
    sortGroup(hotHead);
    sortGroup(readyHead);
    applyFilter();
    if (!current) openRow(visibleRows()[0]);
  });
}

setInterval(pullFresh, 8000);
setInterval(demote, 15000);
demote();
document.addEventListener(DRAFTED_EVENT, pullFresh);

// ── Start on the email in the address (?open=id), else the top one ──────────
const wanted = params.get('open');
const wantedRow = wanted && rowFor(wanted);
if (wantedRow || (!wanted && visibleRows()[0])) openRow(wantedRow || visibleRows()[0]);
else if (wanted && !stage.querySelector(`#app-${wanted}`)) {
  stage.innerHTML = '<p class="empty-state">Loading…</p>';
  fetchCard(wanted).then((html) => showHtml(html || '<p class="empty-state">That email no longer exists.</p>'));
} else updatePosition();
