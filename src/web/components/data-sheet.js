// A data sheet: a table inside the page column that scrolls sideways, with a scrollbar above it and one pinned to the
// bottom of the window. Style: public/css/components/data-sheet.css; behaviour: public/js/ui/data-sheet.js.
import { config } from '../../core/config.js';
import { EL, action, esc } from '../html.js';
import { icon } from '../icons.js';

/** The toolbar's Rescan Gmail button (Submissions, Recruiters): reads now instead of waiting for the next pass. */
export const rescanButton = (url, title) => (config.mail.id === 'gmail'
  ? `<button type="button" class="btn btn--small" title="${esc(title)}" ${action('post', url, {}, EL)}>${icon('inbox')}<span>Rescan Gmail</span></button>` : '');

/** head: [label] or [[label, tooltip]]; body: the <tr> rows, already HTML. */
export function dataSheet({ id, head, body }) {
  const th = head.map((h) => (Array.isArray(h) ? `<th scope="col" title="${esc(h[1])}">${esc(h[0])}</th>` : `<th scope="col">${esc(h)}</th>`)).join('');
  return `<div class="data-sheet">
  <div class="data-sheet__bar data-sheet__bar--top" aria-hidden="true" hidden><div class="data-sheet__track"><div class="data-sheet__thumb"></div></div></div>
  <div class="data-sheet__body"><table${id ? ` id="${esc(id)}"` : ''}><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>
  <div class="data-sheet__bar data-sheet__bar--bottom" aria-hidden="true" hidden><div class="data-sheet__track"><div class="data-sheet__thumb"></div></div></div>
</div>`;
}
