// "Before you send": everything Runner noticed about a draft, as one quiet card instead of a box per warning. The top
// line answers "can I send this?" and names the email behind it; the rest is a line each, opened for the details.
// The notices come from src/drafts/notices.js (which says what the levels mean) and draft-notices.js. Colour is only on
// the icon, so a draft with four things to know is no louder than a draft with one.
import { isOpen } from '../../drafts/status.js';
import { capitalize, whenAgo } from '../format.js';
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

/** An email the notice is about: who it went to, when, and with which resume. Opens it on Sent, or in Drafts while it waits there. */
function earlierEmail(row) {
  const verb = isOpen(row.status) ? 'Draft to' : row.status === 'queued' ? 'Queued to' : 'Sent to';
  const what = joinParts([row.resume, row.role, row.place || 'No location', row.tag].map((p) => p && esc(p)));
  return `<a class="check__message check__email" href="${isOpen(row.status) ? '/queue' : '/sent'}?open=${row.id}" title="Open this email">
  <span class="check__message-head"><span class="check__message-who">${verb} ${esc(row.to || 'no address')}</span><span class="check__message-when">${esc(whenAgo(row.sent_at))}</span></span>
  <span class="check__email-what">${what}</span>
</a>`;
}
const emails = (rows) => (rows.length ? `<div class="check__emails">${rows.map(earlierEmail).join('')}</div>` : '');

/** " - ml.docx": the resume that went out with the emails a notice is about on a closed line. */
function resumeSuffix(resumes = []) {
  if (!resumes.length) return '';
  const more = resumes.length - RESUMES_SHOWN;
  return `<span class="check__resume"> - ${esc(resumes.slice(0, RESUMES_SHOWN).join(', '))}${more > 0 ? ` +${more} more` : ''}</span>`;
}

/** Under the top notice's title: "maya@acme.com - ml.docx", the email it is most about, and how many more there are. */
function emailSummary([first, ...others]) {
  const about = esc([first.to || 'No address', first.resume].filter(Boolean).join(' - '));
  return `<span class="check__next check__next--email" title="${about}"><span>${about}</span>${others.length ? `<span>+${others.length} more</span>` : ''}</span>`;
}

/**
 * One notice: its line, and everything else under the arrow. lead: the top one, larger, with one line under its title:
 * the email it is about (`about`, or its first row), or `next` when it is about no email.
 */
function item(n, lead) {
  const rows = n.rows ?? [];
  const about = n.about ?? rows;
  const { icon: glyph, label } = LEVELS[n.level];
  const byEmail = lead && about.length > 0;
  const next = lead && !byEmail && n.next ? n.next : '';
  const under = byEmail ? emailSummary(about) : next && `<span class="check__next">${esc(next)}</span>`;
  const suffix = byEmail ? '' : resumeSuffix(n.resumes);
  const line = `${icon(glyph, 'check__icon')}<span class="check__text"><span class="check__title"><span class="visually-hidden">${label}: </span>${esc(n.title)}${suffix}</span>${under}</span>`;
  const details = [
    n.message ?? '',
    n.next && !next ? `<p>${esc(n.next)}</p>` : '',
    emails(rows),
    ...(n.notes ?? []).filter(Boolean).map((t) => `<p>${esc(t)}</p>`),
    n.status ? `<p class="check__status">${esc(capitalize(n.status))}</p>` : '',
    n.actions ?? '',
  ].join('');
  const attributes = `class="check__item check__item--${n.level}${lead ? ' check__item--lead' : ''}" data-notice="${esc(n.key)}"`;
  const body = details
    ? `<details class="check__details"><summary class="check__line">${line}${icon('down', 'check__chevron')}</summary><div class="check__body">${details}</div></details>`
    : `<div class="check__line">${line}</div>`;
  return `<div ${attributes}>${body}</div>`;
}

/** The whole card. With nothing to stop or check, it says so, and any notes follow. */
export function noticeSummary(notices) {
  const sorted = [...notices].sort((a, b) => Number(b.held ?? false) - Number(a.held ?? false) || ORDER.indexOf(a.level) - ORDER.indexOf(b.level));
  if (!sorted.length || sorted[0].level === 'note') sorted.unshift(CLEAR);
  return `<section class="card check" aria-label="Before you send">${sorted.map((n, i) => item(n, i === 0)).join('')}</section>`;
}
