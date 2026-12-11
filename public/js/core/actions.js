// Controls name what they do as data instead of inline script (see src/web/html.js):
//   data-action='["approveCard", 12, "@el"]'   runs on click
//   data-change='["flip", "@el", "/api/dry-run", false]'   runs on change
// The first item names a function registered here; the rest are its arguments, with "@el" standing for the control
// and "@event" for the DOM event. Only registered functions can be called, so the Content-Security-Policy can forbid
// inline script entirely. A function that returns false cancels the event's default (a link is not followed).
import { closest } from './dom.js';

const registry = new Map();

/** Make functions callable from markup: register({ approveCard, skip }). */
export function register(functions) {
  for (const [name, fn] of Object.entries(functions)) registry.set(name, fn);
}

function run(element, event, attribute) {
  let call;
  try { call = JSON.parse(element.getAttribute(attribute)); } catch { return; }
  if (!Array.isArray(call)) return;
  const [name, ...args] = call;
  const fn = registry.get(name);
  if (!fn) { console.error(`Runner: no action named "${name}"`); return; }
  const result = fn(...args.map((a) => (a === '@el' ? element : a === '@event' ? event : a)));
  if (result === false) event.preventDefault();
}

document.addEventListener('click', (event) => {
  const element = closest(event.target, '[data-action]');
  if (element && !element.disabled) run(element, event, 'data-action');
});
document.addEventListener('change', (event) => {
  const element = closest(event.target, '[data-change]');
  if (element) run(element, event, 'data-change');
});
