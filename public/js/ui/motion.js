// Motion for content that changes size: a folding card, the next draft or email arriving. All of it
// uses the Web Animations API with the easing and duration tokens from the stylesheet (--ease-emphasized,
// --duration-slow), so script and CSS motion match. With Reduce Motion on, changes happen without animating.
import { closest, reducedMotion } from '../core/dom.js';

function timing() {
  const css = getComputedStyle(document.documentElement);
  return {
    easing: css.getPropertyValue('--ease-emphasized').trim() || 'ease-out',
    duration: parseFloat(css.getPropertyValue('--duration-slow')) || 350,
  };
}

// ── Text boxes that grow with their text ────────────────────────────────────
// CSS field-sizing does this where the browser supports it; elsewhere this script sizes them.
const nativeSizing = CSS.supports('field-sizing', 'content');

function fit(textarea) {
  if (nativeSizing || !(textarea instanceof HTMLTextAreaElement) || !textarea.isConnected || !textarea.offsetParent) return;
  const page = document.scrollingElement;
  const y = page.scrollTop;
  textarea.style.height = 'auto';
  textarea.style.height = `${textarea.scrollHeight + textarea.offsetHeight - textarea.clientHeight}px`;
  page.scrollTop = y;   // shrinking to auto for a moment must not move the page
}

function fitWithin(root) {
  if (nativeSizing || !(root instanceof Element)) return;
  if (root instanceof HTMLTextAreaElement) fit(root);
  else root.querySelectorAll('textarea').forEach(fit);
}

if (!nativeSizing) {
  document.addEventListener('input', (event) => fit(event.target));
  document.addEventListener('toggle', (event) => fitWithin(event.target), true);   // toggle doesn't bubble
  new MutationObserver((records) => { for (const r of records) r.addedNodes.forEach(fitWithin); })
    .observe(document.body, { childList: true, subtree: true });
  let frame = 0;
  addEventListener('resize', () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => fitWithin(document.body)); });
  fitWithin(document.body);
}

/** New content in place of old: a quick fade, so you notice it changed. */
export function enter(element) {
  if (reducedMotion.matches) return;
  element.animate({ opacity: [0, 1] }, { duration: 150, easing: 'ease-out' });
}

// ── Folding cards (details.fold) ────────────────────────────────────────────
// Open and close animate their height. A click mid-way reverses from where it is.
const running = new WeakMap();

function fold(details, open) {
  const summary = details.querySelector(':scope > summary');
  const fromHeight = details.getBoundingClientRect().height;   // read before cancelling, so a reversal starts here
  running.get(details)?.cancel();
  running.delete(details);
  if (reducedMotion.matches || !summary) { details.classList.remove('is-closing'); details.open = open; return; }

  details.classList.toggle('is-closing', !open);
  if (open) { details.open = true; fitWithin(details); details.dispatchEvent(new Event('fitrows', { bubbles: true })); }
  const toHeight = open ? details.getBoundingClientRect().height : summary.getBoundingClientRect().height + details.offsetHeight - details.clientHeight;   // and the line under it
  details.style.overflow = 'hidden';
  const animation = details.animate({ height: [`${fromHeight}px`, `${toHeight}px`] }, { ...timing(), fill: 'forwards' });
  running.set(details, animation);
  animation.onfinish = () => {
    if (!open) details.open = false;
    details.classList.remove('is-closing');
    details.style.overflow = '';
    running.delete(details);
    animation.cancel();   // same task as open = false, so no frame shows the full height again
  };
}

document.addEventListener('click', (event) => {
  const summary = closest(event.target, 'details.fold > summary');
  if (!summary || event.defaultPrevented || closest(event.target, 'a, button')) return;
  event.preventDefault();
  const details = summary.parentElement;
  fold(details, details.classList.contains('is-closing') || !details.open);
});
