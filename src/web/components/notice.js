// "Before you send": everything Runner noticed about a draft, as one quiet card instead of a box per warning. The top
// line answers "can I send this?" with the one thing to do; the rest is a line each, opened for the details.
// The notices come from src/drafts/notices.js (which says what the levels mean) and draft-notices.js. Colour is only on
// the icon, so a draft with four things to know is no louder than a draft with one.
import { isOpen } from '../../drafts/status.js';
import { capitalize } from '../format.js';
import { esc, joinParts } from '../html.js';
import { icon } from '../icons.js';

const LEVELS = {
  stop: { icon: 'pause', label: 'Stopped' },
  check: { icon: 'alert', label: 'Check' },
  note: { icon: 'info', label: 'Note' },
  ok: { icon: 'ok', label: 'OK' },
};
const ORDER = Object.keys(LEVELS);
const RESUMES_SHOWN = 2;
const CLEAR = { key: 'clear', level: 'ok', title: 'Fine to send' };

/** An email the notice is about, linking to it on Sent, or in Drafts while it waits there. */
function earlierEmail(row) {
  const title = `Open this email${row.sent_at ? ` (${row.sent_at.slice(0, 16)})` : ''}`;
  const sub = joinParts([row.place || 'No location', row.role, row.resume, row.tag].map((p) => p && esc(p)));
  return `<a class="check__email" href="${isOpen(row.status) ? '/queue' : '/sent'}?open=${row.id}" title="${esc(title)}">
  <span class="check__day">${esc(row.day ? capitalize(row.day) : '–')}</span>
  <span class="check__what"><span class="check__to">${esc(row.to || 'No address')}</span><span class="check__sub">${sub}</span></span>
</a>`;
}

/** " - ml.docx": the resume that went out with the emails a notice is about. Details lists every one of them. */
function resumeSuffix(resumes = []) {
  if (!resumes.length) return '';
  const more = resumes.length - RESUMES_SHOWN;
  return `<span class="check__resume"> - ${esc(resumes.slice(0, RESUMES_SHOWN).join(', '))}${more > 0 ? ` +${more} more` : ''}</span>`;
}

/** One notice: its line, and what opens under it. lead: the top one, larger, with its next step and buttons in view. */
function item(n, lead) {
  const { icon: glyph, label } = LEVELS[n.level];
  const next = n.next ? `<span class="check__next">${esc(n.next)}</span>` : '';
  const line = `${icon(glyph, 'check__icon')}<span class="check__text"><span class="check__title"><span class="visually-hidden">${label}: </span>${esc(n.title)}${resumeSuffix(n.resumes)}</span>${lead ? next : ''}</span>`;
  const details = [
    !lead && n.next ? `<p>${esc(n.next)}</p>` : '',
    ...(n.notes ?? []).filter(Boolean).map((t) => `<p>${esc(t)}</p>`),
    n.status ? `<p class="check__status">${esc(capitalize(n.status))}</p>` : '',
    n.rows?.length ? `<div class="check__emails">${n.rows.map(earlierEmail).join('')}</div>` : '',
    lead ? '' : n.actions ?? '',
  ].join('');
  const attributes = `class="check__item check__item--${n.level}${lead ? ' check__item--lead' : ''}" data-notice="${esc(n.key)}"`;
  const body = details
    ? `<details class="check__details"><summary class="check__line">${line}${icon('down', 'check__chevron')}</summary><div class="check__body">${details}</div></details>`
    : `<div class="check__line">${line}</div>`;
  return `<div ${attributes}>${body}${lead ? n.actions ?? '' : ''}</div>`;
}

/** The whole card. With nothing to stop or check, it says so, and any notes follow. */
export function noticeSummary(notices) {
  const sorted = [...notices].sort((a, b) => Number(b.held ?? false) - Number(a.held ?? false) || ORDER.indexOf(a.level) - ORDER.indexOf(b.level));
  if (!sorted.length || sorted[0].level === 'note') sorted.unshift(CLEAR);
  return `<section class="card check" aria-label="Before you send">${sorted.map((n, i) => item(n, i === 0)).join('')}</section>`;
}
