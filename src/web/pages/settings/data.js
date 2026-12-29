// Settings → Data: the records Runner keeps (Log, Postings, Sent history) and CSV exports.
import { existsSync, statSync } from 'node:fs';
import { DB_PATH } from '../../../core/db.js';
import { HISTORY_PATH } from '../../../mail/history.js';
import { footnote, group, row } from '../../components/settings-list.js';
import { fmtN, ymd } from '../../format.js';
import { plural } from '../../html.js';
import { count } from '../../queries.js';
import { smallLink } from './controls.js';

const EXPORTS = [['applications', 'Emails'], ['jobs', 'Postings'], ['events', 'Log'], ['locks', 'Locks'], ['vendors', 'Recruiter statuses'], ['recruiters', 'Recruiter phones']];

function databaseSize() {
  try { return `${fmtN(Math.round(statSync(DB_PATH).size / 1e6))} MB`; } catch { return 'size unknown'; }
}

function records() {
  const errors = count(`SELECT COUNT(*) n FROM events WHERE level = 'error' AND ts >= datetime('now','localtime','-1 day')`);
  const read = count(`SELECT COUNT(*) n FROM jobs WHERE scraped_at >= ? AND source IS NOT 'manual'`, ymd(new Date()));
  return group({
    title: 'Records',
    body: row({ label: 'Log', ok: errors ? null : true, detail: errors ? `${plural(errors, 'error')} in the last 24 hours.` : 'No errors in the last 24 hours.', control: smallLink('Open', errors ? '/logs?level=error' : '/logs') })
      + row({ label: 'Postings', detail: `Every job Runner read, and why it was drafted or skipped. ${fmtN(read)} today.`, control: smallLink('Open', '/scraped') })
      + row({ label: 'Sent history', detail: existsSync(HISTORY_PATH) ? 'A text copy of every email sent (Sent_History.md).' : 'Starts with your first email.', control: smallLink('Open', '/history') }),
  });
}

const exports = () => group({
  title: 'Export as CSV',
  body: `<div class="chips settings-exports">${EXPORTS.map(([file, label]) => `<a href="/export/${file}.csv">${label}</a>`).join('')}</div>`
    + footnote(`Database: ${databaseSize()}, ${fmtN(count('SELECT COUNT(*) n FROM jobs'))} postings, ${fmtN(count('SELECT COUNT(*) n FROM applications'))} emails.`),
});

export const dataPane = () => records() + exports();
