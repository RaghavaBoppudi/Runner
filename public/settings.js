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
  if (!(await rvConfirm(`Block ${addr}? RuNvoids will never send them anything, and their unsent emails are skipped.`, { ok: 'Block' }))) return;
  b.disabled = true; const j = await post('/api/blacklist', { term: addr }); if (j.ok) location.reload(); else { b.disabled = false; rvAlert(j.error); }
}
async function bladd(b) {
  const t = document.getElementById('bl-term').value; if (!t.trim()) return;
  b.disabled = true; const j = await post('/api/blacklist', { term: t });
  if (j.ok) { if (j.skipped) await rvAlert(`${j.skipped} open draft(s) from them were skipped.`); location.reload(); } else { rvAlert(j.error); b.disabled = false; }
}
async function blrm(id) { if (!(await rvConfirm('Unblock this recruiter?', { ok: 'Unblock' }))) return; const j = await post(`/api/blacklist/${id}/delete`); if (j.ok) location.reload(); else rvAlert(j.error); }
function lockFields() { const o = {}; document.querySelectorAll('#lockform [name]').forEach(e => { o[e.name] = e.value; }); return o; }
function lockPrefill(d) { const f = document.getElementById('lock-fold'); if (f) f.open = true; const i = document.querySelector('#lockform [name=domain]'); i.value = d; i.focus(); }

// Recruiter rows build their editor when first opened (a thousand hidden copies were most of the page's weight).
const vt = document.getElementById('vt'), vtBody = document.getElementById('vt-body');
if (vt) {
  vt.addEventListener('toggle', (e) => {
    const d = e.target;
    if (!d.open || d.querySelector('.vbody')) return;
    const body = vtBody.content.firstElementChild.cloneNode(true);
    const [sel, date, note] = body.querySelectorAll('select, input');
    sel.value = d.dataset.status; date.value = d.dataset.date; note.value = d.dataset.note;
    if ('locked' in d.dataset) body.querySelector('[data-unlocked]').remove();
    d.append(body);
  }, true);   // toggle doesn't bubble; capture sees it on the way down
  vt.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const d = b.closest('details');
    if (b.dataset.act === 'save') vsave(b);
    else if (b.dataset.act === 'lock') lockPrefill(d.dataset.domain);
    else if (b.dataset.act === 'block') blockAddr(d.dataset.addr, b);
  });
}
async function vsave(b) {
  const box = b.closest('details'); const [sel, date, note] = box.querySelectorAll('.vbody select, .vbody input');
  const d = date.value.trim(), t = new Date(`${d}T00:00:00Z`);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
  if (d && !valid) { await rvAlert('Enter the date as YYYY-MM-DD, for example 2026-11-21. Leave it empty for today.'); date.focus(); return; }
  b.disabled = true; const j = await post('/api/vendor-status', { address: box.dataset.addr, status: sel.value || 'clear', on_date: d, note: note.value });
  if (j.ok) location.reload(); else { rvAlert(j.error); b.disabled = false; }
}
