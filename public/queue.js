// Queue: one email at a time in the middle of the screen. The list of every draft sits in a drawer (All drafts, or
// l) so it isn't always in view. It opens on the top draft; Approve or Skip moves straight to the next, which is
// fetched ahead so it appears at once. Keys: j/k ↑/↓ or ‹ › move, a approve, s skip, r re-match, l the list,
// / filter, x select (in the list), n new draft from a JD, esc closes the list.
'use strict';
const list = document.getElementById('list'), pane = document.getElementById('pane'), filter = document.getElementById('filter');
const drawer = document.getElementById('drawer'), posEl = document.getElementById('q-pos');
const drawerOpen = () => document.body.classList.contains('drawer-open');
function setDrawer(on) {
  if (on === drawerOpen()) return;
  document.body.classList.toggle('drawer-open', on);
  drawer.inert = !on;
  for (const b of document.querySelectorAll('[data-drawer]')) b.setAttribute('aria-expanded', String(on));
  if (on) { current?.scrollIntoView({ block: 'center' }); (current || filter).focus({ preventScroll: true }); }
  else document.querySelector('[data-drawer]')?.focus({ preventScroll: true });
}
document.addEventListener('click', (e) => {
  const t = e.target instanceof Element ? e.target : null;
  if (t?.closest('[data-drawer]')) setDrawer(!drawerOpen());
  else if (t?.closest('[data-drawer-close]')) setDrawer(false);
  else { const m = t?.closest('[data-move]'); if (m) move(Number(m.dataset.move)); }
});
// Drag the drawer closed. It follows the finger 1:1 from where it was grabbed (after 10 px, and only for a leftward,
// mostly horizontal move, so the list still scrolls). Pulling it right meets rubber-band resistance. On release the
// finger's speed is projected forward with Apple's deceleration curve to decide open or closed, and a spring carries
// that same speed home, so there is no seam between dragging and animating. Grab it mid-flight and it stops there.
(() => {
  const scrim = document.querySelector('.scrim'), reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const W = () => drawer.getBoundingClientRect().width;
  let start = null, x = 0, hist = [], dragging = false, raf = 0, justDragged = false;
  const set = (v) => { x = v; drawer.style.transform = `translateX(${v}px)`; scrim.style.opacity = String(Math.max(0, Math.min(1, 1 + v / W()))); };
  const rubber = (o, d = W(), c = 0.55) => (o * d * c) / (d + c * Math.abs(o));
  const project = (v, d = 0.998) => (v / 1000) * d / (1 - d);
  function spring(target, v0, done) {
    // Apple's drawer spring (response 0.3 s). Closing may overshoot off-screen (damping 0.8); returning open is
    // critically damped (1.0), because an overshoot there would pull the drawer off the screen's edge.
    const response = 0.3, zeta = target === 0 ? 1 : 0.8;
    const k = (2 * Math.PI / response) ** 2, c = 4 * Math.PI * zeta / response;
    let pos = x, vel = v0, last = performance.now();
    drawer.classList.add('springing');
    const step = (now) => {
      let dt = Math.min(0.064, (now - last) / 1000); last = now;
      while (dt > 0) { const h = Math.min(dt, 1 / 240); vel += (-k * (pos - target) - c * vel) * h; pos += vel * h; dt -= h; }
      if (Math.abs(pos - target) < 0.5 && Math.abs(vel) < 8) { set(target); done(); return; }
      set(target === 0 ? Math.min(pos, 0) : pos); raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }
  const settle = () => { drawer.style.transform = ''; scrim.style.opacity = ''; requestAnimationFrame(() => drawer.classList.remove('springing')); };
  drawer.addEventListener('pointerdown', (e) => {
    if (!drawerOpen() || e.button !== 0 || reduce.matches || (e.target instanceof Element && e.target.closest('input, textarea, select'))) return;
    cancelAnimationFrame(raf);                                        // interrupt: start from where it is now
    start = { x: e.clientX, y: e.clientY, id: e.pointerId, base: drawer.classList.contains('springing') ? x : 0 };
    hist = [{ x: e.clientX, t: e.timeStamp }]; dragging = false;
  });
  drawer.addEventListener('pointermove', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!dragging) {
      if (Math.hypot(dx, dy) < 10) return;
      if (Math.abs(dy) > Math.abs(dx) || (dx > 0 && start.base === 0)) { start = null; return; }   // a scroll
      dragging = true; drawer.setPointerCapture(e.pointerId); drawer.classList.add('dragging');
      start.x = e.clientX;                                            // track from here: no jump on grab
    }
    hist.push({ x: e.clientX, t: e.timeStamp }); if (hist.length > 6) hist.shift();
    const raw = start.base + (e.clientX - start.x);
    set(raw > 0 ? rubber(raw) : raw);
  });
  const end = (e) => {
    if (!start || e.pointerId !== start.id) return;
    const was = dragging; start = null; dragging = false;
    if (!was) { if (drawer.classList.contains('springing')) spring(x > -W() / 2 ? 0 : -W(), 0, () => {}); return; }
    drawer.classList.remove('dragging'); justDragged = true; setTimeout(() => { justDragged = false; }, 0);
    const a = hist[0], b = hist[hist.length - 1];
    const v = b.t > a.t ? (b.x - a.x) / (b.t - a.t) * 1000 : 0;      // px/s at release
    const close = x + project(v) < -W() / 2;                          // where the throw would land, not where it was let go
    spring(close ? -W() : 0, v, () => { if (close) setDrawer(false); settle(); });
  };
  drawer.addEventListener('pointerup', end);
  drawer.addEventListener('pointercancel', end);
  drawer.addEventListener('click', (e) => { if (justDragged) { e.preventDefault(); e.stopPropagation(); } }, true);
})();

// "3 of 70": where you are. Updated when you move, never while you read.
function updatePos() {
  const all = items(), i = all.indexOf(current);
  posEl.textContent = all.length ? (i >= 0 ? `${i + 1} of ${all.length}` : `${all.length} waiting`) : '';
  for (const b of document.querySelectorAll('[data-move]')) b.disabled = !all.length || (i >= 0 && (Number(b.dataset.move) < 0 ? i === 0 : i === all.length - 1));
}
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
  const was = list.querySelector('.item.active');
  if (was) { was.classList.remove('active'); was.setAttribute('aria-selected', 'false'); }
  el.classList.add('active'); el.setAttribute('aria-selected', 'true'); current = el;
  if (drawerOpen()) { el.scrollIntoView({ block: 'nearest' }); if (focusList) el.focus({ preventScroll: true }); }
  updatePos();
  history.replaceState(history.state, '', `/?open=${el.dataset.id}`);
  // Already on screen (the server draws the first email into the page): keep it, don't fetch and redraw it.
  if (!fresh && pane.querySelector(`#app-${el.dataset.id}`)) {
    pane.dataset.shownAt ||= String(performance.now());
    const n = next(); if (n && !ahead.has(n.dataset.id)) fetchCard(n.dataset.id).then(h => { if (h) ahead.set(n.dataset.id, h); });
    return;
  }
  let html = !fresh && ahead.get(el.dataset.id);
  ahead.delete(el.dataset.id);
  if (!html) { pane.innerHTML = '<div class="empty">Loading…</div>'; html = await fetchCard(el.dataset.id); }
  if (current !== el) return;
  pane.innerHTML = html || '<div class="empty">Could not load this email. Pick it again from All drafts.</div>';
  Motion.enter(pane);   // the next email settles in from just below
  pane.dataset.shownAt = String(performance.now());
  scrollTo(0, 0);
  const n = next();   // fetch the next one now, so Approve → next is instant
  if (n && !ahead.has(n.dataset.id)) fetchCard(n.dataset.id).then(h => { if (h) ahead.set(n.dataset.id, h); });
}
function showEmpty(text) {
  current = null; history.replaceState(history.state, '', '/');
  pane.innerHTML = `<div class="empty"><h3>${text}</h3><p>Nothing waiting. Paste a job description anywhere to add one.</p></div>`;
  updatePos();
}

// A draft's buttons ignore clicks for 350 ms after it appears, so the second click of a double-click (or a quick
// second a / s) can't act on the next draft, which you haven't read.
pane.addEventListener('click', (e) => {
  const b = e.target instanceof Element ? e.target.closest('button') : null;
  if (b && performance.now() - Number(pane.dataset.shownAt || 0) < 350) { e.preventDefault(); e.stopPropagation(); }
}, true);
list.addEventListener('click', (e) => {
  if (e.target.matches('input[type=checkbox]')) { updateBulk(); return; }
  const it = e.target.closest('.item'); if (it) { openItem(it); if (!list.classList.contains('selecting')) setDrawer(false); }
});
function move(d) { const all = items(); if (!all.length) return; let i = all.indexOf(current); i = i < 0 ? 0 : Math.max(0, Math.min(all.length - 1, i + d)); openItem(all[i], true); }
// A draft opened straight from its address (a JD you just pasted, a link from Sent or Postings) is outside the order
// you were working in, so finishing it returns you to the draft you were on before (?back=id), else to the top,
// never to its neighbour somewhere in the middle of the list.
const params = new URLSearchParams(location.search);
let detour = params.get('open') ? { id: params.get('open'), back: params.get('back') } : null;
// el: the row the action was for. It may no longer be the open one if you moved on while the request ran.
function markDone(el, text) {
  if (!el) return;
  const wasOpen = el === current;
  const n = next();
  el.classList.add('gone'); el.classList.remove('active'); el.setAttribute('aria-selected', 'false');
  const box = el.querySelector('input'); if (box) box.checked = false;
  updateBulk(); recount(); refreshBadge();
  if (!wasOpen) { updatePos(); return; }
  current = null;
  let to = n;
  if (detour && detour.id === el.dataset.id) {
    const back = detour.back && list.querySelector(`.item[data-id="${detour.back}"]:not(.gone)`);
    to = (back && !back.hidden) ? back : items()[0] || null;
    detour = null;
  }
  if (to) openItem(to, true); else showEmpty(text === 'Queued' ? 'All caught up' : text);
}
// After an approval, check on that email for a while: if the send-time rules hold it (a repost, a second resume to
// the same recruiter today, the weekly limit…) or the send fails, say so here and put it back under Needs attention,
// so it never looks as if it was skipped.
function watchApproved(id) {
  let tries = 0;
  const check = async () => {
    tries++;
    let r; try { r = await (await fetch(`/api/status/${id}`)).json(); } catch { r = null; }
    if (r?.ok && (r.status === 'held' || r.status === 'failed')) return flagged(r);
    if (r?.ok && r.status !== 'queued' && r.status !== 'sending') return;   // sent, or moved on
    if (tries < 45) setTimeout(check, 2000);                                // ~90 s: manual JDs go out within seconds
  };
  setTimeout(check, 1500);
}
const fixHead = () => list.querySelector('.group[data-kind=fix]');
function flagged(r) {
  const what = r.status === 'held' ? 'went to Needs attention, not sent' : 'failed to send and is in Needs attention';
  toast(`“${r.title}” → ${r.to_email} ${what}: ${r.hold_reason || r.error || ''}`, r.id);
  fetch(`/api/card/${r.id}`).catch(() => {});
  // Put its row back under Needs attention (making that group if the page had none).
  const old = list.querySelector(`.item[data-id="${r.id}"]`);
  if (!old) return;
  let head = fixHead();
  if (!head) {
    head = document.createElement('div'); head.className = 'group'; head.dataset.kind = 'fix'; head.innerHTML = 'Needs attention <b>0</b>';
    const before = list.querySelector('.group[data-kind=std]'); list.insertBefore(head, before || list.firstChild);
  }
  old.classList.remove('gone', 'hot', 'std'); old.classList.add('fix');
  const s = old.querySelector('.s'); if (s && !s.querySelector('.tag.held, .tag.bad')) s.insertAdjacentHTML('afterbegin', r.status === 'held' ? '<span class="tag held">Held</span> ' : '<span class="tag bad">Failed</span> ');
  whenSteady(() => { head.after(old); recount(); applyFilter(); refreshBadge(); });
}
function toast(text, id) {
  let t = document.getElementById('rv-toast');
  if (!t) { t = document.createElement('div'); t.id = 'rv-toast'; t.className = 'toast'; t.setAttribute('role', 'alert'); document.body.append(t); }
  t.innerHTML = '';
  const p = document.createElement('span'); p.textContent = text; t.append(p);
  const open = document.createElement('button'); open.type = 'button'; open.className = 'small primary'; open.textContent = 'Open';
  open.onclick = () => { hideToast(t); const el = list.querySelector(`.item[data-id="${id}"]`); if (el) openItem(el, true); else location.href = `/?open=${id}`; };
  const close = document.createElement('button'); close.type = 'button'; close.className = 'small ghost'; close.textContent = 'Dismiss';
  close.onclick = () => hideToast(t);
  t.append(open, close); t.hidden = false;
}
// It goes back up the way it dropped in.
function hideToast(t) {
  if (t.hidden) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { t.hidden = true; return; }
  const a = t.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px)' }], { duration: 160, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' });
  const done = () => { t.hidden = true; a.cancel(); };
  a.finished.then(done, done);
}

// The Cc dropdown next to the Cc field: picking a saved address adds it instead of replacing the field (so more
// than one can be Cc'd), then drops out of the list so it can't be picked twice.
function addCc(id, sel) {
  const pick = sel.value;
  if (!pick) return;
  const input = document.getElementById(id);
  const have = input.value.split(',').map(s => s.trim()).filter(Boolean);
  if (!have.some(c => c.toLowerCase() === pick.toLowerCase())) input.value = [...have, pick].join(', ');
  sel.querySelector(`option[value="${CSS.escape(pick)}"]`)?.remove();
  sel.value = '';
}
async function approveCard(id, btn) {
  const c = document.getElementById(`app-${id}`); const data = {};
  for (const el of c.querySelectorAll('[name]')) { if (el.name === 'body') { if (el.value !== el.defaultValue) data.body = el.value; } else data[el.name] = el.value; }
  btn.disabled = true;
  const el = list.querySelector(`.item[data-id="${id}"]`);
  let j; try { j = await post(`/api/approve/${id}`, data); } catch (e) { j = { ok: false, error: `Could not reach Runner: ${e.message}` }; }
  if (j.ok) { const title = el?.querySelector('.t')?.textContent ?? ''; markDone(el, 'Queued'); watchApproved(id); offerUndo(el, id, title, 'approve'); return; }
  const m = c.isConnected && c.querySelector('.msg');
  if (m) m.textContent = j.error; else rvAlert(j.error || 'Approve failed');
  btn.disabled = false;
}
async function cardAction(url, id, btn, doneText, confirmText) {
  if (confirmText && !(await rvConfirm(confirmText))) return;
  if (btn) btn.disabled = true;
  const el = list.querySelector(`.item[data-id="${id}"]`);
  let j; try { j = await post(url, {}); } catch (e) { j = { ok: false, error: e.message }; }
  if (!j.ok) { rvAlert(j.error || 'Failed'); if (btn) btn.disabled = false; return; }
  const title = el?.querySelector('.t')?.textContent ?? '';
  if (doneText) markDone(el, doneText); else if (el === current) openItem(current, false, true);
  if (doneText === 'Skipped') offerUndo(el, id, title);
}

// Skipping asks nothing: it happens at once and offers Undo for a few seconds (⌘Z works too). Undo puts the email
// back in Ready and opens it again. Approving offers Stop the same way, for a typo spotted right after: the email
// leaves the send line and opens in Ready to fix (it can still be stopped later from Queued, until it goes out).
let undoTimer = 0;
function offerUndo(el, id, title, kind = 'skip') {
  const skip = kind === 'skip';
  let t = document.getElementById('rv-undo');
  if (!t) { t = document.createElement('div'); t.id = 'rv-undo'; t.className = 'undo'; t.setAttribute('role', 'status'); document.body.append(t); }
  const hide = () => { t.classList.remove('on'); clearTimeout(undoTimer); };
  const label = document.createElement('span'); label.textContent = `${skip ? 'Skipped' : 'Approved'}${title ? ` “${title}”` : ''}`;
  const b = document.createElement('button'); b.type = 'button'; b.className = 'small'; b.textContent = skip ? 'Undo' : 'Stop'; b.dataset.undo = '';
  b.onclick = async () => {
    b.disabled = true;
    let j; try { j = await post(skip ? `/api/unskip/${id}` : `/api/stop/${id}`); } catch (e) { j = { ok: false, error: e.message }; }
    hide();
    if (!j.ok) { rvAlert(j.error || (skip ? 'Could not undo the skip' : 'Could not stop it')); return; }
    if (!el) { location.href = `/?open=${id}`; return; }
    el.classList.remove('gone'); applyFilter(); recount();
    openItem(el, false, true);
  };
  t.replaceChildren(label, b);
  requestAnimationFrame(() => t.classList.add('on'));
  clearTimeout(undoTimer); undoTimer = setTimeout(hide, skip ? 6000 : 10000);
}
async function holdAction(id, decision, btn) {
  const sel = btn.closest('.draft')?.querySelector('select[name=resume_folder]');
  const el = list.querySelector(`.item[data-id="${id}"]`);
  btn.disabled = true; const j = await post(`/api/hold/${id}`, { decision, resume_folder: sel ? sel.value : '' });
  if (!j.ok) { rvAlert(j.error); btn.disabled = false; return; }
  if (decision === 'to_draft') { if (el === current) openItem(current, false, true); }
  else { markDone(el, 'Back in the queue'); watchApproved(id); }
}
// "Location mentioned: Dallas": put the sentence at the end of your intro paragraph ("I am Jane…"), or after
// the greeting if there isn't one. It's an edit like any other, so it stays even if you switch resumes.
function addToldLine(btn) {
  const d = btn.closest('.draft'), ta = d?.querySelector('textarea[name=body]');
  if (!ta) return;
  const line = btn.dataset.line;
  if (ta.value.includes(line)) { setLabel(btn, 'Added'); btn.disabled = true; return; }
  const paras = ta.value.split(/\n\s*\n/);
  let i = paras.findIndex(p => /^\s*(?:I am|I'm|I’m)\b/.test(p));
  if (i < 0) i = paras.length > 1 ? 1 : 0;
  paras[i] = `${paras[i].replace(/\s+$/, '')} ${line}`;
  ta.value = paras.join('\n\n');
  ta.closest('details').open = true;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  setLabel(btn, 'Added'); btn.disabled = true;
}
async function saveTold(input) {
  input.disabled = true;
  let j; try { j = await post('/api/told-location', { address: input.dataset.told, place: input.value }); } catch (e) { j = { ok: false, error: e.message }; }
  input.disabled = false;
  if (!j.ok) { rvAlert(j.error || 'Could not save'); return; }
  if (current) openItem(current, false, true);
}

// Switching the resume updates the whole card at once: match details, warning boxes, buttons and the message, all
// built for every resume when the card was drawn (the .kw-data JSON, see draftView in src/ui.js). So what you see is
// what Approve sends. A message you edited stays as you wrote it. The choice is saved straight away, so a reload
// or another device shows it too; if the save is refused (say a resume lock), the menu goes back.
document.addEventListener('change', async (e) => {
  const sel = e.target;
  if (!(sel instanceof HTMLSelectElement) || sel.name !== 'resume_folder') return;
  const d = sel.closest('.draft');
  if (!d) return;
  let all = null; try { all = JSON.parse(d.querySelector('.kw-data').textContent); } catch { /* no data */ }
  const prev = d.dataset.folder ?? [...sel.options].find(o => o.defaultSelected)?.value ?? '';
  const show = (folder) => {
    const v = all?.[folder];
    if (!v) return;
    d.dataset.folder = folder;
    const kw = d.querySelector('.kw');
    if (kw) kw.innerHTML = v.kw;
    d.querySelector('.kw-count').textContent = `${v.found} found, ${v.missing} missing`;
    d.querySelector('.kw-score').textContent = `${v.score}% match`;
    const box = d.querySelector('.notices');
    if (box) { box.innerHTML = v.notices; box.hidden = !v.notices; }
    const acts = d.querySelector('.d-actions');
    if (acts && v.actions) acts.innerHTML = v.actions;
    const ta = d.querySelector('textarea[name=body]');
    // Untouched since the card was drawn (or last swapped): take this resume's text. Typed in: leave it alone.
    if (ta && v.body != null && ta.value === ta.defaultValue) {
      ta.value = ta.defaultValue = v.body;
      ta.dispatchEvent(new Event('input', { bubbles: true }));   // re-fits the box to the new text
    }
    const id = d.id.replace('app-', '');
    const item = list.querySelector(`.item[data-id="${id}"]`);
    if (item) item.title = `${item.title.split('\n')[0]}\n${v.tip}`;
  };
  show(sel.value);
  const id = d.id.replace('app-', '');
  let j; try { j = await post(`/api/resume/${id}`, { resume_folder: sel.value }); } catch (err) { j = { ok: false, error: `Could not reach Runner: ${err.message}` }; }
  if (!j.ok && sel.isConnected) {
    rvAlert(j.error || 'Could not change the resume');
    sel.value = prev; show(prev);
  }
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
const selected = () => [...list.querySelectorAll('.item:not(.gone) input:checked')].map(c => Number(c.closest('.item').dataset.id));
function updateBulk() {
  const on = list.classList.contains('selecting');
  for (const it of list.querySelectorAll('.item')) { const c = it.querySelector('input'); if (on && c) it.setAttribute('aria-checked', String(c.checked)); else it.removeAttribute('aria-checked'); }
  list.setAttribute('aria-multiselectable', String(on));
  const n = selected().length; document.getElementById('bulk').classList.toggle('on', n > 0); document.getElementById('bulk-n').textContent = n; }
async function bulk(action, btn) {
  const ids = selected(); if (!ids.length) return;
  if (action === 'skip' && !(await rvConfirm(`Skip ${ids.length} email${ids.length === 1 ? '' : 's'}?`, { ok: 'Skip' }))) return;
  btn.disabled = true; setLabel(btn, action === 'rematch' ? 'Re-matching…' : 'Skipping…');
  const j = await post('/api/bulk', { action, ids });
  if (!j.ok) await rvAlert(j.error);
  else if (j.errors?.length) await rvAlert(`${j.done} of ${ids.length} done. Not changed:\n${j.errors.join('\n')}`);
  location.reload();
}
function selectAllShown(on) { for (const it of items()) { const c = it.querySelector('input'); if (c) c.checked = on; } list.classList.toggle('selecting', on); updateBulk(); }
function toggleSelect(b) { const on = list.classList.toggle('selecting'); if (!on) selectAllShown(false); else updateBulk(); setLabel(b, on ? 'Cancel' : 'Select'); }

// Keyboard
document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  const t = e.target, typing = typingIn(t);
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !typing) { const u = document.querySelector('#rv-undo.on [data-undo]'); if (u) { e.preventDefault(); u.click(); return; } }
  if (e.key === 'Escape') { if (drawerOpen()) setDrawer(false); else if (typing) t.blur(); return; }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key.length === 1 && !rvKeys()) return;   // single-key shortcuts are off (Settings); arrows still move
  const click = (sel) => { const b = pane.querySelector(sel); if (b) b.click(); };
  if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); move(1); }
  else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
  else if (e.key === 'Enter' && t.classList?.contains('item')) { openItem(t); setDrawer(false); }
  else if (e.key === 'l') { e.preventDefault(); setDrawer(!drawerOpen()); }
  else if (e.key === '/') { e.preventDefault(); setDrawer(true); filter.focus(); }
  else if (e.key === 'x' && current) { const c = current.querySelector('input'); if (c) { c.checked = !c.checked; updateBulk(); } }
  else if (e.key === 'a' && current) click('[data-act=approve]');
  else if (e.key === 's' && current) click('[data-act=skip]');
  else if (e.key === 'r' && current) click('[data-act=rematch]');
});

// Group counts include drafts beyond the first few hundred the server renders.
const shown = (g) => { let n = 0, el = g.nextElementSibling; while (el && !el.classList.contains('group')) { if (el.classList.contains('item') && !el.classList.contains('gone')) n++; el = el.nextElementSibling; } return n; };
for (const g of list.querySelectorAll('.group')) g.dataset.hidden = Number(g.querySelector('b').textContent) - shown(g);
function recount() { for (const g of list.querySelectorAll('.group')) g.querySelector('b').textContent = shown(g) + Number(g.dataset.hidden || 0); }

// New drafts join the list quietly every few seconds (no flash, no counter in the bar); after the priority window
// they move down to Ready. The open email never changes under you.
const PRIO_MS = Number(list.dataset.prioMs || 600000);
const hotHead = list.querySelector('.group[data-kind=hot]'), stdHead = list.querySelector('.group[data-kind=std]');
let maxId = Math.max(0, ...[...list.querySelectorAll('.item')].map(i => Number(i.dataset.id)));
// New: best match first. Ready: newest listing first (nvoids posting time, or when you pasted it).
const byMatch = (a, b) => (Number(b.dataset.match || -1) - Number(a.dataset.match || -1)) || Number(b.dataset.id) - Number(a.dataset.id);
const byNewest = (a, b) => (Number(b.dataset.ts || 0) - Number(a.dataset.ts || 0)) || Number(b.dataset.id) - Number(a.dataset.id);
function sortGroup(head) {
  if (!head) return;
  const rows = []; let el = head.nextElementSibling;
  while (el && !el.classList.contains('group')) { if (el.classList.contains('item')) rows.push(el); el = el.nextElementSibling; }
  rows.sort(head.dataset.kind === 'std' ? byNewest : byMatch);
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
        (x.kind === 'hot' && hotHead ? hotHead : stdHead).after(el);
        // A repost replaced an older draft of the same job: that row leaves, and if it was open, this one opens.
        for (const old of (x.replaces || []).map(id => list.querySelector(`.item[data-id="${id}"]`)).filter(Boolean)) {
          const wasOpen = old === current;
          old.remove();
          if (wasOpen) { current = null; openItem(el); }
        }
      }
      sortGroup(hotHead); sortGroup(stdHead);
      applyFilter(); recount(); refreshBadge();
      if (!current) openItem(items()[0]);
    } catch { /* offline: try again next time */ }
  });
}
setInterval(pullFresh, 8000); setInterval(demote, 15000); demote();

// Start on the draft in the address (?open=id), else the top one.
const want = params.get('open');
const wanted = want && list.querySelector(`.item[data-id="${want}"]`);
if (wanted || (!want && items()[0])) openItem(wanted || items()[0]);
else if (want && !pane.querySelector(`#app-${want}`)) { pane.innerHTML = '<div class="empty">Loading…</div>'; fetchCard(want).then(h => { pane.innerHTML = h || '<div class="empty">That email no longer exists.</div>'; }); }
else if (!want && !pane.firstElementChild) showEmpty('All caught up');
