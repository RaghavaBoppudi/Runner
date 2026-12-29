// Settings. Fields, switches and the Cc list only change the page until you press Save, which sends everything you
// changed at once; Discard puts back what is saved. Buttons (Test Login, a resume lock, the blocked list…) act right
// away. Markup: src/web/pages/settings.js; the server's side of Save: src/web/settings-form.js.
import { register } from '../core/actions.js';
import { post } from '../core/api.js';
import { post as postAndReload } from '../ui/common-actions.js';
import { alert, confirm } from '../ui/dialogs.js';
import { openPaneOf, paneName } from '../ui/panes.js';
import { showToast } from '../ui/toast.js';
import { addTypedCc, cc, wireCc } from './settings-cc.js';

// Each setting: { name, value(), saved, reset(), row, note, usual }. saved comes from the page as the server drew it,
// not from what a browser may have filled back in after a reload.
const settings = [...document.querySelectorAll('[data-setting]')].map((field) => {
  const isSwitch = field.type === 'checkbox';
  // A menu has no default value of its own: it is the option the server marked.
  const chosen = field.tagName === 'SELECT' ? [...field.options].find((o) => o.defaultSelected).value : field.defaultValue;
  const note = document.getElementById(field.getAttribute('aria-describedby'));
  return {
    name: field.dataset.setting, field, note, usual: note?.textContent, row: field.closest('.setting'),
    saved: isSwitch ? field.defaultChecked : chosen,
    value: () => (isSwitch ? field.checked : field.value),
    reset() { if (isSwitch) field.checked = field.defaultChecked; else field.value = chosen; },
  };
});

settings.push(cc);
wireCc({ onChange: () => update(cc), onProblem: (problem) => say(cc, problem) });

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
  // The panes are named, because a change can be in one you have since left.
  const where = [...new Set(list.map((s) => paneName(s.field)))].join(', ');
  barText.textContent = list.length ? `${list.length} unsaved change${list.length === 1 ? '' : 's'} in ${where}` : '';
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
  if (wrong[0]) { openPaneOf(wrong[0].field); wrong[0].field.focus(); }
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
