// A message pinned to the bottom of the screen with one or two buttons: "Skipped “ML Engineer” · Undo", or a warning
// that an approved email was held. One toast at a time; a new one replaces the old.
import { el, reducedMotion } from '../core/dom.js';

let toast = null;
let hideTimer = 0;

export function hideToast() {
  clearTimeout(hideTimer);
  if (!toast || toast.hidden) return;
  const node = toast;
  if (reducedMotion.matches) { node.hidden = true; return; }
  const out = node.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(6px)' }],
    { duration: 150, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' });
  const done = () => { node.hidden = true; out.cancel(); };
  out.finished.then(done, done);
}

/**
 * text: what happened. actions: [{ label, primary, run }]; running one hides the toast first.
 * timeout: ms until it hides itself (0: stays). alert: announce it assertively (a problem), else politely.
 */
export function showToast({ text, actions = [], timeout = 0, alert = false }) {
  if (!toast) {
    toast = el('div', { className: 'toast', hidden: true });
    document.body.append(toast);
  }
  clearTimeout(hideTimer);
  toast.getAnimations().forEach((a) => a.cancel());
  toast.setAttribute('role', alert ? 'alert' : 'status');
  const buttons = actions.map(({ label, primary, run }) => {
    const button = el('button', { type: 'button', className: `btn btn--small${primary ? ' btn--primary' : ''}` }, label);
    button.addEventListener('click', () => { hideToast(); run(); });
    return button;
  });
  toast.replaceChildren(el('span', { className: 'toast__text' }, text), ...buttons);
  toast.hidden = false;
  if (!reducedMotion.matches) toast.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: 'ease-out' });
  if (timeout) hideTimer = setTimeout(hideToast, timeout);
  return toast;
}

/** The first button of the visible toast, for ⌘Z. */
export const toastAction = () => (toast && !toast.hidden ? toast.querySelector('button') : null);
