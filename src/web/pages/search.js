// Search (from ⌘K): job and manual numbers, titles, recruiter names and addresses, companies, phone numbers (digits
// only, so "212-555-0123" matches "(212) 555 0123"), job descriptions, subjects and messages, resume locks and the log.
// An exact phrase is tried first, then every word anywhere.
import { db } from '../../core/db.js';
import { lockLabel } from '../../drafts/rules.js';
import { toldPlaces } from '../../gmail/told/store.js';
import { eventRow, rowsCard, titleBar } from '../components/lists.js';
import { esc, joinParts } from '../html.js';
import { likeTerm, searchTerms } from '../queries.js';
import { emailLink } from './postings.js';

const JOB_LIMIT = 300;
const EVENT_LIMIT = 50;

const SEARCH_STATUS = {
  draft: 'in Ready', queued: 'in Queued', sending: 'sending', sent: 'sent', held: 'in Needs attention',
  failed: 'send failed', skipped: 'skipped', expired: 'expired (never sent)',
};

const SEARCHABLE = `lower(coalesce(j.title,'') || ' ' || coalesce(j.recruiter_email,'') || ' ' || coalesce(j.recruiter_name,'') || ' ' ||
  coalesce(j.company,'') || ' ' || coalesce(j.location_jd,'') || ' ' || coalesce(j.location_listed,'') || ' ' ||
  coalesce(j.ref_id,'') || ' ' || coalesce(a.to_email,'') || ' ' || coalesce(a.subject,'') || ' ' || coalesce(a.body,'') || ' ' ||
  coalesce(j.jd_text,''))`;
const SELECT = `SELECT j.*, a.id app_id, a.status app_status, a.resume_folder, a.match_score, a.sent_at, a.to_email FROM jobs j LEFT JOIN applications a ON a.job_id = j.id`;

function findJobs(q, terms, phoneDigits) {
  if (/^\d+$/.test(q) && !phoneDigits) return { rows: db.prepare(`${SELECT} WHERE j.id = ? OR j.ref_id = ? LIMIT 1`).all(Number(q), q), mode: '' };
  if (phoneDigits) {
    const rows = db.prepare(`${SELECT} WHERE j.jd_text LIKE ? ESCAPE '\\' ORDER BY j.id DESC LIMIT 2000`).all(likeTerm(phoneDigits.slice(-4)))
      .filter((j) => String(j.jd_text ?? '').replace(/\D/g, '').includes(phoneDigits.slice(-10)));
    return { rows, mode: 'phone number, any format' };
  }
  const find = (list) => db.prepare(`${SELECT} WHERE ${list.map(() => `${SEARCHABLE} LIKE ? ESCAPE '\\'`).join(' AND ')} ORDER BY j.id DESC LIMIT ${JOB_LIMIT}`).all(...list.map(likeTerm));
  const phrase = terms.length > 1 ? find([q.toLowerCase().replace(/\s+/g, ' ')]) : [];
  if (phrase.length) return { rows: phrase, mode: 'exact phrase' };
  return { rows: find(terms), mode: terms.length > 1 ? 'all words' : '' };
}

function jdSnippet(job, terms) {
  const text = String(job.jd_text ?? '');
  const needle = terms.find((t) => text.toLowerCase().includes(t));
  if (!needle) return '';
  const at = text.toLowerCase().indexOf(needle);
  const from = Math.max(0, at - 60);
  const to = Math.min(text.length, at + needle.length + 60);
  return `<span class="setting__detail clamp-2">${from ? '…' : ''}${esc(text.slice(from, to).replace(/\s+/g, ' ').trim())}${to < text.length ? '…' : ''}</span>`;
}

const atLeast = (n, cap) => `${n}${n >= cap ? '+' : ''}`;
const resultGroup = (title, n, body) => `<section class="card rows"><h2 class="rows__title">${title} <span class="muted">${n}</span></h2>${body}</section>`;

export function searchPage(rawQuery) {
  const q = String(rawQuery ?? '').trim().slice(0, 200);
  if (!q) return titleBar('Search') + rowsCard('', 'Press ⌘K and type an email, name, phone number, company, job title or job number.');
  const terms = searchTerms(q);
  const digits = q.replace(/\D/g, '');
  const phoneDigits = digits.length >= 6 && /^[\d\s()+.-]+$/.test(q) ? digits : '';
  const { rows: jobs, mode } = findJobs(q, terms, phoneDigits);
  const locks = phoneDigits ? [] : db.prepare(`SELECT * FROM vendor_locks WHERE ${terms.map(() => `lower(domain || ' ' || local || ' ' || coalesce(reason,'')) LIKE ? ESCAPE '\\'`).join(' AND ')}`).all(...terms.map(likeTerm));
  const eventTerms = phoneDigits ? [digits] : terms;
  const events = db.prepare(`SELECT * FROM events WHERE ${eventTerms.map(() => `lower(message) LIKE ? ESCAPE '\\'`).join(' AND ')} ORDER BY id DESC LIMIT ${EVENT_LIMIT}`).all(...eventTerms.map(likeTerm));
  const told = jobs.length ? toldPlaces() : null;

  const jobRow = (j) => {
    const who = joinParts([j.recruiter_name, j.to_email || j.recruiter_email, j.company].map((p) => p && esc(p)));
    const status = `${esc(SEARCH_STATUS[j.app_status] ?? String(j.status ?? '').replace(/_/g, ' '))}${j.sent_at ? ` · sent ${esc(j.sent_at)}` : ''}`
      + `${j.resume_folder ? ` · ${esc(j.resume_folder)} (${j.match_score ?? '?'}%)` : ''} · scraped ${esc(j.scraped_at)}`;
    const places = told.get(String(j.to_email || j.recruiter_email || '').toLowerCase()) ?? [];
    const place = places.length ? `<span class="place-tag" title="Location mentioned: ${esc(places.join(' · '))}">${esc(places[0])}</span>` : '';
    const link = j.app_id ? emailLink(j.app_id, j.app_status) : j.source === 'manual' ? '' : `<a href="${esc(j.url)}" target="_blank" rel="noopener noreferrer">Posting</a>`;
    return `<div class="setting"><span class="setting__text">
  <span class="row-title">${j.source === 'manual' ? '<span class="tag">Manual</span> ' : ''}${esc(j.title)}${place}</span>
  <span class="setting__detail">#${j.id}${who ? ` · ${who}` : ''}</span>
  <span class="setting__detail">${status}</span>${phoneDigits ? '' : jdSnippet(j, terms)}</span>
  <span class="nowrap">${link}</span></div>`;
  };
  const lockRow = (l) => `<div class="setting"><span class="setting__text"><span>${esc(lockLabel(l))}</span><span class="setting__detail">${esc(l.resume_folder)}${l.reason ? ` · ${esc(l.reason)}` : ''}</span></span><a href="/settings">Manage</a></div>`;

  return titleBar('Search', `<span class="muted">Results for <b>${esc(q)}</b>${mode ? ` (${mode})` : ''}</span>`)
    + `<div class="stack">`
    + (jobs.length ? resultGroup('Jobs and emails', atLeast(jobs.length, JOB_LIMIT), jobs.map(jobRow).join('')) : '')
    + (locks.length ? resultGroup('Resume locks', locks.length, locks.map(lockRow).join('')) : '')
    + (events.length ? resultGroup('Log entries', atLeast(events.length, EVENT_LIMIT), events.map((e) => eventRow(e)).join('')) : '')
    + (!jobs.length && !locks.length && !events.length ? rowsCard('', `Nothing found for “${esc(q)}”.`) : '')
    + '</div>';
}
