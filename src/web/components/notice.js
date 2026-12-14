// A warning box on a draft. Every warning uses one pattern: a header (title, optional weekly pips, status, a Held
// badge), its notes, optional actions, then the earlier emails it is about, one row each, linking to Sent.
// The notice objects come from src/drafts/rules.js (draftNotices) and src/web/components/draft.js.
//   tone: 'bad' (red) | 'warn' (yellow) | 'info' (plain)
import { capitalize } from '../format.js';
import { esc, joinParts } from '../html.js';

function weekPips({ n, limit }) {
  const pips = Array.from({ length: Math.max(limit, n + 1) }, (_, i) => {
    const state = i < n ? (i >= limit ? 'over' : 'sent') : i === n ? `this${i >= limit ? ' over' : ''}` : '';
    return `<i class="${state}"></i>`;
  }).join('');
  return `<span class="notice__pips" role="img" aria-label="${n} of ${limit} this week">${pips}</span>`;
}

function earlierEmail(row) {
  const day = row.day ? capitalize(row.day) : '–';
  const sub = joinParts([row.place || 'No location', row.role].map((p) => p && esc(p)));
  const title = `Open this email${row.sent_at ? ` (${row.sent_at.slice(0, 16)})` : ''}`;
  return `<a class="notice__row" href="/sent?open=${row.id}" title="${esc(title)}">
  <span class="notice__day${row.day === 'today' ? ' is-today' : ''}">${esc(day)}</span>
  <span class="notice__what">
    <span class="notice__main"><span class="notice__to">${esc(row.to || 'No address')}</span>${row.folder ? `<span class="notice__folder${row.tag === 'same resume' ? ' is-same' : ''}">${esc(row.folder)}</span>` : ''}</span>
    <span class="notice__sub">${sub}</span>
  </span>
  <span class="notice__mark">${row.tag ? `<span>${esc(row.tag)}</span>` : ''}</span>
</a>`;
}

export function noticeBox(n) {
  const tone = n.tone ?? 'info';
  const head = `<div class="notice__head"><b>${esc(n.title)}</b>${n.meter ? weekPips(n.meter) : ''}<span class="spacer"></span>`
    + `${n.status ? `<span class="notice__status">${esc(n.status)}</span>` : ''}${n.held && !n.plain ? '<span class="notice__held">Held</span>' : ''}</div>`;
  const notes = (n.notes ?? []).filter(Boolean).map((t) => `<p class="notice__note">${esc(t)}</p>`).join('');
  const rows = (n.rows ?? []).map(earlierEmail).join('');
  return `<div class="notice notice--${tone}${n.held ? ' is-held' : ''}" data-notice="${esc(n.key)}">${head}${notes}${n.actions ?? ''}${rows}</div>`;
}
