// The press ripple on the filled controls (primary buttons, the floating button): a wave spreads from where the control
// was pressed to its farthest corner, and fades once it is let go and has finished spreading. Its look is in ripple.css;
// hover and the pressed colour are in the stylesheet alone. Reduce Motion: no ripple.
import { reducedMotion } from '../core/dom.js';

const FILLED = '.btn--primary, .fab';
const SPREAD = { duration: 450, easing: 'cubic-bezier(0.2, 0, 0, 1)' };
const FADE = { duration: 300, easing: 'ease-out' };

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

document.addEventListener('pointerdown', ripple, { passive: true });
