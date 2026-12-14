// Sent: today and this week against the cap, then every email that left the Queue (sent, skipped, failed, expired or
// waiting) in one card, searchable by anything in it. Picking one opens it in place. Behaviour: public/js/pages/sent.js.
import { dailyCap } from '../../core/config.js';
import { db, dbVersion, getApp, getJob, now } from '../../core/db.js';
import { escapeRegExp } from '../../core/text.js';
import { toldPlaces } from '../../mail/told.js';
import { emailView } from '../components/email.js';
import { fold } from '../components/job.js';
import { capitalize, cleanTitle, fmtN, shortWhen, ymd } from '../format.js';
import { EL, action, esc } from '../html.js';
import { icon } from '../icons.js';
import { count, likeTerm, searchTerms } from '../queries.js';

const ROW_LIMIT = 2000;     // emails listed
const SEARCH_LIMIT = 300;   // search results: each carries a snippet of the message or JD, and a search runs as you type

// ── Today and this week against the cap ─────────────────────────────────────
// Every email that went out, as a big number with a thin bar under it. Accent = sends that count toward the cap
// (nvoids and Dice; red past it), gray = manual (no cap), pale accent = approved and queued for today.

const SENT_BETWEEN = db.prepare(`
  SELECT COALESCE(SUM(j.source IS NOT 'manual'), 0) auto, COALESCE(SUM(j.source IS 'manual'), 0) manual
  FROM applications a JOIN jobs j ON j.id = a.job_id
  WHERE a.status = 'sent' AND a.sent_at >= ? AND a.sent_at < ?`);
const QUEUED_NOW = db.prepare(`
  SELECT COALESCE(SUM(j.source IS NOT 'manual'), 0) auto, COALESCE(SUM(j.source IS 'manual'), 0) manual
  FROM applications a JOIN jobs j ON j.id = a.job_id
  WHERE a.status = 'queued' AND (a.send_after IS NULL OR a.send_after <= ?)`);

function meter(label, sent, cap, queued) {
  const q = queued ? queued.auto + queued.manual : 0;
  const top = Math.max(cap, sent.auto + sent.manual + q, 1);
  const width = (x) => `${((100 * x) / top).toFixed(2)}%`;
  const over = sent.auto - cap;
  const fits = queued ? Math.min(queued.auto, Math.max(0, cap - sent.auto)) : 0;
  const notes = [
    over > 0 ? `<span class="text-bad">${fmtN(sent.auto)} of ${fmtN(cap)} cap, ${fmtN(over)} over</span>` : `${fmtN(sent.auto)} of ${fmtN(cap)} cap`,
    sent.manual ? `${fmtN(sent.manual)} manual (no cap)` : '',
    q ? (queued.auto > fits ? `${fmtN(q)} queued, ${fmtN(queued.auto - fits)} over the cap` : `${fmtN(q)} queued`) : '',
  ].filter(Boolean);
  const description = `${label}: ${sent.auto + sent.manual} sent (${sent.auto} of the ${cap} cap, ${sent.manual} manual, not capped), ${q} queued`;
  const capped = Math.min(sent.auto, cap);
  return `<div class="stat">
  <div class="stat__label">${label}</div>
  <div class="stat__value"><b>${fmtN(sent.auto + sent.manual)}</b><span>sent</span></div>
  <div class="meter" role="img" aria-label="${esc(description)}" title="${esc(description)}">
    <span class="meter__capped" style="width:${width(capped)}"></span>${over > 0 ? `<span class="meter__over" style="width:${width(over)}"></span>` : ''}<span class="meter__manual" style="width:${width(sent.manual)}"></span>${q ? `<span class="meter__queued" style="width:${width(q)}"></span>` : ''}
  </div>
  <div class="stat__note">${notes.join(' · ')}</div>
</div>`;
}

function sendMeters() {
  const today = new Date();
  today.setHours(12, 0, 0, 0);                                       // noon dodges DST edges
  const monday = new Date(today);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const plusDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  let weekCap = 0;
  for (let i = 0; i < 7; i++) weekCap += dailyCap(plusDays(monday, i));
  const day = SENT_BETWEEN.get(ymd(today), ymd(plusDays(today, 1)));
  const week = SENT_BETWEEN.get(ymd(monday), ymd(plusDays(monday, 7)));
  return `<section class="card stats" id="send-meters" aria-label="Sends against the cap">${meter('Today', day, dailyCap(today), QUEUED_NOW.get(now()))}${meter('This week', week, weekCap, null)}</section>`;
}

// ── The list ────────────────────────────────────────────────────────────────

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
  const isOpen = r.id === open;
  const found = terms.length ? snippet(r, terms) : '';
  const places = told.get(String(r.to_email ?? '').toLowerCase()) ?? [];
  const place = places.length ? `<span class="place-tag" title="Location mentioned: ${esc(places.join(' · '))}">${esc(places[0])}</span>` : '';
  const meta = found || `${esc(r.recruiter_name || r.to_email)}${r.company ? ` · ${esc(r.company)}` : ''} · ${esc(r.resume_folder)}`;
  const body = `<span class="list-row__meta${found ? ' clamp-2' : ''}">${meta}</span>${place}`;
  const when = `<span class="list-row__when">${esc(shortWhen(r.sent_at ?? r.updated_at))}</span>`;
  const title = esc(cleanTitle(r.title ?? ''));
  let detail = '';
  if (isOpen) {
    const app = getApp(r.id);
    if (app) detail = `<div class="list-row__detail" data-for="${r.id}">${emailView(app, getJob(app.job_id))}</div>`;
  }
  // An email still waiting carries Stop and Edit on its row. A button can't sit inside a link, so this row is a box
  // whose title is the link (⌘-click still opens it in a new tab).
  if (r.status === 'queued') {
    return `<div class="list-row${isOpen ? ' is-active' : ''}" data-id="${r.id}"><a class="list-row__title" href="/app/${r.id}">${title}</a>${when}
${body}<span class="list-row__status">${statusText(r)}<button type="button" class="btn btn--small" ${action('stopQueued', r.id, EL)} title="Take it out of the line and open it in Ready to edit">Stop and Edit</button></span></div>${detail}`;
  }
  return `<a class="list-row${isOpen ? ' is-active' : ''}" href="/app/${r.id}" data-id="${r.id}"><span class="list-row__title">${title}</span>${when}
${body}<span class="list-row__status">${statusText(r)}</span></a>${detail}`;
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
  // A duplicate draft retired because nvoids reposted the job (repostedAs in drafts/rules.js) was never your decision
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
    searching: terms.length > 0,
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
  return `<h1 class="page-title">Sent</h1>
<div class="stack">
${s.stats}
<div class="search-row">
  <label class="search-field">${icon('search')}<span class="visually-hidden">Search sent emails</span><input type="search" id="sent-search" value="${esc(s.query)}" placeholder="Search sent emails" title="Recruiter, address, company, subject, message or JD" autocomplete="off"></label>
  <a class="btn" href="/export/applications.csv">Export CSV</a>
</div>
${fold({ title: s.searching ? 'Results' : 'All sent emails', summary: s.count, open: true, className: 'sent-card',
    body: `<div class="list-rows" id="sent-list" data-stamp="${esc(s.stamp)}">${s.list}</div>` })}
</div>`;
}
