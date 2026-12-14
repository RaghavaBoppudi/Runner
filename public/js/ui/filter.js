// Filter boxes: <input type="search" data-filter="#list > .row"> hides the rows that don't contain every word typed.
// Rows' text is read once and kept, so typing stays fast on long lists.
const rowText = new WeakMap();
const textOf = (row) => {
  let text = rowText.get(row);
  if (text === undefined) { text = row.textContent.toLowerCase(); rowText.set(row, text); }
  return text;
};

let frame = 0;
document.addEventListener('input', (event) => {
  const box = event.target;
  if (!(box instanceof HTMLInputElement) || !box.dataset.filter) return;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    const words = box.value.toLowerCase().split(/\s+/).filter(Boolean);
    // Only rows whose state changes are touched: each write makes the browser restyle the row, and on a list of
    // thousands most keystrokes change few rows.
    for (const row of document.querySelectorAll(box.dataset.filter)) {
      const hide = !words.every((w) => textOf(row).includes(w));
      if (row.hidden !== hide) row.hidden = hide;
    }
  });
});
