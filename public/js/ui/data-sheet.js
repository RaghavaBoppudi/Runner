// Data sheets (.data-sheet, css/components/data-sheet.css): two scrollbars that move the table sideways, one above it
// and one pinned to the bottom of the window. They're drawn by the page, not the system, so they show even where the
// system hides scrollbars until you scroll (macOS). Drag the thumb, or click the track to move a screen's width.
// Hidden when the table fits. Markup: src/web/components/data-sheet.js.
// A row with data-href is one big link: a click anywhere on it that isn't on a control of its own opens that page.
import { closest } from '../core/dom.js';

function wire(sheet) {
  const body = sheet.querySelector('.data-sheet__body');
  const bars = [...sheet.querySelectorAll('.data-sheet__bar')];
  if (!body || !bars.length) return;
  const place = () => {
    const wide = body.scrollWidth > body.clientWidth + 1;
    for (const bar of bars) {
      bar.hidden = !wide;
      if (!wide) continue;
      const track = bar.querySelector('.data-sheet__track').clientWidth, thumb = bar.querySelector('.data-sheet__thumb');
      const size = Math.max(32, track * (body.clientWidth / body.scrollWidth));
      const travel = body.scrollWidth - body.clientWidth;
      thumb.style.width = `${size}px`;
      thumb.style.transform = `translateX(${travel ? (body.scrollLeft / travel) * (track - size) : 0}px)`;
    }
  };
  body.addEventListener('scroll', () => requestAnimationFrame(place), { passive: true });
  new ResizeObserver(place).observe(body);
  if (body.firstElementChild) new ResizeObserver(place).observe(body.firstElementChild);

  for (const bar of bars) {
    const track = bar.querySelector('.data-sheet__track'), thumb = bar.querySelector('.data-sheet__thumb');
    // Drag: the thumb follows the pointer; the table moves in proportion.
    thumb.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      thumb.setPointerCapture(event.pointerId);
      bar.classList.add('is-dragging');
      const startX = event.clientX, startLeft = body.scrollLeft;
      const ratio = (body.scrollWidth - body.clientWidth) / Math.max(1, track.clientWidth - thumb.offsetWidth);
      const move = (e) => { body.scrollLeft = startLeft + (e.clientX - startX) * ratio; };
      const up = () => { bar.classList.remove('is-dragging'); thumb.removeEventListener('pointermove', move); thumb.removeEventListener('pointerup', up); thumb.removeEventListener('pointercancel', up); };
      thumb.addEventListener('pointermove', move);
      thumb.addEventListener('pointerup', up);
      thumb.addEventListener('pointercancel', up);
    });
    // Click the track: one screen's width that way.
    track.addEventListener('pointerdown', (event) => {
      if (event.target !== track) return;
      const left = thumb.getBoundingClientRect().left;
      body.scrollBy({ left: (event.clientX < left ? -1 : 1) * body.clientWidth * 0.9, behavior: 'smooth' });
    });
  }
  place();
}
for (const sheet of document.querySelectorAll('.data-sheet')) wire(sheet);

// ── Rows that open a page ───────────────────────────────────────────────────
// Typing in a cell and clicking elsewhere on the sheet to finish only leaves the cell: that click opens nothing.
let leftCell = false;
document.addEventListener('pointerdown', () => { leftCell = document.activeElement?.matches('.data-sheet__input input') ?? false; }, true);
document.addEventListener('click', (event) => {
  const row = closest(event.target, '.data-sheet tr[data-href]');
  if (!row || leftCell || closest(event.target, 'a, button, input, select, label')) return;
  const cell = closest(event.target, '.data-sheet__input');
  if (cell) { cell.querySelector('input').focus(); return; }   // beside the box in a tall row: you meant the box
  if (!getSelection().isCollapsed) return;                     // you were selecting text to copy
  if (event.metaKey || event.ctrlKey) window.open(row.dataset.href, '_blank', 'noopener');
  else location.href = row.dataset.href;
});

// Back returns to a sheet as you left it, from the browser's memory or its cache. When something it shows was changed on
// the page you come back from, that page marks it and the sheet reloads.
const STALE = 'runnerSheetsStale';
export function markSheetsStale() { try { sessionStorage.setItem(STALE, '1'); } catch { /* storage blocked: reload by hand */ } }
if (document.querySelector('.data-sheet')) {
  addEventListener('pageshow', (event) => {
    try {
      if (!sessionStorage.getItem(STALE)) return;
      sessionStorage.removeItem(STALE);
      if (event.persisted || performance.getEntriesByType('navigation')[0]?.type === 'back_forward') location.reload();
    } catch { /* storage blocked */ }
  });
}
