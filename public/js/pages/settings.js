// Settings: the Cc list, Test Login, resume locks and the blocked list. Markup: src/web/pages/settings.js.
import { register } from '../core/actions.js';
import { post } from '../core/api.js';
import { el } from '../core/dom.js';
import { post as postAndReload } from '../ui/common-actions.js';
import { alert, confirm } from '../ui/dialogs.js';

// ── Cc on every email ───────────────────────────────────────────────────────
// Type an address and press Return (or a comma) to add it; each chip's × removes it. Every change saves at once.
const ccField = document.getElementById('cc-field');
if (ccField) {
  const input = document.getElementById('cc-add');
  const message = document.getElementById('cc-message');
  const defaultMessage = message.textContent;
  const closeIcon = ccField.querySelector('.chip__remove svg')?.outerHTML
    ?? '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
  const addresses = () => [...ccField.querySelectorAll('[data-cc]')].map((chip) => chip.dataset.cc);

  const say = (text, bad = false) => {
    message.textContent = text || defaultMessage;
    message.classList.toggle('text-bad', bad);
  };

  function chip(address) {
    const remove = el('button', { type: 'button', className: 'chip__remove' });
    remove.dataset.ccRemove = '';
    remove.setAttribute('aria-label', `Remove ${address}`);
    remove.innerHTML = closeIcon;
    const node = el('span', { className: 'chip' }, address, remove);
    node.dataset.cc = address;
    return node;
  }

  async function save(list) {
    input.disabled = true;
    const reply = await post('/api/cc', { emails: list.join(',') });
    input.disabled = false;
    if (!reply.ok) { say(reply.error || 'Could not save.', true); return false; }
    for (const old of ccField.querySelectorAll('[data-cc]')) old.remove();
    for (const address of reply.emails) ccField.insertBefore(chip(address), input);
    input.placeholder = reply.emails.length ? 'Add another…' : 'name@example.com';
    say('');
    input.focus();
    return true;
  }

  async function add(raw) {
    const address = raw.trim().replace(/,+$/, '');
    if (!address) return;
    if (addresses().some((a) => a.toLowerCase() === address.toLowerCase())) { input.value = ''; return; }
    if (await save([...addresses(), address])) input.value = '';
  }
  const remove = (address) => save(addresses().filter((a) => a !== address));

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ',') { event.preventDefault(); add(input.value); }
    else if (event.key === 'Backspace' && !input.value) { const last = addresses().at(-1); if (last) remove(last); }
  });
  input.addEventListener('blur', () => { if (input.value.trim()) add(input.value); });
  ccField.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-cc-remove]') : null;
    if (button) remove(button.closest('[data-cc]').dataset.cc);
  });
}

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

register({ addBlock, addLock, unblock, verifyLogin });

// A section that is still working (Locations mentioned while Gmail is read) reloads the page after a pause.
for (const marker of document.querySelectorAll('[data-reload-after]')) {
  setTimeout(() => location.reload(), Number(marker.dataset.reloadAfter) || 4000);
}
