// Postings: every posting Runner has read, with what it decided, filterable by day, outcome and text.
import { db } from '../../core/db.js';
import { libraryNames, liveRanking } from '../../matching/resume-library.js';
import { postingLink } from '../components/job.js';
import { pageAnchor, pageSize, rowsCard, showOlder, titleBar } from '../components/lists.js';
import { postedWhen } from '../format.js';
import { action, EL, esc, joinParts, swapLabel } from '../html.js';
import { likeTerm, searchTerms } from '../queries.js';

const STEP = 200;

// Outcome filters: [label, job statuses].
const GROUPS = {
  drafted: ['In Drafts or sent', ['pending_approval', 'queued', 'sent', 'held', 'sending', 'failed', 'expired', 'approved']],
  dice: ['Apply on Dice', ['dice_apply', 'applied_site']],
  filtered: ['Filtered out', ['filtered_out']],
  low: ['Low resume fit', ['low_match']],
  noemail: ['No email', ['no_email']],
  skipped: ['Skipped by you', ['skipped']],
  error: ['Errors', ['error', 'no_resume']],
  waiting: ['Not read yet', ['new']],
};

// What became of a posting, in the Queue's words.
const POSTING_STATUS = {
  new: 'not read yet', filtered_out: 'skipped by your filters', low_match: 'low match, not added', no_email: 'no recruiter email', no_resume: 'no resume found',
  pending_approval: 'in Ready', queued: 'approved, in Queued', held: 'in Needs attention', sending: 'sending', sent: 'sent', skipped: 'skipped',
  failed: 'send failed', expired: 'expired, never sent', error: 'error',
};

const DAYS = {
  hour: ["scraped_at >= datetime('now','localtime','-1 hour')", 'Last hour'],
  today: ["scraped_at >= date('now','localtime')", 'Today'],
  all: ['1', 'All time'],
};

const SEARCHABLE = `lower(coalesce(title,'') || ' ' || coalesce(company,'') || ' ' || coalesce(recruiter_email,'') || ' ' || coalesce(recruiter_name,'') || ' ' ||
  coalesce(location_jd, location_listed, '') || ' ' || coalesce(status_reason,'') || ' ' || id)`;

const OPEN_IN_QUEUE = new Set(['draft', 'held', 'failed', 'queued']);
export const emailLink = (appId, appStatus) => (OPEN_IN_QUEUE.has(appStatus) ? `<a href="/queue?open=${appId}">Open in Queue</a>` : `<a href="/sent?open=${appId}">View Email</a>`);

function postingRow(r, i, names) {
  const ranking = liveRanking(JSON.parse(r.app_ranking_json ?? r.ranking_json ?? '[]'), names);
  const chosen = ranking.find((x) => x.folder === r.resume_folder) ?? ranking[0];
  const score = r.app_match_score ?? r.match_score;
  const missing = r.status === 'low_match' && chosen?.missing?.length
    ? ` · missing ${chosen.missing.slice(0, 10).map(esc).join(', ')}${chosen.missing.length > 10 ? '…' : ''}` : '';
  const anyway = r.status === 'low_match'
    ? ` <button type="button" class="btn btn--small" ${action('applyAnyway', r.id, EL)} title="Add it to Ready with your best resume, whatever the match. It still waits for you to approve.">${swapLabel('Apply Anyway', 'Adding…')}</button>` : '';
  const links = `${r.app_id ? emailLink(r.app_id, r.app_status) : ''}${anyway}`;
  const meta = joinParts([`#${r.id}`, esc(postedWhen(r).replace(/^posted /, '')), r.company && esc(r.company), (r.location_jd || r.location_listed) && esc(r.location_jd || r.location_listed), r.recruiter_email && esc(r.recruiter_email)]);
  return `<div class="setting"${pageAnchor(i, STEP)}><span class="setting__text">
  <span class="row-title">${postingLink(r)}</span>
  <span class="setting__detail">${meta}</span>
  <span class="setting__detail">${esc(POSTING_STATUS[r.status] ?? r.status.replace(/_/g, ' '))}${r.status_reason ? ` · ${esc(r.status_reason)}` : ''}${missing}</span></span>
  ${score != null ? `<span class="setting__value">${score}%</span>` : ''}${links ? `<span class="nowrap">${links}</span>` : ''}</div>`;
}

export function postingsPage({ show = '', day = 'today', q = '', limit = 0 } = {}) {
  const names = libraryNames();   // read the resume folder once, not per row
  const max = pageSize(limit, STEP, 5000);
  const daySql = (DAYS[day] ?? DAYS.today)[0];
  // One pass over the day's postings for every chip count.
  const byStatus = db.prepare(`SELECT source = 'manual' manual, status, COUNT(*) n FROM jobs WHERE ${daySql} GROUP BY 1, 2`).all();
  const sum = (match) => byStatus.filter(match).reduce((a, r) => a + r.n, 0);
  const manualCount = sum((r) => r.manual);
  const total = sum((r) => !r.manual);
  const terms = searchTerms(q, 6);
  const statusSql = GROUPS[show] ? `status IN (${GROUPS[show][1].map((s) => `'${s}'`).join(',')})` : '1';
  const where = [
    show === 'manual' ? `source = 'manual' AND ${daySql}` : `source IS NOT 'manual' AND ${daySql}`,
    show === 'manual' ? '1' : statusSql,
    ...terms.map(() => `${SEARCHABLE} LIKE ? ESCAPE '\\'`),
  ].join(' AND ');
  // Only the columns the list shows; the JD text is most of each row's size.
  const rows = db.prepare(`
    SELECT j.*, a.id app_id, a.status app_status, a.resume_folder, a.match_score app_match_score, a.ranking_json app_ranking_json
    FROM (SELECT id, source, url, title, company, posted_raw, posted_utc, location_jd, location_listed, recruiter_email, status, status_reason, match_score, ranking_json
          FROM jobs WHERE ${where} ORDER BY id DESC LIMIT ?) j
    LEFT JOIN applications a ON a.job_id = j.id
    ORDER BY j.id DESC`).all(...terms.map(likeTerm), max + 1);
  const more = rows.length > max;
  if (more) rows.pop();

  const url = (change) => `/scraped?${new URLSearchParams({ show, day, q, ...change })}`;
  const chip = (on, href, label) => `<a href="${esc(href)}"${on ? ' aria-current="true"' : ''}>${label}</a>`;
  const dayChips = Object.entries(DAYS).map(([key, [, label]]) => chip(day === key, url({ day: key }), label)).join('');
  const outcomeChips = chip(!show, url({ show: '' }), `All <b>${total}</b>`)
    + Object.entries(GROUPS).map(([key, [label, statuses]]) => chip(show === key, url({ show: key }), `${label} <b>${sum((r) => !r.manual && statuses.includes(r.status))}</b>`)).join('')
    + chip(show === 'manual', url({ show: 'manual' }), `Manual <b>${manualCount}</b>`);

  return titleBar('Postings', '<a class="btn btn--small" href="/export/jobs.csv">Export</a>')
    + `<div class="toolbar">
  <form method="get" action="/scraped" class="grow" role="search">
    <input type="hidden" name="show" value="${esc(show)}"><input type="hidden" name="day" value="${esc(day)}">
    <label class="visually-hidden" for="postings-filter">Filter postings</label><input type="search" id="postings-filter" name="q" value="${esc(q)}" placeholder="Filter postings">
  </form>
  <nav class="chips" aria-label="When">${dayChips}</nav>
</div>
<nav class="chips toolbar" aria-label="Outcome">${outcomeChips}</nav>`
    + rowsCard(rows.map((r, i) => postingRow(r, i, names)).join(''), 'Nothing here for this filter.')
    + (more ? showOlder(url({ limit: max + STEP }), max, STEP, 'postings') : '');
}
