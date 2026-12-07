// Styled dialogs in place of the browser's alert(), confirm() and prompt(), which are drawn by the
// operating system and can't be styled.
//
//   await rvAlert('Saved.')                                  -> undefined
//   await rvConfirm('Skip 3 drafts?', { ok: 'Skip' })        -> true | false
//   await rvChoose('Send a test with which resume?', [{ value, label }], selected)  -> value | null
//
// Each is a modal <dialog> (focus stays inside, Esc cancels, the page behind is inert). The default
// button is rightmost, as on a classic Mac, and Return activates it.
(() => {
  'use strict';

  // Lucide triangle-alert, drawn like the icons in src/icons.js
  const ICON = '<svg class="i x2" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'
    + '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';

  let seq = 0;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const narrow = matchMedia('(width < 760px)');

  // Every dialog leaves the way it came: alerts, ⌘K and the paste sheet shrink back and fade (they popped in from 96%);
  // on a phone the paste sheet drops back down (it rose in). Shorter than the way in, as on macOS. Then the real close.
  window.rvClose = (dialog, value) => {
    if (!dialog?.open || dialog.dataset.closing) return;
    if (reduce.matches) { dialog.close(value); return; }
    dialog.dataset.closing = '1';
    const out = dialog.classList.contains('sheet') && narrow.matches ? 'translateY(24px)' : 'scale(.96)';
    const timing = { duration: 160, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' };
    const a = dialog.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: out }], timing);
    try { dialog.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, pseudoElement: '::backdrop' }); } catch { /* the backdrop just goes with the close */ }
    const done = () => { delete dialog.dataset.closing; dialog.close(value); a.cancel(); };
    a.finished.then(done, done);
  };
  // Esc on any dialog takes the same way out.
  document.addEventListener('cancel', (e) => {
    if (!(e.target instanceof HTMLDialogElement) || reduce.matches) return;
    e.preventDefault();
    window.rvClose(e.target);
  }, true);
  // A click on the dimmed backdrop (every dialog has zero padding of its own, so a click whose target is the
  // <dialog> itself — not something inside it — can only have landed there) closes it the same way Esc does.
  document.addEventListener('click', (e) => {
    if (e.target instanceof HTMLDialogElement && e.target.open) window.rvClose(e.target);
  });

  function open({ message, ok = 'OK', cancel = null, choices = null, selected = '' }) {
    return new Promise((resolve) => {
      const id = `rv-dlg-${++seq}`;
      const dialog = document.createElement('dialog');
      dialog.className = 'dlg';
      dialog.setAttribute('aria-labelledby', `${id}-msg`);

      const form = document.createElement('form');
      form.method = 'dialog';

      const body = document.createElement('div');
      body.className = 'dlg-body';
      body.innerHTML = `<span class="dlg-icon">${ICON}</span>`;
      const text = document.createElement('div');
      text.className = 'dlg-text';
      const p = document.createElement('p');
      p.id = `${id}-msg`;
      p.textContent = message;   // text, never HTML: messages can contain server errors
      text.append(p);

      let select = null;
      if (choices) {
        const wrap = document.createElement('span');
        wrap.className = 'popup left';
        select = document.createElement('select');
        select.setAttribute('aria-labelledby', `${id}-msg`);
        for (const c of choices) select.add(new Option(c.label, c.value, false, c.value === selected));
        wrap.append(select);
        text.append(wrap);
      }
      body.append(text);

      // The default (OK) button comes first in the DOM so Return submits it; CSS shows it rightmost.
      const buttons = document.createElement('div');
      buttons.className = 'dlg-buttons';
      const okButton = document.createElement('button');
      okButton.type = 'submit';
      okButton.value = 'ok';
      okButton.className = 'primary';
      okButton.textContent = ok;
      buttons.append(okButton);
      if (cancel) {
        const cancelButton = document.createElement('button');
        cancelButton.type = 'submit';
        cancelButton.value = 'cancel';
        cancelButton.textContent = cancel;
        buttons.append(cancelButton);
      }

      form.append(body, buttons);
      dialog.append(form);
      document.body.append(dialog);

      // A button press closes through rvClose too, so it animates out like Esc does.
      form.addEventListener('submit', (e) => { e.preventDefault(); window.rvClose(dialog, e.submitter?.value ?? 'ok'); });
      dialog.addEventListener('close', () => {
        const accepted = dialog.returnValue === 'ok';
        const value = select ? select.value : null;
        dialog.remove();
        if (choices) resolve(accepted ? value : null);
        else if (cancel) resolve(accepted);
        else resolve(undefined);
      }, { once: true });

      dialog.showModal();
      (select || okButton).focus();
    });
  }

  window.rvAlert = (message) => open({ message: String(message ?? '') });
  window.rvConfirm = (message, { ok = 'OK', cancel = 'Cancel' } = {}) =>
    open({ message: String(message ?? ''), ok, cancel });
  window.rvChoose = (message, choices, selected = '', { ok = 'OK', cancel = 'Cancel' } = {}) =>
    open({ message: String(message ?? ''), ok, cancel, choices, selected });
})();
