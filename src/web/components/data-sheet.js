// A data sheet: a table as wide as the page, on its grid, that scrolls sideways, with a scrollbar above it and one pinned to the
// bottom of the window. Style: public/css/components/data-sheet.css; behaviour: public/js/ui/data-sheet.js.
import { esc } from '../html.js';

/** head: [label] or [[label, tooltip]]; columns: how many of the page's twelve columns each takes; body: the <tr> rows, already HTML. */
export function dataSheet({ id, head, columns, body }) {
  const widths = columns.map((n) => `<col style="width:${((100 * n) / 12).toFixed(3)}%">`).join('');
  const th = head.map((h) => (Array.isArray(h) ? `<th scope="col" title="${esc(h[1])}">${esc(h[0])}</th>` : `<th scope="col">${esc(h)}</th>`)).join('');
  return `<div class="data-sheet">
  <div class="data-sheet__bar data-sheet__bar--top" aria-hidden="true" hidden><div class="data-sheet__track"><div class="data-sheet__thumb"></div></div></div>
  <div class="data-sheet__body"><table${id ? ` id="${esc(id)}"` : ''}><colgroup>${widths}</colgroup><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>
  <div class="data-sheet__bar data-sheet__bar--bottom" aria-hidden="true" hidden><div class="data-sheet__track"><div class="data-sheet__thumb"></div></div></div>
</div>`;
}
