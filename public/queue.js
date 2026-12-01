// Queue: the list of drafts on the left, the open one beside it. It opens on the top draft; Approve or Skip moves
// straight to the next, which is fetched ahead so it appears at once. Keys: j/k ↑/↓ move, a approve, s skip,
// r re-match, x select, / filter, n new draft from a JD, esc back to the list.
'use strict';
const list = document.getElementById('list'), pane = document.getElementById('pane'), filter = document.getElementById('filter');
let current = null;
const ahead = new Map();   // draft id → its card HTML, fetched before you get there (each used once)
const cardUrl = (id) => `/api/card/${id}`;
const fetchCard = async (id) => { try { return (await (await fetch(cardUrl(id))).json()).html; } catch { return null; } };

// Rows never move under the pointer: new drafts and demotions wait until it rests (1.5 s still) or leaves the list.
let hovering = false, holding = false, lastMove = 0, steadyTimer = 0;
const waiting = new Set();
list.addEventListener('pointerenter', () => { hovering = true; });
list.addEventListener('pointerleave', () => { hovering = false; flushSteady(); });
list.addEventListener('pointermove', () => { lastMove = performance.now(); }, { passive: true });
list.addEventListener('pointerdown', () => { holding = true; }, { passive: true });
addEventListener('pointerup', () => { if (holding) { holding = false; flushSteady(); } }, { passive: true });
addEventListener('pointercancel', () => { holding = false; }, { passive: true });
const aiming = () => holding || (hovering && performance.now() - lastMove < 1500);
function whenSteady(fn) { waiting.add(fn); flushSteady(); }
function flushSteady() {
  clearTimeout(steadyTimer);
  if (!waiting.size) return;
  if (aiming()) { steadyTimer = setTimeout(flushSteady, 500); return; }
  const fns = [...waiting]; waiting.clear(); for (const fn of fns) fn();
}

const items = () => [...list.querySelectorAll('.item:not(.gone)')].filter(i => !i.hidden);
function next() { const all = items(); const i = all.indexOf(current); return all[i + 1] || all[i - 1] || null; }

async function openItem(el, focusList, fresh) {
  if (!el) return;
  list.querySelector('.item.active')?.classList.remove('active');
  el.classList.add('active'); current = el;
  el.scrollIntoView({ block: 'nearest' });
  if (focusList) el.focus({ preventScroll: true });
  history.replaceState(history.state, '', `/?open=${el.dataset.id}`);
  let html = !fresh && ahead.get(el.dataset.id);
  ahead.delete(el.dataset.id);
  if (!html) { pane.innerHTML = '<div class="empty">Loading…</div>'; html = await fetchCard(el.dataset.id); }
  if (current !== el) return;
  pane.innerHTML = html || '<div class="empty">Could not load this draft. Click it again.</div>';
  pane.dataset.shownAt = String(performance.now());
  const n = next();   // fetch the next one now, so Approve → next is instant
  if (n && !ahead.has(n.dataset.id)) fetchCard(n.dataset.id).then(h => { if (h) ahead.set(n.dataset.id, h); });
}
function showEmpty(text) {
  current = null; history.replaceState(history.state, '', '/');
  pane.innerHTML = `<div class="empty"><h3>${text}</h3><p>Paste a job description anywhere to add one, or press <kbd>n</kbd>.</p></div>`;
}

// A draft's buttons ignore clicks for 350 ms after it appears, so the second click of a double-click (or a quick
// second a / s) can't act on the next draft, which you haven't read.
pane.addEventListener('click', (e) => {
  const b = e.target instanceof Element ? e.target.closest('button') : null;
  if (b && performance.now() - Number(pane.dataset.shownAt || 0) < 350) { e.preventDefault(); e.stopPropagation(); }
}, true);
list.addEventListener('click', (e) => {
  if (e.target.matches('input[type=checkbox]')) { updateBulk(); return; }
  const it = e.target.closest('.item'); if (it) { openItem(it); showDetail(); }
});
function move(d) { const all = items(); if (!all.length) return; let i = all.indexOf(current); i = i < 0 ? 0 : Math.max(0, Math.min(all.length - 1, i + d)); openItem(all[i], true); }
function markDone(text) {
  const el = current; if (!el) return;
  const n = next();
  el.classList.add('gone'); el.classList.remove('active');
  current = null; recount(); refreshBadge();
  if (n) openItem(n, true); else showEmpty(text === 'Queued' ? 'All caught up' : text);
}

async function approveCard(id, btn) {
  const c = document.getElementById(`app-${id}`); const data = {};
  for (const el of c.querySelectorAll('[name]')) { if (el.name === 'body') { if (el.value !== el.defaultValue) data.body = el.value; } else data[el.name] = el.value; }
  btn.disabled = true;
  const j = await post(`/api/approve/${id}`, data);
  if (j.ok) markDone('Queued');
  else { c.querySelector('.msg').textContent = j.error; btn.disabled = false; }
}
async function cardAction(url, id, btn, doneText, confirmText) {
  if (confirmText && !(await rvConfirm(confirmText))) return;
  if (btn) btn.disabled = true;
  const j = await post(url, {});
  if (!j.ok) { rvAlert(j.error || 'Failed'); if (btn) btn.disabled = false; return; }
  if (doneText) markDone(doneText); else openItem(current, false, true);
}
async function holdAction(id, decision, btn) {
  const sel = btn.closest('.draft')?.querySelector('select[name=resume_folder]');
  btn.disabled = true; const j = await post(`/api/hold/${id}`, { decision, resume_folder: sel ? sel.value : '' });
  if (!j.ok) { rvAlert(j.error); btn.disabled = false; return; }
  if (decision === 'to_draft') openItem(current, false, true); else markDone('Back in the queue');
}
// A queued email: edit it in place (it keeps its place in line) or pull it back to drafts.
async function saveQueued(id, btn) {
  const c = document.getElementById(`app-${id}`); const data = {};
  for (const el of c.querySelectorAll('[name]')) data[el.name] = el.value;
  btn.disabled = true; const j = await post(`/api/edit-queued/${id}`, data); btn.disabled = false;
  const m = c.querySelector('.msg'); m.textContent = j.ok ? 'Saved, still in line.' : j.error; m.classList.toggle('ok', j.ok);
}
async function pullBack(id, btn) {
  btn.disabled = true; const j = await post(`/api/cancel/${id}`);
  if (j.ok) location.href = `/?open=${id}`; else { rvAlert(j.error); btn.disabled = false; }
}
// Switching the resume updates the match details at once (every resume's are in the card).
document.addEventListener('change', (e) => {
  if (e.target.name !== 'resume_folder') return;
  const d = e.target.closest('.draft'), kw = d?.querySelector('.kw');
  let info = null; try { info = JSON.parse(d.querySelector('.kw-data').textContent)[e.target.value]; } catch { /* no data */ }
  if (!kw || !info) return;
  kw.innerHTML = `${info.html}<br><i>Unless you edited the message, it is rewritten for this resume when you approve.</i>`;
  d.querySelector('.kw-count').textContent = `${info.found} found, ${info.missing} missing`;
  d.querySelector('.kw-score').textContent = `${info.score}% match`;
  kw.closest('details').open = true;
});

// Filter
function applyFilter() {
  const q = filter.value.trim().toLowerCase();
  for (const it of list.querySelectorAll('.item')) it.hidden = Boolean(q) && !it.dataset.s.includes(q);
  for (const g of list.querySelectorAll('.group')) {
    let n = 0, el = g.nextElementSibling;
    while (el && !el.classList.contains('group')) { if (el.classList.contains('item') && !el.hidden && !el.classList.contains('gone')) n++; el = el.nextElementSibling; }
    g.querySelector('b').textContent = n; g.hidden = Boolean(q) && !n;
  }
}
filter.addEventListener('input', applyFilter);

// Bulk
const selected = () => [...list.querySelectorAll('.item input:checked')].map(c => Number(c.closest('.item').dataset.id));
function updateBulk() { const n = selected().length; document.getElementById('bulk').classList.toggle('on', n > 0); document.getElementById('bulk-n').textContent = n; }
async function bulk(action, btn) {
  const ids = selected(); if (!ids.length) return;
  if (action === 'skip' && !(await rvConfirm(`Skip ${ids.length} draft(s)?`, { ok: 'Skip' }))) return;
  btn.disabled = true; setLabel(btn, action === 'rematch' ? 'Re-matching…' : 'Skipping…');
  const j = await post('/api/bulk', { action, ids });
  if (!j.ok) await rvAlert(j.error); location.reload();
}
function selectAllShown(on) { for (const it of items()) { const c = it.querySelector('input'); if (c) c.checked = on; } list.classList.toggle('selecting', on); updateBulk(); }
function toggleSelect(b) { const on = list.classList.toggle('selecting'); if (!on) selectAllShown(false); setLabel(b, on ? 'Cancel' : 'Select'); }

// Keyboard
document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  const t = e.target, typing = typingIn(t);
  if (e.key === 'Escape') { if (typing) t.blur(); else current?.focus(); return; }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  const click = (sel) => { const b = pane.querySelector(sel); if (b) b.click(); };
  if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); move(1); }
  else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
  else if (e.key === 'Enter' && t.classList?.contains('item')) { openItem(t); showDetail(); }
  else if (e.key === '/') { e.preventDefault(); filter.focus(); }
  else if (e.key === 'x' && current) { const c = current.querySelector('input'); if (c) { c.checked = !c.checked; updateBulk(); } }
  else if (e.key === 'a' && current) click('[data-act=approve]');
  else if (e.key === 's' && current) click('[data-act=skip]');
  else if (e.key === 'r' && current) click('[data-act=rematch]');
});

// Group counts include drafts beyond the first few hundred the server renders.
const shown = (g) => { let n = 0, el = g.nextElementSibling; while (el && !el.classList.contains('group')) { if (el.classList.contains('item') && !el.classList.contains('gone')) n++; el = el.nextElementSibling; } return n; };
for (const g of list.querySelectorAll('.group')) g.dataset.hidden = Number(g.querySelector('b').textContent) - shown(g);
function recount() { for (const g of list.querySelectorAll('.group')) g.querySelector('b').textContent = shown(g) + Number(g.dataset.hidden || 0); }

// New drafts drop in at the top every few seconds; after the priority window they slide down to Ready.
const PRIO_MS = Number(list.dataset.prioMs || 600000);
const hotHead = list.querySelector('.group[data-kind=hot]'), stdHead = list.querySelector('.group[data-kind=std]');
let maxId = Math.max(0, ...[...list.querySelectorAll('.item')].map(i => Number(i.dataset.id)));
function sortGroup(head) {
  if (!head) return;
  const rows = []; let el = head.nextElementSibling;
  while (el && !el.classList.contains('group')) { if (el.classList.contains('item')) rows.push(el); el = el.nextElementSibling; }
  rows.sort((a, b) => (Number(b.dataset.match || -1) - Number(a.dataset.match || -1)) || Number(b.dataset.id) - Number(a.dataset.id));
  const f = document.createDocumentFragment(); for (const r of rows) f.append(r);
  list.insertBefore(f, el);
}
function demote() {
  whenSteady(() => {
    if (!hotHead || !stdHead) return; let moved = false;
    for (const it of [...list.querySelectorAll('.item.hot')]) if (Date.now() - Number(it.dataset.posted) >= PRIO_MS) { it.classList.replace('hot', 'std'); stdHead.after(it); moved = true; }
    if (moved) { sortGroup(stdHead); recount(); }
  });
}
function pullFresh() {
  whenSteady(async () => {
    if (!stdHead || document.hidden) return;
    try {
      const r = await (await fetch(`/api/fresh?after=${maxId}`)).json();
      if (!r.ok || !r.items.length) return;
      const tmp = document.createElement('div');
      for (const x of r.items) {
        maxId = Math.max(maxId, x.id);
        if (list.querySelector(`.item[data-id="${x.id}"]`)) continue;
        tmp.innerHTML = x.html; const el = tmp.firstElementChild;
        el.classList.add('pop');
        (x.kind === 'hot' && hotHead ? hotHead : stdHead).after(el);
      }
      sortGroup(hotHead); sortGroup(stdHead);
      applyFilter(); recount(); refreshBadge();
      if (!current) openItem(items()[0]);
    } catch { /* offline: try again next time */ }
  });
}
setInterval(pullFresh, 8000); setInterval(demote, 15000); demote();

// Start on the draft in the address (?open=id), else the top one.
const want = new URLSearchParams(location.search).get('open');
const wanted = want && list.querySelector(`.item[data-id="${want}"]`);
if (wanted || (!want && items()[0])) openItem(wanted || items()[0]);
else if (want) { pane.innerHTML = '<div class="empty">Loading…</div>'; fetchCard(want).then(h => { pane.innerHTML = h || '<div class="empty">That email no longer exists.</div>'; }); }
else showEmpty('All caught up');
