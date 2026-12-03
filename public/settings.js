// Settings: the forms and the recruiter list.
'use strict';
async function doRescue(b) {
  const m = document.getElementById('rmsg');
  b.disabled = true; m.textContent = 'Reading nvoids… (can take a few minutes)';
  const j = await post('/api/rescue', { hours: Number(document.getElementById('rh').value) });
  b.disabled = false;
  m.textContent = j.ok ? `${j.found} missed posting(s), ${j.drafted} new draft(s).` : j.error; m.className = j.ok ? 'sub' : 'sub bad';
}
async function saveCc(b) {
  const input = document.getElementById('cc-emails'), msg = document.getElementById('cc-msg');
  b.disabled = true; const j = await post('/api/cc', { emails: input.value }); b.disabled = false;
  if (j.ok) { input.value = j.emails.join(', '); msg.textContent = 'Saved. Applies to queued and future recruiter emails.'; msg.className = 'sub ok'; }
  else { msg.textContent = j.error || 'Could not save CC recipients.'; msg.className = 'sub bad'; }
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
