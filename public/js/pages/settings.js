// Settings. Fields, switches and the Cc list only change the page until you press Save, which sends everything you
// changed at once; Discard puts back what is saved. Buttons (Test Login, a resume lock, the blocked list…) act right
// away. Markup: src/web/pages/settings.js; the server's side of Save: src/web/settings-form.js.
import { register } from '../core/actions.js';
import { post } from '../core/api.js';
import { el } from '../core/dom.js';
import { post as postAndReload } from '../ui/common-actions.js';
import { alert, confirm } from '../ui/dialogs.js';
import { showToast } from '../ui/toast.js';

// Each setting: { name, value(), saved, reset(), row, note, usual }. saved comes from the page as the server drew it,
// not from what a browser may have filled back in after a reload.
const settings = [...document.querySelectorAll('[data-setting]')].map((field) => {
  const isSwitch = field.type === 'checkbox';
  const note = document.getElementById(field.getAttribute('aria-describedby'));
  return {
    name: field.dataset.setting, field, note, usual: note?.textContent, row: field.closest('.setting'),
    saved: isSwitch ? field.defaultChecked : field.defaultValue,
    value: () => (isSwitch ? field.checked : field.value),
    reset() { if (isSwitch) field.checked = field.defaultChecked; else field.value = field.defaultValue; },
  };
});

// ── Cc on every email ───────────────────────────────────────────────────────
// Type an address and press Return (or a comma) to add it; each chip's × removes it.
const ccField = document.getElementById('cc-field');
const ccInput = document.getElementById('cc-add');
const ccMessage = document.getElementById('cc-message');
const savedChips = [...ccField.querySelectorAll('[data-cc]')];
const addresses = () => [...ccField.querySelectorAll('[data-cc]')].map((chip) => chip.dataset.cc);

function addChip(address) {
  const remove = el('button', { type: 'button', className: 'chip__remove' });
  remove.dataset.ccRemove = '';
  remove.setAttribute('aria-label', `Remove ${address}`);
  remove.innerHTML = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
  const chip = el('span', { className: 'chip' }, address, remove);
  chip.dataset.cc = address;
  ccField.insertBefore(chip, ccInput);
}

const cc = {
  name: 'cc', field: ccInput, note: ccMessage, usual: ccMessage.textContent, row: ccField,
  saved: addresses().join(','),
  value: () => addresses().join(','),
  reset() {
    ccInput.value = '';
    for (const chip of ccField.querySelectorAll('[data-cc]')) chip.remove();
    for (const chip of savedChips) ccField.insertBefore(chip, ccInput);
  },
};
settings.push(cc);

/** Turns what is typed in the Cc box into a chip. False when it isn't an address. */
function addTypedCc() {
  const address = ccInput.value.trim().replace(/,+$/, '');
  if (!address) return true;
  if (!/^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/.test(address)) { say(cc, 'That doesn’t look like an email address.'); return false; }
  if (!addresses().some((a) => a.toLowerCase() === address.toLowerCase())) addChip(address);
  ccInput.value = '';
  update(cc);
  return true;
}

ccInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ',') { event.preventDefault(); addTypedCc(); }
  else if (event.key === 'Backspace' && !ccInput.value) { [...ccField.querySelectorAll('[data-cc]')].at(-1)?.remove(); update(cc); }
});
ccInput.addEventListener('blur', addTypedCc);
ccField.addEventListener('click', (event) => {
  const button = event.target instanceof Element ? event.target.closest('[data-cc-remove]') : null;
  if (button) { button.closest('[data-cc]').remove(); update(cc); ccInput.focus(); }
});

// ── Save and Discard ────────────────────────────────────────────────────────
const bar = document.getElementById('save-bar');
const barText = document.getElementById('save-message');
const saveButton = document.getElementById('save-settings');
const changed = () => settings.filter((s) => s.value() !== s.saved);
let saving = false;

/** What is wrong with a setting, under its label; '' puts the usual text back. */
function say(setting, problem = '') {
  setting.field.toggleAttribute('aria-invalid', Boolean(problem));
  if (!setting.note) return;
  setting.note.textContent = problem || setting.usual;
  setting.note.classList.toggle('text-bad', Boolean(problem));
}

function update(setting) {
  if (setting) say(setting);
  const list = changed();
  for (const s of settings) s.row.classList.toggle('is-unsaved', list.includes(s));
  barText.textContent = list.length ? `${list.length} unsaved change${list.length === 1 ? '' : 's'}` : '';
  bar.hidden = !list.length;
}

function discardSettings() {
  for (const s of settings) { s.reset(); say(s); }
  update();
}

async function saveSettings() {
  if (saving || !addTypedCc()) return;
  const list = changed();
  if (!list.length) return;
  saving = true;
  saveButton.disabled = true;
  const reply = await post('/api/settings', { changes: Object.fromEntries(list.map((s) => [s.name, s.value()])) });
  if (reply.ok && !reply.errors) {
    try { sessionStorage.setItem(SAVED_NOTE, reply.note); } catch { /* storage blocked: saved all the same */ }
    location.reload();   // the text around each setting follows its new value
    return;
  }
  saving = false;
  saveButton.disabled = false;
  if (!reply.ok) { alert(reply.error || 'Could not save.'); return; }
  const wrong = list.filter((s) => reply.errors[s.name]);
  for (const s of wrong) say(s, reply.errors[s.name]);
  barText.textContent = 'Nothing saved yet: fix what’s in red';
  wrong[0]?.field.focus();
}

for (const s of settings) {
  if (s === cc) continue;
  s.field.addEventListener('input', () => update(s));
  s.field.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { s.reset(); update(s); }
    else if (event.key === 'Enter' && s.field.type !== 'checkbox' && s.field.tagName !== 'TEXTAREA') { event.preventDefault(); saveSettings(); }
  });
}
addEventListener('beforeunload', (event) => { if (!saving && changed().length) event.preventDefault(); });

const SAVED_NOTE = 'runnerSettingsSaved';
try {
  const note = sessionStorage.getItem(SAVED_NOTE);
  if (note) { sessionStorage.removeItem(SAVED_NOTE); showToast({ text: note, timeout: 5000 }); }
} catch { /* storage blocked */ }
update();

// ── Actions named in the markup ─────────────────────────────────────────────

async function verifyLogin(button) {
  button.disabled = true;
  const reply = await post('/api/verify-email');
  button.disabled = false;
  const message = document.getElementById('verify-message');
  message.textContent = reply.ok ? 'Login OK' : reply.error;
  message.className = reply.ok ? 'text-ok' : 'text-bad';
}

async function addBlock(button) {
  const term = document.getElementById('block-term').value;
  if (!term.trim()) return;
  button.disabled = true;
  const reply = await post('/api/blacklist', { term });
  if (!reply.ok) { alert(reply.error); button.disabled = false; return; }
  if (reply.skipped) await alert(`${reply.skipped} email${reply.skipped === 1 ? '' : 's'} to them in your Drafts ${reply.skipped === 1 ? 'was' : 'were'} skipped.`);
  location.reload();
}

async function unblock(id) {
  if (!(await confirm('Unblock this recruiter?', { ok: 'Unblock' }))) return;
  const reply = await post(`/api/blacklist/${id}/delete`);
  if (reply.ok) location.reload(); else alert(reply.error);
}

function addLock(button) {
  const fields = {};
  for (const field of document.querySelectorAll('#lock-form [name]')) fields[field.name] = field.value;
  postAndReload('/api/locks', fields, button);
}

register({ addBlock, addLock, discardSettings, saveSettings, unblock, verifyLogin });

// A section that is still working (Locations mentioned while Gmail is read) reloads the page after a pause, but never
// over changes you haven't saved.
for (const marker of document.querySelectorAll('[data-reload-after]')) {
  setInterval(() => { if (!changed().length) location.reload(); }, Number(marker.dataset.reloadAfter));
}
