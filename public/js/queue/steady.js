// Rows never move under the pointer: new drafts and demotions wait until it rests (1.5 s still) or leaves the list.
import { list } from './list.js';

let hovering = false;
let pressing = false;
let lastPointerMove = 0;
let steadyTimer = 0;
const waiting = new Set();
list.addEventListener('pointerenter', () => { hovering = true; });
list.addEventListener('pointerleave', () => { hovering = false; flushWhenSteady(); });
list.addEventListener('pointermove', () => { lastPointerMove = performance.now(); }, { passive: true });
list.addEventListener('pointerdown', () => { pressing = true; }, { passive: true });
addEventListener('pointerup', () => { if (pressing) { pressing = false; flushWhenSteady(); } }, { passive: true });
addEventListener('pointercancel', () => { pressing = false; }, { passive: true });
const aiming = () => pressing || (hovering && performance.now() - lastPointerMove < 1500);

export function whenSteady(fn) { waiting.add(fn); flushWhenSteady(); }
function flushWhenSteady() {
  clearTimeout(steadyTimer);
  if (!waiting.size) return;
  if (aiming()) { steadyTimer = setTimeout(flushWhenSteady, 500); return; }
  const fns = [...waiting];
  waiting.clear();
  for (const fn of fns) fn();
}
