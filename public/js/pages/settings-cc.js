// Settings → Sending → Cc on every email.
// Type an address and press Return (or a comma) to add it; each chip's × removes it.
import { closest, el } from '../core/dom.js';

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

export const cc = {
  name: 'cc', field: ccInput, note: ccMessage, usual: ccMessage.textContent, row: ccField,
  saved: addresses().join(','),
  value: () => addresses().join(','),
  reset() {
    ccInput.value = '';
    for (const chip of ccField.querySelectorAll('[data-cc]')) chip.remove();
    for (const chip of savedChips) ccField.insertBefore(chip, ccInput);
  },
};

/** What the page does when the list changes, and with what is wrong with an address: set by wireCc. */
let changed;
let warn;

/** Turns what is typed in the Cc box into a chip. False when it isn't an address. */
export function addTypedCc() {
  const address = ccInput.value.trim().replace(/,+$/, '');
  if (!address) return true;
  if (!/^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/.test(address)) { warn('That doesn’t look like an email address.'); return false; }
  if (!addresses().some((a) => a.toLowerCase() === address.toLowerCase())) addChip(address);
  ccInput.value = '';
  changed();
  return true;
}

export function wireCc({ onChange, onProblem }) {
  changed = onChange;
  warn = onProblem;
  ccInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ',') { event.preventDefault(); addTypedCc(); }
    else if (event.key === 'Backspace' && !ccInput.value) { [...ccField.querySelectorAll('[data-cc]')].at(-1)?.remove(); changed(); }
  });
  ccInput.addEventListener('blur', addTypedCc);
  ccField.addEventListener('click', (event) => {
    const button = closest(event.target, '[data-cc-remove]');
    if (button) { button.closest('[data-cc]').remove(); changed(); ccInput.focus(); }
  });
}
