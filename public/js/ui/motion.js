// Motion for content that changes size: a folding card, an email opening in a list, the next draft arriving. All of it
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

export function fit(textarea) {
  if (nativeSizing || !(textarea instanceof HTMLTextAreaElement) || !textarea.isConnected || !textarea.offsetParent) return;
  if (textarea.closest('[data-fixed-height]')) return;
  const page = document.scrollingElement;
  const y = page.scrollTop;
  textarea.style.height = 'auto';
  textarea.style.height = `${textarea.scrollHeight + textarea.offsetHeight - textarea.clientHeight}px`;
  page.scrollTop = y;   // shrinking to auto for a moment must not move the page
}

export function fitWithin(root) {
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

// ── Size changes ────────────────────────────────────────────────────────────

/** Animate an element from the height it had (fromHeight) to the height it has now. */
export function grow(element, fromHeight) {
  fitWithin(element);
  const toHeight = element.getBoundingClientRect().height;
  if (reducedMotion.matches || Math.abs(toHeight - fromHeight) < 1) return;
  element.style.overflow = 'hidden';
  const animation = element.animate({ height: [`${fromHeight}px`, `${toHeight}px`] }, timing());
  animation.onfinish = animation.oncancel = () => { element.style.overflow = ''; };
}

/** Fold an element away to nothing, then call done (usually: remove it). */
export function collapse(element, done) {
  if (reducedMotion.matches) { done(); return; }
  const style = getComputedStyle(element);
  element.style.overflow = 'hidden';
  element.style.pointerEvents = 'none';
  element.animate({
    height: [`${element.getBoundingClientRect().height}px`, '0px'],
    marginBlock: [`${style.marginTop} ${style.marginBottom}`, '0px 0px'],
    opacity: [1, 0],
  }, { ...timing(), fill: 'forwards' }).onfinish = done;
}

/** New content in place of old: it settles in from just below. */
export function enter(element) {
  if (reducedMotion.matches) return;
  element.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], timing());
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
  if (open) { details.open = true; fitWithin(details); }
  const toHeight = open ? details.getBoundingClientRect().height : summary.getBoundingClientRect().height;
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
