// Styled replacements for alert(), confirm() and a one-question picker, drawn as modal <dialog>s: focus stays inside,
// Esc cancels, the page behind is inert. (Approve's second screen is recipient-picker.js.) The default button is rightmost and Return activates it.
//
//   await alert('Saved.')                                            → undefined
//   await confirm('Skip 3 drafts?', { ok: 'Skip' })                  → true | false
//   await choose('Which resume?', [{ value, label }], selected)      → value | null
import { el, reducedMotion } from '../core/dom.js';

const WARNING_ICON = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'
  + '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';

/** Close a dialog the way it came in (a short fade and shrink), then really close it with this return value. */
export function closeDialog(dialog, value) {
  if (!dialog?.open || dialog.dataset.closing) return;
  if (reducedMotion.matches) { dialog.close(value); return; }
  dialog.dataset.closing = '';
  const timing = { duration: 150, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' };
  const out = dialog.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.97)' }], timing);
  try { dialog.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, pseudoElement: '::backdrop' }); } catch { /* the backdrop just goes */ }
  const done = () => { delete dialog.dataset.closing; dialog.close(value); out.cancel(); };
  out.finished.then(done, done);
}

// Esc takes the same animated way out.
document.addEventListener('cancel', (event) => {
  if (!(event.target instanceof HTMLDialogElement) || reducedMotion.matches) return;
  event.preventDefault();
  closeDialog(event.target);
}, true);

// Dialogs have no padding of their own, so a click whose target is the <dialog> itself landed on the backdrop.
document.addEventListener('click', (event) => {
  if (event.target instanceof HTMLDialogElement && event.target.open) closeDialog(event.target);
});

let sequence = 0;
/** An id no other dialog has, for its labels. */
export const dialogId = () => `dialog-${++sequence}`;

function ask({ message, ok = 'OK', cancel = null, choices = null, selected = '' }) {
  return new Promise((resolve) => {
    const id = dialogId();
    const text = el('p', { id: `${id}-message`, className: 'dialog__message' }, String(message ?? ''));   // text, never HTML
    const content = el('div', { className: 'dialog__text' }, text);

    let select = null;
    if (choices) {
      select = el('select');
      select.setAttribute('aria-labelledby', text.id);
      for (const c of choices) select.add(new Option(c.label, c.value, false, c.value === selected));
      content.append(el('span', { className: 'select' }, select));
    }

    const icon = el('span', { className: 'dialog__icon' });
    icon.innerHTML = WARNING_ICON;

    // The default button comes first in the DOM, so Return submits it; CSS places it rightmost.
    const okButton = el('button', { type: 'submit', value: 'ok', className: 'btn btn--primary' }, ok);
    const buttons = el('div', { className: 'dialog__buttons' }, okButton);
    if (cancel) buttons.append(el('button', { type: 'submit', value: 'cancel', className: 'btn' }, cancel));

    const form = el('form', { method: 'dialog' }, el('div', { className: 'dialog__body' }, icon, content), buttons);
    const dialog = el('dialog', { className: 'dialog' }, form);
    dialog.setAttribute('aria-labelledby', text.id);
    document.body.append(dialog);

    form.addEventListener('submit', (event) => { event.preventDefault(); closeDialog(dialog, event.submitter?.value ?? 'ok'); });
    dialog.addEventListener('close', () => {
      const accepted = dialog.returnValue === 'ok';
      const value = select?.value ?? null;
      dialog.remove();
      if (choices) resolve(accepted ? value : null);
      else if (cancel) resolve(accepted);
      else resolve(undefined);
    }, { once: true });

    dialog.showModal();
    (select ?? okButton).focus();
  });
}

export const alert = (message) => ask({ message });
export const confirm = (message, { ok = 'OK', cancel = 'Cancel' } = {}) => ask({ message, ok, cancel });
export const choose = (message, choices, selected = '', { ok = 'OK', cancel = 'Cancel' } = {}) => ask({ message, ok, cancel, choices, selected });
