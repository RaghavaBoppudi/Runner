// Log: every event Runner recorded, newest first. All / Warnings / Errors filter in place without adding history
// entries (public/js/pages/logs.js), so Back leaves the Log instead of stepping through each tab.
import { db } from '../../core/db.js';
import { eventRow, pageAnchor, pageSize, rowsCard, showOlder, titleBar, trimToPage } from '../components/lists.js';

const STEP = 300;
const LEVELS = [['', 'All'], ['warn', 'Warnings'], ['error', 'Errors']];
const levelOf = (level) => (level === 'warn' || level === 'error' ? level : '');

/** The rows and the Show Older link, swapped together when the level changes. */
export function logEntries({ limit = 0, level = '' } = {}) {
  const max = pageSize(limit, STEP, 6000);
  const lvl = levelOf(level);
  const rows = lvl
    ? db.prepare(`SELECT * FROM events WHERE level = ? ORDER BY id DESC LIMIT ?`).all(lvl, max + 1)
    : db.prepare(`SELECT * FROM events ORDER BY id DESC LIMIT ?`).all(max + 1);
  const more = trimToPage(rows, max);
  const empty = lvl ? `No ${lvl === 'error' ? 'errors' : 'warnings'} logged.` : 'Nothing logged yet.';
  return rowsCard(rows.map((e, i) => eventRow(e, pageAnchor(i, STEP))).join(''), empty, { id: 'log-rows' })
    + (more ? showOlder(`/logs?limit=${max + STEP}${lvl ? `&level=${lvl}` : ''}`, max, STEP, 'entries') : '');
}

export function logsPage({ limit = 0, level = '' } = {}) {
  const lvl = levelOf(level);
  const tabs = LEVELS.map(([value, label]) => `<a href="/logs${value ? `?level=${value}` : ''}"${value === lvl ? ' aria-current="true"' : ''}>${label}</a>`).join('');
  return titleBar('Log', '<label class="visually-hidden" for="log-filter">Filter the entries shown</label><input type="search" id="log-filter" class="grow" placeholder="Filter the entries shown" data-filter="#log-rows > .setting"><a class="btn btn--small" href="/export/events.csv">Export</a>')
    + `<nav class="chips log-levels" aria-label="Level">${tabs}</nav>`
    + `<div id="log-entries">${logEntries({ limit, level })}</div>`;
}
