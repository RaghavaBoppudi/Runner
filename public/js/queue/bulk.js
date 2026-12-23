// Selecting several drafts at once, and skipping or re-matching them together.
import { post } from '../core/api.js';
import { setLabel } from '../core/dom.js';
import { alert, confirm } from '../ui/dialogs.js';
import { list, visibleRows } from './list.js';

const bulkBar = document.getElementById('bulk-bar');
const selectedIds = () => [...list.querySelectorAll('.draft-item:not(.is-done) input:checked')].map((box) => Number(box.closest('.draft-item').dataset.id));

export function updateBulk() {
  const selecting = list.classList.contains('is-selecting');
  list.setAttribute('aria-multiselectable', String(selecting));
  for (const row of list.querySelectorAll('.draft-item')) {
    const box = row.querySelector('input');
    if (selecting && box) row.setAttribute('aria-checked', String(box.checked)); else row.removeAttribute('aria-checked');
  }
  const n = selectedIds().length;
  bulkBar.hidden = n === 0;
  document.getElementById('bulk-count').textContent = String(n);
}

export async function bulk(action, button) {
  const ids = selectedIds();
  if (!ids.length) return;
  if (action === 'skip' && !(await confirm(`Skip ${ids.length} email${ids.length === 1 ? '' : 's'}?`, { ok: 'Skip' }))) return;
  button.disabled = true;
  setLabel(button, action === 'rematch' ? 'Re-matching…' : 'Skipping…');
  const reply = await post('/api/bulk', { action, ids });
  if (!reply.ok) await alert(reply.error);
  else if (reply.errors?.length) await alert(`${reply.done} of ${ids.length} done. Not changed:\n${reply.errors.join('\n')}`);
  location.reload();
}

export function selectAllShown(on) {
  for (const row of visibleRows()) { const box = row.querySelector('input'); if (box) box.checked = on; }
  list.classList.toggle('is-selecting', on);
  updateBulk();
}

export function toggleSelect(button) {
  const on = list.classList.toggle('is-selecting');
  if (on) updateBulk(); else selectAllShown(false);
  setLabel(button, on ? 'Cancel' : 'Select');
}
