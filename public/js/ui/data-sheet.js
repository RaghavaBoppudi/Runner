// Data sheets (.data-sheet, css/components/data-sheet.css): two scrollbars that move the table sideways, one above it
// and one pinned to the bottom of the window. They're drawn by the page, not the system, so they show even where the
// system hides scrollbars until you scroll (macOS). Drag the thumb, or click the track to move a screen's width.
// Hidden when the table fits. Markup: src/web/components/data-sheet.js.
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
