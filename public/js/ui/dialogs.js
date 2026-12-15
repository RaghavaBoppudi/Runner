// Styled replacements for alert(), confirm() and a one-question picker, drawn as modal <dialog>s: focus stays inside,
// Esc cancels, the page behind is inert. The default button is rightmost and Return activates it.
//
//   await alert('Saved.')                                            → undefined
//   await confirm('Skip 3 drafts?', { ok: 'Skip' })                  → true | false
//   await choose('Which resume?', [{ value, label }], selected)      → value | null
//   await pickRecipients({ recruiters, cc })                         → { to, cc } | null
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

function ask({ message, ok = 'OK', cancel = null, choices = null, selected = '' }) {
  return new Promise((resolve) => {
    const id = `dialog-${++sequence}`;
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

    // Return with nothing picked does nothing (it would otherwise press Cancel, the only enabled button).
    form.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !picked() && event.target.tagName !== 'BUTTON') event.preventDefault();
    });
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

const EMAIL = /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']+$/;

/**
 * Approve's second screen (after Next): who the email goes to and who is Cc'd. Each recruiter shows the company first,
 * then the address, then the name, where Runner found it and how often you've emailed it, so the wrong one stands out.
 * Nothing is picked when it opens, in either group: Approve stays disabled until a recruiter (or a valid address typed
 * under Another address) and a Cc (or No Cc) are both chosen. A Cc that is the picked recruiter can't be chosen.
 * Resolves to { to, cc } (cc is '' for No Cc), or null for Back / Esc.
 */
export function pickRecipients({ recruiters = [], cc = [] }, { title = '' } = {}) {
  return new Promise((resolve) => {
    const id = `dialog-${++sequence}`;
    const heading = el('h2', { id: `${id}-title`, className: 'pick__title' }, 'Who gets this email?');
    const hint = el('p', { className: 'pick__hint' }, `${title ? `${title}. ` : ''}Nothing is picked for you.`);

    const group = (label, name) => {
      const legend = el('h3', { id: `${id}-${name}`, className: 'pick__legend' }, label);
      const list = el('div', { className: 'pick__list' });
      list.setAttribute('role', 'radiogroup');
      list.setAttribute('aria-labelledby', legend.id);
      return { legend, list, radio: (value) => el('input', { type: 'radio', name: `${id}-${name}`, value, className: 'pick__radio' }) };
    };
    const option = (radio, ...lines) => el('label', { className: 'pick__option' }, radio, el('span', { className: 'pick__who' }, ...lines));

    // Recruiter
    const to = group('Recruiter', 'to');
    to.list.classList.add('pick__list--scroll');
    for (const c of recruiters) {
      const meta = [c.name, c.where, c.sent ? `emailed ${c.sent} time${c.sent === 1 ? '' : 's'} before` : 'never emailed'].filter(Boolean).join(' · ');
      // A personal address (gmail.com…) has no company: the address itself is the heading, shown once.
      to.list.append(option(to.radio(c.address),
        ...(c.company ? [el('span', { className: 'pick__company' }, c.company), el('span', { className: 'pick__address' }, c.address)]
          : [el('span', { className: 'pick__company' }, c.address)]),
        el('span', { className: 'pick__meta' }, meta)));
    }
    const otherRadio = to.radio('');
    const other = el('input', { type: 'email', className: 'pick__other-input', placeholder: 'name@company.com', autocomplete: 'off', spellcheck: false });
    other.setAttribute('aria-label', 'Another address');
    to.list.append(option(otherRadio, el('span', { className: 'pick__company' }, 'Another address'), other));

    // Cc
    const ccGroup = group('Cc', 'cc');
    const ccRadios = cc.map((address) => {
      const r = ccGroup.radio(address);
      ccGroup.list.append(option(r, el('span', { className: 'pick__address' }, address)));
      return r;
    });
    const noCc = ccGroup.radio('');
    ccGroup.list.append(option(noCc, el('span', { className: 'pick__address' }, 'No Cc')));

    const summary = el('p', { className: 'pick__summary', role: 'status' });
    const okButton = el('button', { type: 'submit', value: 'ok', className: 'btn btn--primary', disabled: true }, 'Approve');

    const pickedTo = () => {
      const r = to.list.querySelector('.pick__radio:checked');
      if (!r) return '';
      if (r === otherRadio) return EMAIL.test(other.value.trim()) ? other.value.trim().toLowerCase() : '';
      return r.value;
    };
    const pickedCc = () => ccGroup.list.querySelector('.pick__radio:checked')?.value ?? null;   // '' = No Cc
    const refresh = () => {
      const address = pickedTo();
      // The recruiter can't also be the Cc: that option is disabled (and unpicked if it was picked).
      for (const r of ccRadios) {
        const same = Boolean(address) && r.value.toLowerCase() === address;
        r.disabled = same;
        r.closest('.pick__option').classList.toggle('is-disabled', same);
        if (same) r.checked = false;
      }
      const ccValue = pickedCc();
      okButton.disabled = !address || ccValue === null;
      summary.textContent = !address ? 'Pick the recruiter.' : ccValue === null ? `To ${address}. Now pick a Cc, or No Cc.` : `To ${address}${ccValue ? `, Cc ${ccValue}` : ', no Cc'}.`;
    };
    to.list.addEventListener('change', () => { if (otherRadio.checked) other.focus(); refresh(); });
    ccGroup.list.addEventListener('change', refresh);
    other.addEventListener('input', () => { otherRadio.checked = true; refresh(); });
    other.addEventListener('focus', () => { otherRadio.checked = true; refresh(); });
    refresh();

    const buttons = el('div', { className: 'dialog__buttons' }, okButton, el('button', { type: 'submit', value: 'cancel', className: 'btn' }, 'Back'));
    const form = el('form', { method: 'dialog' },
      el('div', { className: 'pick' }, heading, hint, to.legend, to.list, ccGroup.legend, ccGroup.list, summary), buttons);
    const dialog = el('dialog', { className: 'dialog dialog--pick' }, form);
    dialog.setAttribute('aria-labelledby', heading.id);
    document.body.append(dialog);

    const ready = () => Boolean(pickedTo()) && pickedCc() !== null;
    // Return before both are picked does nothing (it would otherwise press Back, the only enabled button).
    form.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !ready() && event.target.tagName !== 'BUTTON') event.preventDefault();
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const value = event.submitter?.value ?? 'ok';
      if (value === 'ok' && !ready()) return;
      closeDialog(dialog, value);
    });
    dialog.addEventListener('close', () => {
      const result = dialog.returnValue === 'ok' && ready() ? { to: pickedTo(), cc: pickedCc() } : null;
      dialog.remove();
      resolve(result);
    }, { once: true });

    dialog.showModal();
    (to.list.querySelector('.pick__radio') ?? other).focus();
  });
}
