// Settings: the forms and the recruiter list.
'use strict';
// Cc chip field: type an address and press Return (or comma) to add it, like adding a skill on LinkedIn — each
// add or remove saves right away through the same /api/cc call the old comma box used, so nothing else changes.
(() => {
  const field = document.getElementById('cc-field');
  if (!field) return;
  const input = document.getElementById('cc-add'), msg = document.getElementById('cc-msg');
  const say = (t, bad) => { msg.textContent = t; msg.className = t ? (bad ? 'sub bad' : 'sub ok') : ''; };
  const current = () => [...field.querySelectorAll('[data-cc]')].map(c => c.dataset.cc);
  function renderChip(email) {
    const span = document.createElement('span'); span.className = 'chip'; span.dataset.cc = email; span.append(email);
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'chip-x'; x.setAttribute('data-cc-remove', ''); x.setAttribute('aria-label', `Remove ${email}`);
    x.innerHTML = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
    span.append(x);
    field.insertBefore(span, input);
  }
  async function save(list) {
    input.disabled = true;
    const j = await post('/api/cc', { emails: list.join(',') });
    input.disabled = false;
    if (!j.ok) { say(j.error || 'Could not save.', true); return false; }
    for (const c of [...field.querySelectorAll('[data-cc]')]) c.remove();
    for (const e of j.emails) renderChip(e);
    input.placeholder = j.emails.length ? 'Add another\u2026' : 'name@example.com';
    say('');
    return true;
  }
  async function add(raw) {
    const email = raw.trim().replace(/,+$/, '');
    if (!email) return;
    if (current().some(c => c.toLowerCase() === email.toLowerCase())) { input.value = ''; return; }
    if (await save([...current(), email])) input.value = '';
  }
  function remove(email) { save(current().filter(c => c !== email)); }
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(input.value); }
    else if (e.key === 'Backspace' && !input.value) { const last = current().at(-1); if (last) remove(last); }
  });
  input.addEventListener('blur', () => { if (input.value.trim()) add(input.value); });
  field.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-cc-remove]') : null;
    if (btn) remove(btn.closest('[data-cc]').dataset.cc);
  });
})();
async function saveLane(id, b) {
  const input = [...document.querySelectorAll('[data-lane]')].find(i => i.dataset.lane === id);
  const msg = [...document.querySelectorAll('[data-lane-msg]')].find(m => m.dataset.laneMsg === id);
  b.disabled = true; const j = await post('/api/lanes', { id, phrases: input.value }); b.disabled = false;
  if (j.ok) { input.value = j.phrases.join(', '); msg.textContent = j.phrases.length ? 'Saved' : 'Cleared'; msg.className = 'sub ok'; }
  else { msg.textContent = j.error || 'Could not save'; msg.className = 'sub bad'; }
}
async function verify(b) {
  b.disabled = true; const j = await post('/api/verify-email'); b.disabled = false;
  const m = document.getElementById('vmsg'); m.textContent = j.ok ? 'Login OK' : j.error; m.className = j.ok ? 'ok' : 'bad';
}
async function blockAddr(addr, b) {
  if (!(await rvConfirm(`Block ${addr}? Runner will never send them anything, and their unsent emails are skipped.`, { ok: 'Block' }))) return;
  b.disabled = true; const j = await post('/api/blacklist', { term: addr }); if (j.ok) location.reload(); else { b.disabled = false; rvAlert(j.error); }
}
async function bladd(b) {
  const t = document.getElementById('bl-term').value; if (!t.trim()) return;
  b.disabled = true; const j = await post('/api/blacklist', { term: t });
  if (j.ok) { if (j.skipped) await rvAlert(`${j.skipped} email${j.skipped === 1 ? '' : 's'} to them in your Queue ${j.skipped === 1 ? 'was' : 'were'} skipped.`); location.reload(); } else { rvAlert(j.error); b.disabled = false; }
}
async function blrm(id) { if (!(await rvConfirm('Unblock this recruiter?', { ok: 'Unblock' }))) return; const j = await post(`/api/blacklist/${id}/delete`); if (j.ok) location.reload(); else rvAlert(j.error); }
function lockFields() { const o = {}; document.querySelectorAll('#lockform [name]').forEach(e => { o[e.name] = e.value; }); return o; }
function lockPrefill(d) { const f = document.getElementById('lock-fold'); if (f) f.open = true; const i = document.querySelector('#lockform [name=domain]'); i.value = d; i.focus(); }

async function vsave(b) {
  const box = b.closest('details'); const [sel, date, note] = box.querySelectorAll('.vbody select, .vbody input');
  const d = date.value.trim(), t = new Date(`${d}T00:00:00Z`);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
  if (d && !valid) { await rvAlert('Enter the date as YYYY-MM-DD, for example 2026-11-21. Leave it empty for today.'); date.focus(); return; }
  b.disabled = true; const j = await post('/api/vendor-status', { address: box.dataset.addr, status: sel.value || 'clear', on_date: d, note: note.value });
  if (j.ok) location.reload(); else { rvAlert(j.error); b.disabled = false; }
}

// ── A recruiter's page (/recruiter/<address>) ──
const raddr = () => document.querySelector('.recruiter')?.dataset.addr;
async function rtold(b) {
  b.disabled = true;
  const j = await post('/api/told-location', { address: raddr(), place: document.getElementById('r-told').value });
  if (j.ok) location.reload(); else { rvAlert(j.error); b.disabled = false; }
}
async function rsave(b) {
  const sel = document.getElementById('r-status'), date = document.getElementById('r-date'), note = document.getElementById('r-note');
  const d = date.value.trim(), t = new Date(`${d}T00:00:00Z`);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
  if (d && !valid) { await rvAlert('Enter the date as YYYY-MM-DD, for example 2026-11-21. Leave it empty for today.'); date.focus(); return; }
  b.disabled = true; const j = await post('/api/vendor-status', { address: raddr(), status: sel.value || 'clear', on_date: d, note: note.value });
  if (j.ok) location.reload(); else { rvAlert(j.error); b.disabled = false; }
}
async function rlock(b) {
  const box = document.getElementById('r-lock'), f = (n) => box.querySelector(`[name=${n}]`).value;
  const data = { domain: box.dataset.domain, local: f('scope') === 'local' ? box.dataset.local : '', resume_folder: f('resume_folder'), reason: f('reason') };
  simple('/api/locks', data, b);
}

function addLock(b) { simple('/api/locks', lockFields(), b); }

// Single-key shortcuts: stored in this browser only (it's about your keyboard, not Runner's data).
(() => {
  const box = document.getElementById('keys-on');
  if (!box) return;
  box.checked = rvKeys();
  box.addEventListener('change', () => { try { if (box.checked) localStorage.removeItem('rv-keys'); else localStorage.setItem('rv-keys', 'off'); } catch { /* storage blocked */ } });
})();

// Notifications: per browser, like the shortcuts. Turning it on asks the browser for permission.
(() => {
  const box = document.getElementById('notify-on'), msg = document.getElementById('notify-msg');
  if (!box) return;
  if (!('Notification' in window)) { box.disabled = true; msg.textContent = 'This browser can’t show notifications. On iPhone, add Runner to the Home Screen first.'; return; }
  box.checked = rvNotifyOn();
  box.addEventListener('change', async () => {
    if (box.checked && Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') {
      box.checked = false; msg.textContent = 'Notifications are blocked for this site. Allow them in the browser’s site settings.'; msg.className = 'sub bad'; return;
    }
    try { if (box.checked) localStorage.setItem('rv-notify', '1'); else localStorage.removeItem('rv-notify'); } catch { /* storage blocked */ }
    if (box.checked) rvNotifyBaseline();
  });
})();

// Recruiters is hundreds of rows, so it loads when you're about to open it (pointer over it, or focus) rather than
// with the page. If it arrives after the fold has opened, the card grows to fit it.
(() => {
  const fold = document.getElementById('recruiters'), slot = fold?.querySelector('[data-src]');
  if (!slot) return;
  let loading = null;
  const fromLink = location.hash === '#recruiters';
  const load = () => loading ||= fetch(slot.dataset.src).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); }).then((html) => {
    const h0 = fold.getBoundingClientRect().height;
    slot.innerHTML = html;
    if (fold.open && !fold.classList.contains('closing')) Motion.grow(fold, h0);
    // Arrived via the nav shortcut: land right on the filter box, ready to type, instead of making you scroll to it.
    if (fromLink) {
      fold.scrollIntoView({ block: 'start' });
      slot.querySelector('input[data-filter]')?.focus();
    }
  }).catch(() => { slot.innerHTML = '<p class="muted">Could not load the recruiters. Reload the page to try again.</p>'; loading = null; });
  const summary = fold.querySelector('summary');
  summary.addEventListener('pointerenter', load, { once: true });
  summary.addEventListener('focus', load, { once: true });
  fold.addEventListener('toggle', () => { if (fold.open) load(); });
  if (fromLink) { fold.open = true; fold.scrollIntoView({ block: 'start' }); load(); }
})();
