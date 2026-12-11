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

