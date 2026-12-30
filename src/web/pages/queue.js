// Queue (titled Drafts): one email at a time in the middle of the screen. The full list lives in a drawer (All drafts),
// in four groups: New (posted in the last few minutes), Needs attention (held or failed), Ready, and Queued in sending
// order. ‹ › step through it without opening it. Behaviour: public/js/pages/queue.js.
import { config } from '../../core/config.js';
import { db, getApp, getJob } from '../../core/db.js';
import { shownDraftsSql } from '../../core/listing-window.js';
import { repostedAs } from '../../drafts/open-reposts.js';
import { isOpen } from '../../drafts/status.js';
import { isPriority, queuedInOrder } from '../../mail/queue.js';
import { libraryNames, liveRanking, rankingOf } from '../../matching/ranking.js';
import { isUploadId } from '../../matching/uploads.js';
import { draftView, queuedView } from '../components/draft.js';
import { postingTools } from '../components/page-tools.js';
import { statusLine } from '../components/status-line.js';
import { pageTitle, toolbar } from '../components/toolbar.js';
import { age, cleanTitle, listedAt } from '../format.js';
import { action, EL, esc, swapLabel } from '../html.js';
import { icon } from '../icons.js';

const LIST_LIMIT = 250;   // drafts rendered per group; the rest are counted and found by filtering

const bestScore = (r) => r.best_match_score ?? r.match_score ?? -1;
const byMatch = (a, b) => bestScore(b) - bestScore(a) || b.job_id - a.job_id;
const byNewest = (a, b) => listedAt(b) - listedAt(a) || b.id - a.id;
const isHot = (r) => r.status === 'draft' && r.source !== 'manual' && isPriority(r);

// Each draft's best-scoring resume, kept per draft: ranking_json holds every resume's matched and missing skills, so
// parsing it for every draft on every draw (and every 8 s while the Queue polls) was most of the cost of the list. An
// entry is reused while the draft's updated_at and the ranking's length are unchanged (updateApp always moves
// updated_at), so a re-match is picked up on the next draw.
const bestCache = new Map();   // application id → { stamp, best }
const RANKING_OF = db.prepare(`SELECT ranking_json FROM applications WHERE id = ?`);
function bestOf(row, names) {
  const stamp = `${row.updated_at}|${row.ranking_length}|${[...names].join('/')}`;   // a deleted resume invalidates it
  const hit = bestCache.get(row.id);
  if (hit?.stamp === stamp) return hit.best;
  const best = liveRanking(rankingOf(RANKING_OF.get(row.id) ?? {}), names)
    .reduce((top, c) => (Number.isFinite(c.score) && (!top || c.score > top.score) ? c : top), null);
  bestCache.set(row.id, { stamp, best });
  return best;
}

/**
 * Every draft waiting on you (Ready, Needs attention), newest posting first; with after, only drafts newer than it.
 * Recent listings only hides Ready drafts for postings older than its window (pasted, held and failed ones always show).
 */
function queueRows({ after = 0 } = {}) {
  const shown = shownDraftsSql();
  const names = libraryNames();
  const rows = db.prepare(`
    SELECT a.id, a.job_id, a.status, a.resume_folder, a.match_score, a.to_email, a.created_at, a.updated_at, a.hold_kind,
           octet_length(a.ranking_json) ranking_length, j.title, j.company, j.recruiter_name, j.posted_utc, j.scraped_at, j.source
    FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE a.status IN ('draft','held','failed') AND a.id > ? AND ${shown.sql} ORDER BY a.job_id DESC`).all(after, ...shown.params).map((row) => {
    const best = bestOf(row, names);
    const resume_gone = !isUploadId(row.resume_folder) && !names.has(row.resume_folder);   // deleted from the folder since
    return { ...row, resume_gone, best_match_score: best?.score ?? row.match_score, best_resume_folder: best?.folder ?? row.resume_folder };
  });
  if (!after && bestCache.size > rows.length * 2) {   // drafts that left the Queue
    const open = new Set(rows.map((r) => r.id));
    for (const id of bestCache.keys()) if (!open.has(id)) bestCache.delete(id);
  }
  return rows;
}

/** One row in the drafts list. kind: hot | attention | ready | queued. */
function listItem(r, kind) {
  const who = r.company || r.recruiter_name || r.to_email;
  const searchText = `${r.title} ${r.company ?? ''} ${r.recruiter_name ?? ''} ${r.to_email} ${r.resume_folder} #${r.job_id}${r.source === 'manual' ? ' manual' : ''}`.toLowerCase();
  const tag = r.status === 'held' ? '<span class="tag tag--bad">Held</span> '
    : r.status === 'failed' ? '<span class="tag tag--bad">Failed</span> '
      : r.source === 'manual' ? '<span class="tag">Manual</span> ' : '';
  const queued = kind === 'queued';
  const match = queued ? null : r.best_match_score ?? r.match_score;
  const tip = queued ? `To ${r.to_email} with ${r.resume_folder}`
    : r.resume_gone ? `Best: ${r.best_resume_folder} · selected: ${r.resume_folder} (deleted from your resume folder: Re-match or pick another)`
    : r.best_resume_folder && r.best_resume_folder !== r.resume_folder ? `Best: ${r.best_resume_folder} · selected: ${r.resume_folder} (${r.match_score ?? '?'}%)`
      : `Resume: ${r.resume_folder}`;
  return `<div class="draft-item" role="option" aria-selected="false" tabindex="0" data-id="${r.id}" data-kind="${kind}"
  data-posted="${r.posted_utc ? Date.parse(r.posted_utc) || 0 : 0}" data-listed="${listedAt(r)}" data-match="${match ?? ''}" data-search="${esc(searchText)}" title="${esc(`${r.title}\n${tip}`)}">
  ${queued ? '' : '<input type="checkbox" class="draft-item__check" tabindex="-1" aria-label="Select">'}
  <span class="draft-item__title">${esc(cleanTitle(r.title))}</span>
  <span class="draft-item__score">${queued ? `#${r.pos}` : `${match ?? '–'}%`}</span>
  <span class="draft-item__meta">${tag}${esc(who)} · ${age(r)}</span>
</div>`;
}

/** Drafts newer than `after`, for the list to add in place. replaces: older drafts of the same job (reposts). */
export function freshItems(after) {
  const replaced = db.prepare(`SELECT id FROM applications WHERE status = 'skipped' AND error = ?`);
  return queueRows({ after }).filter((r) => r.status === 'draft').reverse().slice(-50).map((r) => {
    const kind = isHot(r) ? 'hot' : 'ready';
    return { id: r.id, kind, title: cleanTitle(r.title ?? ''), html: listItem(r, kind), replaces: replaced.all(repostedAs(r.job_id)).map((x) => x.id) };
  });
}

/** The card for one email in the Queue, or '' when it is no longer there. */
function queueCard(app) {
  if (!app) return '';
  if (isOpen(app.status)) return draftView(app, getJob(app.job_id));
  if (app.status === 'queued') return queuedView(app, getJob(app.job_id));
  return '';
}

const EMPTY = '<div class="empty-state"><h2>All caught up</h2><p>Nothing waiting. Paste a job description anywhere to add one.</p></div>';

/** Every group of the list, in its order. */
function draftGroups() {
  const rows = queueRows();
  return [
    { kind: 'hot', label: `New · last ${config.priorityWindowMinutes} min`, list: rows.filter(isHot).sort(byMatch), always: true },
    { kind: 'attention', label: 'Needs attention', list: rows.filter((r) => r.status !== 'draft').sort(byMatch) },
    { kind: 'ready', label: 'Ready', list: rows.filter((r) => r.status === 'draft' && !isHot(r)).sort(byNewest), always: true },
    { kind: 'queued', label: 'Queued · in sending order', list: queuedInOrder().map((r, i) => ({ ...r, pos: i + 1 })) },
  ];
}

/** The drafts listed, in the order you step through them. */
const inOrder = (groups) => groups.flatMap((g) => g.list.slice(0, LIST_LIMIT));

/** The next draft waiting on you, for Home: { title, match }, or null. */
export function nextDraft() {
  const [first] = inOrder(draftGroups().filter((g) => g.kind !== 'queued'));
  return first ? { title: cleanTitle(first.title), match: first.best_match_score ?? first.match_score } : null;
}

export function queuePage({ open = 0 } = {}) {
  const groups = draftGroups();

  // The email that opens first (?open=id, else the top of the list) is drawn into the page, with its place in the list,
  // so the first paint is complete: nothing is fetched and dropped in afterwards.
  const order = inOrder(groups);
  const first = getApp(open || order[0]?.id);
  const card = queueCard(first);
  const at = order.findIndex((r) => r.id === first?.id);
  const position = !order.length ? '' : at >= 0 ? `${at + 1} of ${order.length}` : `${order.length} waiting`;

  const group = ({ kind, label, list, always }) => {
    if (!list.length && !always) return '';
    const hidden = kind === 'hot' && !list.length ? ' hidden' : '';
    const more = list.length > LIST_LIMIT ? `<p class="draft-list__more">Newest ${LIST_LIMIT} of ${list.length}. Filter to find older ones.</p>` : '';
    return `<div class="draft-list__group" role="presentation" data-kind="${kind}"${hidden}>${label} <span class="draft-list__count">${list.length}</span></div>`
      + list.slice(0, LIST_LIMIT).map((r) => listItem(r, kind)).join('') + more;
  };

  return `<div class="queue">
  ${toolbar(pageTitle('Drafts'), `${statusLine()}${postingTools()}
    <button type="button" class="btn btn--icon" data-move="-1" aria-label="Previous draft" title="Previous draft"${at <= 0 ? ' disabled' : ''}>${icon('left')}</button>
    <span class="queue__position" id="queue-position">${position}</span>
    <button type="button" class="btn btn--icon" data-move="1" aria-label="Next draft" title="Next draft"${at < 0 || at >= order.length - 1 ? ' disabled' : ''}>${icon('right')}</button>
    <button type="button" class="btn" data-drawer-toggle aria-expanded="false" aria-controls="queue-drawer">${icon('list')}<span>All drafts</span></button>`)}
  <div class="queue__stage" id="queue-stage" aria-live="polite">${card || (order.length ? '' : EMPTY)}</div>
</div>
<div class="scrim" data-drawer-close></div>
<aside class="drawer" id="queue-drawer" aria-label="All drafts" inert>
  <div class="drawer__head"><h2>All drafts</h2><span class="spacer"></span>
    <button type="button" class="btn btn--icon" data-drawer-close aria-label="Close the list" title="Close (Esc)">${icon('close')}</button></div>
  <div class="drawer__bar">
    <input id="draft-filter" type="search" placeholder="Filter" aria-label="Filter the drafts" aria-keyshortcuts="/">
    <button type="button" class="btn btn--small" ${action('toggleSelect', EL)}>${swapLabel('Select', 'Cancel')}</button>
  </div>
  <div class="drawer__bar" id="bulk-bar" hidden><span><b id="bulk-count">0</b> selected</span><span class="spacer"></span>
    <button type="button" class="btn btn--small" ${action('selectAllShown', true)}>All</button>
    <button type="button" class="btn btn--small" ${action('bulk', 'rematch', EL)}>${swapLabel('Re-match', 'Re-matching…')}</button>
    <button type="button" class="btn btn--small btn--danger" ${action('bulk', 'skip', EL)}>${swapLabel('Skip', 'Skipping…')}</button>
  </div>
  <div class="draft-list" id="draft-list" role="listbox" aria-label="Drafts" data-priority-ms="${config.priorityWindowMinutes * 60_000}">${groups.map(group).join('')}</div>
  <div class="drawer__foot">
    <button type="button" class="btn btn--small" data-refresh ${action('refreshAll', EL)} title="Check nvoids and Dice for new postings">${icon('refresh')}${swapLabel('Refresh', 'Refreshing…')}</button>
    <span class="muted js-refresh-status" role="status"></span>
  </div>
</aside>`;
}
