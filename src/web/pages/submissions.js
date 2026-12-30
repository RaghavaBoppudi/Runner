// Submissions: every RTR you were sent, in your columns: Date (the RTR), Name, Email, Phone Number, IP/Client (yours to
// fill in), Role, Location ("where the job is - where you told them you live"), License used, Status, and a link to the
// thread so you can check which licence you sent. Read from Gmail by src/gmail/submissions/; IP/Client and the phone
// number are saved by public/js/pages/submissions.js; a click anywhere else on a row opens that recruiter's page; /export/submissions.csv is the same sheet.
import { config } from '../../core/config.js';
import { gmailLink } from '../../gmail/client.js';
import { NAME_OF } from '../../gmail/submissions/license.js';
import { submissionRows } from '../../gmail/submissions/rows.js';
import { ROLE_NOT_NAMED } from '../../gmail/submissions/rtr.js';
import { submissionsStatus } from '../../gmail/submissions/scanner.js';
import { dataSheet } from '../components/data-sheet.js';
import { mailTools } from '../components/page-tools.js';
import { statusLine } from '../components/status-line.js';
import { tableFilter } from '../components/table-filter.js';
import { pageTitle, toolbar } from '../components/toolbar.js';
import { fmtN, shortWhen } from '../format.js';
import { EL, esc, onChange } from '../html.js';
import { recruiterHref } from './recruiter.js';

function summary(rows, fromRecruiters) {
  const s = submissionsStatus();
  const sent = rows.filter((r) => r.docs_at).length;
  const count = `${fmtN(rows.length)} RTR${rows.length === 1 ? '' : 's'}, ${fmtN(sent)} with your details or documents sent back`;
  if (config.mail.id !== 'gmail') return 'Submissions are read from Gmail, which isn\'t the mailbox Runner uses.';
  if (s.error) return `${count}. Reading your Gmail stopped: <span class="text-bad">${esc(s.error)}</span>`;
  if (s.running && s.caughtUpAt) return `${count}. Reading your Gmail now.`;
  const left = rows.filter((r) => !r.checked_at).length;
  const checking = left ? ` Checked ${fmtN(rows.length - left)} of ${fmtN(rows.length)} for what you sent back.` : '';
  if (!s.caughtUpAt) return `${count} so far. Reading your Gmail for the rest, sent mail included.${checking}`;
  if (left) return `${count}.${checking}`;
  const own = fromRecruiters.length ? ` ${fmtN(fromRecruiters.length)} from your own recruiters (your Cc list in Settings).` : '';
  return `${count}.${own} Last read ${esc(shortWhen(s.caughtUpAt))}.`;
}

/** "12/4/26", like the sheet. */
const sheetDate = (ts) => {
  const [y, m, d] = String(ts ?? '').slice(0, 10).split('-').map(Number);
  return y ? `${m}/${d}/${String(y).slice(2)}` : '';
};

/** "Tampa, FL - Florida": where the job is, then where you told them you live; '?' for a side nobody said (the CSV). */
const locationLine = (r) => (r.role_location_shown || r.told ? `${r.role_location_shown || '?'} - ${r.told || '?'}` : '');
const licence = (r) => (r.dl_state ? `${r.dl_state}${r.dl_city ? `, ${r.dl_city}` : ''}` : '');
const none = (text = '–') => `<span class="data-sheet__none">${esc(text)}</span>`;
const td = (value, cls = '') => `<td${cls ? ` class="${cls}"` : ''}>${value || none()}</td>`;

function row(r) {
  const name = `${esc(r.sender_name || r.sender.split('@')[0])}${r.via ? `<span class="data-sheet__sub">passed on by ${esc(r.via)}</span>` : ''}${r.recruiter ? '<span class="data-sheet__sub">your recruiter</span>' : ''}`;
  const role = `${r.role_shown === ROLE_NOT_NAMED ? none(ROLE_NOT_NAMED) : `<span class="data-sheet__strong">${esc(r.role_shown)}</span>`}${r.rtr_count > 1 ? `<span class="data-sheet__sub">${r.rtr_count} RTRs for this role</span>` : ''}`;
  const place = locationLine(r);
  const toldFrom = r.told_source && r.told_source !== 'email' ? `Where you live: from ${r.told_source}` : '';
  const dl = r.dl_state ? `<span title="${esc([licence(r), r.dl_file, r.dl_quote].filter(Boolean).join('\n'))}">${esc(NAME_OF[r.dl_state] ?? r.dl_state)}</span>` : '';
  const what = r.docs_message_id ? 'your reply with your documents' : 'the RTR';
  return `<tr data-href="${recruiterHref(r.sender)}">
  ${td(esc(sheetDate(r.last_at)), 'nowrap')}
  ${td(name)}
  ${td(`<a href="${recruiterHref(r.sender)}">${esc(r.sender)}</a>`)}
  <td class="data-sheet__input"><input type="text" inputmode="tel" aria-label="Phone number" placeholder="Add" size="14" maxlength="40" autocomplete="off" value="${esc(r.phone)}" data-phone-of="${esc(r.sender)}" data-read="${esc(r.phone_read)}" ${onChange('saveSubmissionPhone', EL)}>${r.phone ? `<span hidden>${esc(r.phone)} ${r.phone.replace(/\D/g, '')}</span>` : ''}</td>
  <td class="data-sheet__input"><input type="text" aria-label="IP / Client" placeholder="Add" size="10" maxlength="200" value="${esc(r.ip_client)}" ${onChange('saveSubmissionClient', r.id, EL)}></td>
  ${td(role)}
  ${td(place && `<span${toldFrom ? ` title="${esc(toldFrom)}"` : ''}>${esc(place)}</span>`)}
  ${td(dl, 'nowrap')}
  ${td(r.checked_at ? esc(r.status || 'RTR sent') : '<span class="data-sheet__none">Not checked yet</span>')}
  ${td(r.link_message_id ? `<a class="data-sheet__open" href="${esc(gmailLink(r.link_message_id))}" target="_blank" rel="noopener noreferrer" title="Opens ${what} in Gmail">Open</a>` : '', 'nowrap')}
</tr>`;
}

const HEAD = ['Date', 'Name', 'Email', 'Phone Number', 'IP/Client', 'Role', 'Location', 'License used', 'Status', 'Thread'];
const COLUMNS = [1, 1, 2, 1.5, 1, 1.5, 1, 1, 1, 1];   // of the page's twelve
const TIPS = { Date: 'When the RTR came', 'Phone Number': 'Type or correct a number: it is saved for this recruiter everywhere. Clear it to go back to the one Runner read.', Location: 'Where the job is - where you told them you live', 'License used': 'The state on the driver\'s licence you sent, read on this Mac. Hover a state for the lines it was read from.',
  Thread: 'Your reply with your documents in Gmail (the RTR, if you didn\'t reply)' };

export function submissionsPage() {
  const { rows, fromRecruiters } = submissionRows();
  const filter = tableFilter({ noun: 'submissions', table: 'submission-list', rows: rows.length });
  const exportLink = rows.length ? '<a class="btn" href="/export/submissions.csv" title="The same columns as this page, as a spreadsheet (CSV) you can paste into Google Sheets.">Export</a>' : '';
  return `${toolbar(pageTitle('Submissions'), statusLine() + filter + mailTools() + exportLink)}
<p class="page-summary" data-from-gmail>${summary(rows, fromRecruiters)}</p>
${rows.length ? dataSheet({ id: 'submission-list', head: HEAD.map((h) => (TIPS[h] ? [h, TIPS[h]] : h)), columns: COLUMNS, body: rows.map(row).join('') }) : '<p class="page-empty">No RTRs yet. They appear as Runner reads your Gmail.</p>'}`;
}

/** The spreadsheet: the page's columns, in its order. */
export function submissionsCsv() {
  const rows = submissionRows().rows.map((r) => ({
    Date: sheetDate(r.last_at), Name: r.sender_name ?? '', Email: r.sender, 'Phone Number': r.phone ?? '', 'IP/Client': r.ip_client ?? '',
    Role: r.role_shown, Location: locationLine(r), 'License used': licence(r), Status: r.checked_at ? r.status || 'RTR sent' : 'Not checked yet', Thread: gmailLink(r.link_message_id),
  }));
  return { columns: HEAD, rows };
}
