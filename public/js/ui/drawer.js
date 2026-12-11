// A side drawer hinged to the right edge, over a scrim. It opens and closes from its toggle buttons, Esc or the scrim,
// and can be dragged closed: it follows the pointer from where it was grabbed (after 10 px of mostly horizontal,
// rightward movement, so the list inside still scrolls), and pulling it the other way meets rubber-band resistance.
// On release the pointer's speed is projected forward to decide open or closed, and a spring carries that speed the
// rest of the way, so there is no seam between dragging and animating. Grab it mid-flight and it stops there.
import { reducedMotion } from '../core/dom.js';

const rubberBand = (offset, dimension, c = 0.55) => (offset * dimension * c) / (dimension + c * Math.abs(offset));
const projectDistance = (velocity, deceleration = 0.998) => ((velocity / 1000) * deceleration) / (1 - deceleration);

/**
 * drawer: the panel. scrim: the dimmed layer behind it. toggles: buttons with aria-expanded. onOpen: called after it
 * opens (to move focus in). Returns { isOpen, set(open) }.
 */
export function createDrawer({ drawer, scrim, toggles, onOpen = () => {} }) {
  const isOpen = () => drawer.classList.contains('is-open');

  function set(open) {
    if (open === isOpen()) return;
    drawer.classList.toggle('is-open', open);
    scrim.classList.toggle('is-open', open);
    drawer.inert = !open;
    for (const toggle of toggles) toggle.setAttribute('aria-expanded', String(open));
    if (open) onOpen();
    else toggles[0]?.focus({ preventScroll: true });
  }

  // ── Dragging ──
  const width = () => drawer.getBoundingClientRect().width;
  let start = null;
  let x = 0;
  let samples = [];
  let dragging = false;
  let frame = 0;
  let suppressClick = false;

  const moveTo = (value) => {
    x = value;
    drawer.style.transform = `translateX(${value}px)`;
    scrim.style.opacity = String(Math.max(0, Math.min(1, 1 - value / width())));
  };
  const release = () => {
    drawer.style.transform = '';
    scrim.style.opacity = '';
    requestAnimationFrame(() => drawer.classList.remove('is-springing'));
  };

  // A damped spring (response 0.3 s). Closing may overshoot off-screen; returning open is critically damped, since
  // an overshoot there would pull the drawer away from its edge.
  function spring(target, velocity, done) {
    const response = 0.3;
    const damping = target === 0 ? 1 : 0.8;
    const stiffness = (2 * Math.PI / response) ** 2;
    const friction = (4 * Math.PI * damping) / response;
    let position = x;
    let speed = velocity;
    let last = performance.now();
    drawer.classList.add('is-springing');
    const step = (now) => {
      let dt = Math.min(0.064, (now - last) / 1000);
      last = now;
      while (dt > 0) {
        const h = Math.min(dt, 1 / 240);
        speed += (-stiffness * (position - target) - friction * speed) * h;
        position += speed * h;
        dt -= h;
      }
      if (Math.abs(position - target) < 0.5 && Math.abs(speed) < 8) { moveTo(target); done(); return; }
      moveTo(target === 0 ? Math.max(position, 0) : position);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }

  drawer.addEventListener('pointerdown', (event) => {
    if (!isOpen() || event.button !== 0 || reducedMotion.matches) return;
    if (event.target instanceof Element && event.target.closest('input, textarea, select')) return;
    cancelAnimationFrame(frame);   // interrupt: start from where it is now
    start = { x: event.clientX, y: event.clientY, id: event.pointerId, base: drawer.classList.contains('is-springing') ? x : 0 };
    samples = [{ x: event.clientX, t: event.timeStamp }];
    dragging = false;
  });

  drawer.addEventListener('pointermove', (event) => {
    if (!start || event.pointerId !== start.id) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!dragging) {
      if (Math.hypot(dx, dy) < 10) return;
      if (Math.abs(dy) > Math.abs(dx) || (dx < 0 && start.base === 0)) { start = null; return; }   // a scroll
      dragging = true;
      drawer.setPointerCapture(event.pointerId);
      drawer.classList.add('is-dragging');
      start.x = event.clientX;   // track from here: no jump on grab
    }
    samples.push({ x: event.clientX, t: event.timeStamp });
    if (samples.length > 6) samples.shift();
    const raw = start.base + (event.clientX - start.x);
    moveTo(raw < 0 ? rubberBand(raw, width()) : raw);
  });

  const end = (event) => {
    if (!start || event.pointerId !== start.id) return;
    const wasDragging = dragging;
    start = null;
    dragging = false;
    if (!wasDragging) {
      if (drawer.classList.contains('is-springing')) spring(x < width() / 2 ? 0 : width(), 0, () => {});
      return;
    }
    drawer.classList.remove('is-dragging');
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    const first = samples[0];
    const last = samples.at(-1);
    const velocity = last.t > first.t ? ((last.x - first.x) / (last.t - first.t)) * 1000 : 0;   // px/s at release
    const close = x + projectDistance(velocity) > width() / 2;   // where the throw would land
    spring(close ? width() : 0, velocity, () => { if (close) set(false); release(); });
  };
  drawer.addEventListener('pointerup', end);
  drawer.addEventListener('pointercancel', end);
  drawer.addEventListener('click', (event) => { if (suppressClick) { event.preventDefault(); event.stopPropagation(); } }, true);

  return { isOpen, set };
}
