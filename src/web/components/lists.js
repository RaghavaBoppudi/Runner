// Long lists that come a page at a time (Log, Postings, Sent history): the newest `step` rows, and Show Older adds the
// next page, landing on the first new row (#at-N), so the page stays fast however much has piled up.
import { esc } from '../html.js';
import { pageTitle } from './toolbar.js';

/** Rows to show for a ?limit= value: a multiple of step, at least one step, at most cap. */
export const pageSize = (limit, step, cap) => Math.min(cap, Math.max(step, Math.round(Number(limit) / step) * step || step));

/** Takes off the row read past the page, if there is one; true when there was, so there are older rows to show. */
export function trimToPage(rows, max) {
  const more = rows.length > max;
  if (more) rows.pop();
  return more;
}

/** The anchor attribute for row i, every `step` rows, so Show Older can land on the first new one. */
export const pageAnchor = (i, step) => (i > 0 && i % step === 0 ? ` id="at-${i}"` : '');

export const showOlder = (href, shown, step, noun) =>
  `<p class="show-more"><a class="btn btn--small" href="${esc(href)}#at-${shown}">Show ${step} older ${noun}</a></p>`;

/** A card of rows, or an empty message. */
export const rowsCard = (rows, empty, { id = '' } = {}) =>
  `<div class="card rows"${id ? ` id="${id}"` : ''}>${rows || `<p class="muted rows__empty">${empty}</p>`}</div>`;

/** The second row of a page that opens with a Back link: its title, with controls on the right. */
export const titleBar = (title, right = '') => `<div class="titlebar">${pageTitle(title)}${right}</div>`;

/** One log entry. */
export const eventRow = (e, anchor = '') => {
  const tone = e.level === 'error' ? ' class="text-bad"' : e.level === 'warn' ? ' class="text-warn"' : '';
  return `<div class="setting"${anchor}><span class="setting__text"><span${tone}>${esc(e.message)}</span><span class="setting__detail">${esc(e.ts)} · ${esc(e.type)}${e.job_id ? ` · #${e.job_id}` : ''}</span></span></div>`;
};
