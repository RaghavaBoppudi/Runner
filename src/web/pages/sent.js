// Sent: every email that left the Queue (sent, skipped, failed, expired or waiting) listed on the left, searchable by
// anything in it, and the open one on the right. With none open, the right shows today and this week against the cap.
// Behaviour: public/js/pages/sent.js.
import { db, dbVersion, getApp, getJob } from '../../core/db.js';
import { toldPlaces } from '../../gmail/told/store.js';
import { escapeRegExp } from '../../text/patterns.js';
import { emailView } from '../components/email.js';
import { placeTag } from '../components/place-tag.js';
import { sendMeters } from '../components/send-meters.js';
import { pageTitle, toolbar } from '../components/toolbar.js';
import { capitalize, cleanTitle, fmtN, shortWhen } from '../format.js';
import { action, EL, esc } from '../html.js';
import { icon } from '../icons.js';
import { count, likeTerm, searchTerms } from '../queries.js';

const ROW_LIMIT = 2000;     // emails listed
const SEARCH_LIMIT = 300;   // search results: each carries a snippet of the message or JD, and a search runs as you type

// Searchable by anything in an email: recruiter, address, CC, company, title, subject, message, location, JD. Each word
// must be in one of these columns. Testing them one by one (LIKE ignores ASCII case) stops at the first column that has
// it, which is much cheaper than lower-casing one long string of every column, JD included, for every email.
const SEARCHABLE = ['j.title', 'j.recruiter_name', 'j.recruiter_email', 'j.company', 'j.location_jd', 'j.location_listed', 'j.ref_id',
  'a.to_email', 'coalesce(a.sent_cc, a.cc_emails)', 'a.subject', 'a.body', 'a.resume_path', 'j.jd_text'];
const wordIn = `(${SEARCHABLE.map((column) => `${column} LIKE ? ESCAPE '\\'`).join(' OR ')})`;

/** "…words around the first hit…" with every searched word in bold: subject, then the message, then the JD. */
function snippet(row, terms) {
  const pattern = new RegExp(terms.map(escapeRegExp).join('|'), 'gi');
  for (const [prefix, source] of [['', row.subject], ['', row.body], ['JD: ', row.jd_text], ['', row.company]]) {
    const text = String(source ?? '').replace(/\*\*/g, '').replace(/\s+/g, ' ');
    const lower = text.toLowerCase();
    const hit = terms.find((w) => lower.includes(w));
    if (!hit) continue;
    const at = lower.indexOf(hit);
    const from = Math.max(0, at - 50);
    const to = Math.min(text.length, at + hit.length + 90);
    const piece = text.slice(from, to);
    let out = '';
    let last = 0;
    for (const m of piece.matchAll(pattern)) { out += `${esc(piece.slice(last, m.index))}<b>${esc(m[0])}</b>`; last = m.index + m[0].length; }
    return `${prefix}${from ? '…' : ''}${out}${esc(piece.slice(last))}${to < text.length ? '…' : ''}`;
  }
  return '';
}

function statusText(r) {
  if (r.status === 'sent') return r.delivered_as === 'draft' ? 'In your Drafts' : '';
  if (r.status === 'failed') return '<span class="text-bad">Send failed</span>';
  if (r.status === 'expired') return 'Expired, never sent';
  if (r.status === 'queued') return 'Waiting to send';
  return esc(capitalize(r.status));
}

function sentRow(r, { terms, open, told }) {
  const current = r.id === open ? ' aria-current="true"' : '';
  const found = terms.length ? snippet(r, terms) : '';
  const meta = found || `${esc(r.recruiter_name || r.to_email)}${r.company ? ` · ${esc(r.company)}` : ''} · ${esc(r.resume_folder)}`;
  const body = `<span class="list-row__meta${found ? ' clamp-2' : ''}">${meta}</span>${placeTag(told.get(String(r.to_email ?? '').toLowerCase()))}`;
  const when = `<span class="list-row__when">${esc(shortWhen(r.sent_at ?? r.updated_at))}</span>`;
  const title = esc(cleanTitle(r.title ?? ''));
  // An email still waiting carries Stop and Edit on its row. A button can't sit inside a link, so this row is a box
  // whose title is the link (⌘-click still opens it in a new tab).
  if (r.status === 'queued') {
    return `<div class="list-row" data-id="${r.id}"${current}><a class="list-row__title" href="/app/${r.id}">${title}</a>${when}
${body}<span class="list-row__status">${statusText(r)}<button type="button" class="btn btn--small" ${action('stopQueued', r.id, EL)} title="Take it out of the line and open it in Ready to edit">Stop and Edit</button></span></div>`;
  }
  return `<a class="list-row" href="/app/${r.id}" data-id="${r.id}"${current}><span class="list-row__title">${title}</span>${when}
${body}<span class="list-row__status">${statusText(r)}</span></a>`;
}

/**
 * The list, its count line, and the meters: the whole page minus the frame, for the page and for in-place refresh.
 * stamp: the dbVersion the page's list was drawn at. When the database hasn't changed since, the list is left out
 * (unchanged: true), so an open Sent page polling every 15 s costs almost nothing while nothing is happening.
 */
export function sentList({ q = '', open = 0, stamp = '' } = {}) {
  const query = String(q).trim().slice(0, 200);
  const terms = searchTerms(query);
  const limit = terms.length ? SEARCH_LIMIT : ROW_LIMIT;
  const version = dbVersion();
  if (stamp && stamp === version) {
    return { stamp: version, unchanged: true, count: listCount(terms, null), stats: sendMeters() };
  }
  // A duplicate draft retired because nvoids reposted the job (repostedAs in drafts/open-reposts.js) was never your decision
  // and never sent, so it isn't listed. The newer copy is the one in the Queue.
  const where = `a.status IN ('sent','failed','skipped','sending','expired','queued')
    AND NOT (a.status = 'skipped' AND (a.error LIKE 'Reposted on nvoids as #%' OR a.error LIKE 'repost of #%'))
    ${terms.map(() => ` AND ${wordIn}`).join('')}`;
  // Body and JD only when searching (for the snippet); the plain list stays light.
  const rows = db.prepare(`
    SELECT a.id, a.to_email, a.resume_folder, a.match_score, a.error, a.status, a.sent_at, a.updated_at, a.delivered_as,
           j.title, j.recruiter_name, j.company${terms.length ? ', a.subject, a.body, j.jd_text' : ''}
    FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE ${where} ORDER BY COALESCE(a.sent_at, a.updated_at) DESC LIMIT ${limit}`).all(...terms.flatMap((t) => SEARCHABLE.map(() => likeTerm(t))));
  const told = toldPlaces();
  const list = rows.map((r) => sentRow(r, { terms, open, told })).join('')
    || `<div class="empty-state empty-state--small">${terms.length ? `No email matches “${esc(query)}”.` : 'Nothing has been sent yet.'}</div>`;
  return {
    query,
    list,
    count: listCount(terms, rows, limit),
    stats: sendMeters(),
    stamp: version,
  };
}

/**
 * "1,105 sent", or for a search "42 of 1,105 sent" (rows: the results; null keeps a search's count as it was). The count
 * is emails that actually went out; skipped, expired, failed and queued rows are listed but never counted.
 */
function listCount(terms, rows, limit) {
  const total = fmtN(count(`SELECT COUNT(*) n FROM applications WHERE status = 'sent'`));
  if (!terms.length) return `${total} sent`;
  if (!rows) return null;
  return `${rows.filter((r) => r.status === 'sent').length}${rows.length >= limit ? '+' : ''} of ${total} sent`;
}

export function sentPage({ q = '', open = 0 } = {}) {
  const s = sentList({ q, open });
  const app = open ? getApp(open) : null;
  return `${toolbar(pageTitle('Sent'), '<a class="btn" href="/export/applications.csv">Export CSV</a>')}
<div class="reader" id="sent-reader"${app ? ` data-open="${app.id}"` : ''}>
<div class="reader__list">
  <div class="reader__bar"><label class="search-field">${icon('search')}<span class="visually-hidden">Search sent emails</span><input type="search" id="sent-search" value="${esc(s.query)}" placeholder="Search" title="Recruiter, address, company, subject, message or JD" autocomplete="off"></label>
    <p class="reader__count" id="sent-count" role="status">${s.count}</p></div>
  <div class="list-rows reader__rows" id="sent-list" data-stamp="${esc(s.stamp)}">${s.list}</div>
</div>
<div class="reader__overview">${s.stats}<p class="page-empty">Pick an email to read it here.</p></div>
<div class="reader__open">
  <button type="button" class="btn btn--icon reader__close" id="sent-close" aria-label="Close this email" title="Close (Esc)">${icon('close')}</button>
  <div id="sent-email">${app ? emailView(app, getJob(app.job_id)) : ''}</div>
</div>
</div>`;
}
