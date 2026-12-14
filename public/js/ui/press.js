// What a press on a filled control looks like, beyond the stylesheet's dip in scale (buttons.css, ripple.css):
// · the glow on filled controls (primary buttons, the floating button) sits under the pointer: each move or press
//   sets where it is centred;
// · on those same controls only, a ripple spreads from where it was pressed, to its farthest corner, and fades once it
//   is let go and has finished spreading. Reduce Motion: no ripple.
import { reducedMotion } from '../core/dom.js';

const FILLED = '.btn--primary, .fab';
const SPREAD = { duration: 450, easing: 'cubic-bezier(0.2, 0, 0, 1)' };
const FADE = { duration: 300, easing: 'ease-out' };

// Pointer moves arrive faster than frames (120+ a second on some mice and trackpads). Measuring a control forces
// layout, so the glow is aimed at most once per frame, from the latest position.
let aimed = null;   // { control, x, y } waiting for the next frame
let aimFrame = 0;
function place({ control, x, y }) {
  const box = control.getBoundingClientRect();
  control.style.setProperty('--pointer-x', `${x - box.left}px`);
  control.style.setProperty('--pointer-y', `${y - box.top}px`);
}
function aim(event, now = false) {
  const control = event.target instanceof Element && event.target.closest(FILLED);
  if (!control) return;
  aimed = { control, x: event.clientX, y: event.clientY };
  if (now) { cancelAnimationFrame(aimFrame); aimFrame = 0; place(aimed); aimed = null; return; }
  aimFrame ||= requestAnimationFrame(() => { aimFrame = 0; if (aimed) place(aimed); aimed = null; });
}

function ripple(event) {
  if (reducedMotion.matches || event.button !== 0) return;
  const control = event.target instanceof Element && event.target.closest(FILLED);
  if (!control || control.matches(':disabled, [aria-disabled="true"]')) return;
  const box = control.getBoundingClientRect();
  const x = event.clientX - box.left;
  const y = event.clientY - box.top;
  const radius = Math.hypot(Math.max(x, box.width - x), Math.max(y, box.height - y));
  const wave = document.createElement('span');
  wave.className = 'ripple';
  wave.setAttribute('aria-hidden', 'true');
  Object.assign(wave.style, { width: `${radius * 2}px`, height: `${radius * 2}px`, left: `${x - radius}px`, top: `${y - radius}px` });
  control.append(wave);
  const spread = wave.animate({ transform: ['scale(0)', 'scale(1)'] }, { ...SPREAD, fill: 'forwards' });
  const release = () => {
    removeEventListener('pointerup', release);
    removeEventListener('pointercancel', release);
    spread.finished.catch(() => {}).then(() => { wave.animate({ opacity: [getComputedStyle(wave).opacity, 0] }, FADE).onfinish = () => wave.remove(); });
  };
  addEventListener('pointerup', release);
  addEventListener('pointercancel', release);
}

document.addEventListener('pointermove', aim, { passive: true });
document.addEventListener('pointerdown', (event) => { aim(event, true); ripple(event); }, { passive: true });
