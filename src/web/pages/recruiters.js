// Recruiters: everyone you've emailed or told where you live, or who is in your Gmail. A row opens that recruiter's page
// (recruiter.js).
import { config } from '../../core/config.js';
import { auditStatus } from '../../gmail/recruiter-audit.js';
import { toldPlaces } from '../../gmail/told/store.js';
import { VENDOR_STATUSES } from '../../recruiters/status.js';
import { dataSheet } from '../components/data-sheet.js';
import { mailTools } from '../components/page-tools.js';
import { statusLine } from '../components/status-line.js';
import { tableFilter } from '../components/table-filter.js';
import { fmtN, shortWhen, telHref } from '../format.js';
import { esc } from '../html.js';
import { recruiterDetails, recruiterRoster } from '../queries.js';
import { recruiterHref } from './recruiter.js';

/** One line on where the list comes from, and how far the Gmail audit has got. */
function auditSummary(total) {
  const audit = auditStatus();
  const count = `${fmtN(total)} recruiter${total === 1 ? '' : 's'}`;
  if (config.mail.id !== 'gmail') return `${count} you've emailed through Runner. Reading the rest of your mail needs Gmail.`;
  if (audit.error) return `${count}. Reading your Gmail stopped: <span class="text-bad">${esc(audit.error)}</span>`;
  if (audit.running && audit.caughtUpAt) return `${count}. Reading your Gmail now.`;
  if (!audit.caughtUpAt) return `${count} so far. Reading your Gmail for the rest: ${fmtN(audit.read)} emails read.`;
  return `${count} from Runner and every email in your Gmail. Last read ${esc(shortWhen(audit.caughtUpAt))}.`;
}

export function recruitersPage() {
  const { statuses, people } = recruiterRoster();
  const details = recruiterDetails(people);
  const told = toldPlaces();
  const filter = tableFilter({ noun: 'recruiters', table: 'recruiter-list', rows: people.length });
  const rows = people.map((addr) => {
    const status = statuses.get(addr);
    const places = told.get(addr) ?? [];
    const { name, phone } = details.get(addr);
    return `<tr data-href="${recruiterHref(addr)}">
  <td class="rec-col--name"><a class="data-sheet__strong" href="${recruiterHref(addr)}">${esc(name || addr.split('@')[0])}</a>${status ? `<span class="data-sheet__sub">${esc(VENDOR_STATUSES[status.status])}</span>` : ''}</td>
  <td class="rec-col--email"><a href="${recruiterHref(addr)}">${esc(addr)}</a></td>
  <td class="rec-col--places">${places.length ? places.map(esc).join('<br>') : '<span class="data-sheet__none">–</span>'}</td>
  <td class="nowrap">${phone ? `<a href="${telHref(phone)}">${esc(phone)}</a><span hidden>${phone.replace(/\D/g, '')}</span>` : '<span class="data-sheet__none">–</span>'}</td>
</tr>`;
  }).join('');
  return `<header class="page-head">
  <div class="toolbar"><h1 class="page-title">Recruiters</h1>${statusLine()}${filter}${mailTools()}${[...details.values()].some((d) => d.phone) ? '<a class="btn btn--small" href="/export/recruiters.csv" title="Name, email and phone of every recruiter with a phone number. Nothing else, never a location.">Export</a>' : ''}</div>
  <p class="page-head__summary" data-from-gmail>${auditSummary(people.length)}</p>
</header>
${rows ? dataSheet({ id: 'recruiter-list', head: ['Recruiter', 'Email', ['Location mentioned', 'Where you told them you live'], 'Phone'], body: rows })
    : '<p class="muted">No recruiters yet. They appear after your first send, or once Runner has read your Gmail.</p>'}`;
}
