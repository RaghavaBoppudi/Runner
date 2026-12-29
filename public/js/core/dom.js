// Small DOM helpers shared by every page.

export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** The closest ancestor (or self) of an event target matching selector, or null. */
export const closest = (target, selector) => (target instanceof Element ? target.closest(selector) : null);

/**
 * Buttons whose label changes carry both labels (<span class="swap-label" data-alt="Refreshing…"><span>Refresh</span>
 * </span>, see swapLabel in src/web/html.js), so the button is always as wide as the longer one and never resizes.
 */
export function setLabel(button, text) {
  const label = button.querySelector('.swap-label > span');
  if (label) label.textContent = text;
  else button.textContent = text;
}

/** Marks buttons as working: disabled, and aria-busy, which the stylesheet turns into a moving icon. */
export function setBusy(buttons, busy) {
  for (const button of buttons) {
    button.disabled = busy;
    if (busy) button.setAttribute('aria-busy', 'true'); else button.removeAttribute('aria-busy');
  }
}

/** True while focus is in a place that takes typing, where single-key shortcuts must not fire. */
export const typingIn = (el) => el instanceof Element
  && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
  && !['checkbox', 'radio', 'button', 'submit'].includes(el.type);

/** True when a modal dialog is open: page shortcuts stand down. */
export const dialogOpen = () => document.querySelector('dialog[open]') !== null;

/** A plain click: no modifier keys, primary button. Anything else keeps the browser's own behaviour (new tab…). */
export const plainClick = (event) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/** Build an element: el('button', { type: 'button', className: 'btn' }, 'Label'). */
export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
