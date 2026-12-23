// Recruiters: everyone you've emailed or told where you live, or who is in your Gmail, and one recruiter's page with everything about them:
// where you told them you live, every email you sent, your status with them, the resume lock and the block switch.
// Behaviour: public/js/pages/recruiter.js.
import { config } from '../../core/config.js';
import { db } from '../../core/db.js';
import { lockFor, lockLabel } from '../../drafts/rules.js';
import { gmailLink } from '../../gmail/client.js';
import { auditStatus } from '../../gmail/recruiter-audit.js';
import { toldFor, toldHistory, toldPlaces } from '../../gmail/told/store.js';
import { blockedAddress } from '../../matching/filters.js';
import { listResumeFiles } from '../../matching/resume-library.js';
import { FREE_MAIL, parseVendor } from '../../recruiters/address.js';
import { typedPhoneFor } from '../../recruiters/phones.js';
import { VENDOR_STATUSES } from '../../recruiters/status.js';
import { cityState } from '../../text/place.js';
import { dataSheet, rescanButton } from '../components/data-sheet.js';
import { group, row } from '../components/settings-list.js';
import { cleanTitle, fmtN, mondayYmd, shortWhen, telHref } from '../format.js';
import { action, EL, esc, joinParts, plural } from '../html.js';
import { icon } from '../icons.js';
import { notFound } from '../layout.js';
import { recruiterDetail, recruiterDetails, recruiterRoster } from '../queries.js';

export const recruiterHref = (address) => `/recruiter/${encodeURIComponent(String(address).toLowerCase())}`;

/** One line on where the list comes from, and how far the Gmail audit has got. */
function auditSummary(total) {
  const audit = auditStatus();
  const count = `${fmtN(total)} ${total === 1 ? 'recruiter' : 'recruiters'}`;
  if (config.mail.id !== 'gmail') return `${count} you've emailed through Runner. Reading the rest of your mail needs Gmail.`;
  if (audit.error) return `${count}. Reading your Gmail stopped: <span class="text-bad">${esc(audit.error)}</span>`;
  if (audit.running && audit.caughtUpAt) return `${count}. Reading your Gmail now: reload in a minute to see what changed.`;
  if (!audit.caughtUpAt) return `${count} so far. Reading your Gmail for the rest: ${fmtN(audit.read)} emails read.`;
  return `${count} from Runner and every email in your Gmail. Last read ${esc(shortWhen(audit.caughtUpAt))}.`;
}

export function recruitersPage() {
  const { statuses, people } = recruiterRoster();
  const details = recruiterDetails(people);
  const told = toldPlaces();
  const filter = people.length > 6
    ? `<label class="search-pill">${icon('search')}<span class="visually-hidden">Filter recruiters</span><input type="search" placeholder="Filter" data-filter="#recruiter-list tbody > tr" autocomplete="off"></label>`
    : '';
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
  <div class="toolbar"><h1 class="page-title">Recruiters</h1>${filter}${rescanButton('/api/recruiters/rescan', 'Reads new emails now for recruiters and their phone numbers.')}${[...details.values()].some((d) => d.phone) ? '<a class="btn btn--small" href="/export/recruiters.csv" title="Name, email and phone of every recruiter with a phone number. Nothing else, never a location.">Export</a>' : ''}</div>
  <p class="page-head__summary">${auditSummary(people.length)}</p>
</header>
${rows ? dataSheet({ id: 'recruiter-list', head: ['Recruiter', 'Email', ['Location mentioned', 'Where you told them you live'], 'Phone'], body: rows })
    : '<p class="muted">No recruiters yet. They appear after your first send, or once Runner has read your Gmail.</p>'}`;
}

// ── One recruiter ───────────────────────────────────────────────────────────

const EMAIL_STATUS = { sent: '', sending: 'Sending', queued: 'Queued', draft: 'In Ready', held: 'Needs attention', failed: 'Send failed' };
const wentOut = (e) => e.status === 'sent' || e.status === 'sending';

function emailRow(e) {
  const href = wentOut(e) ? `/app/${e.id}` : `/queue?open=${e.id}`;
  return `<a class="list-row" href="${href}"><span class="list-row__title">${esc(cleanTitle(e.title ?? ''))}</span><span class="list-row__when">${esc(shortWhen(e.sent_at ?? e.updated_at))}</span>
<span class="list-row__meta">${esc(joinParts([cityState(e) || 'No location', e.resume_folder]))}</span><span class="list-row__status">${esc(EMAIL_STATUS[e.status] ?? e.status)}</span></a>`;
}

function toldRow(t) {
  const link = t.source === 'gmail' && !String(t.message_id).startsWith('nomid:') ? gmailLink(t.message_id) : '';
  const detail = joinParts([shortWhen(t.said_at), t.source === 'manual' ? 'typed by you' : t.quote ? `“${t.quote}”` : ''].map((p) => p && esc(p)));
  return row({ label: esc(t.place), detail,
    control: link ? `<a class="btn btn--small btn--ghost" href="${esc(link)}" target="_blank" rel="noopener noreferrer" title="Opens the email in Gmail">Open Email</a>` : '' });
}

// A free-mail domain is people, not a company: a lock there covers one address, never "everyone at gmail.com".
const lockForm = (vendor, address) => {
  const scope = `${FREE_MAIL.has(vendor.domain) ? '' : `<option value="domain">Everyone at ${esc(vendor.domain)}</option>`}<option value="local">Only ${esc(address)}</option>`;
  return `<div class="setting setting--wrap" id="recruiter-lock" data-domain="${esc(vendor.domain)}" data-local="${esc(vendor.local)}">
  <span class="select"><select name="resume_folder" aria-label="Resume">${listResumeFiles().map((f) => `<option value="${esc(f.folder)}">${esc(f.name)}</option>`).join('')}</select></span>
  <span class="select"><select name="scope" aria-label="Who the lock covers">${scope}</select></span>
  <input type="text" name="reason" class="grow" placeholder="Reason" aria-label="Reason">
  <button type="button" class="btn btn--small" ${action('lockRecruiter', EL)}>Lock</button>
</div>`;
};

export function recruiterPage(rawAddress) {
  const address = String(rawAddress ?? '').trim().toLowerCase();
  const vendor = parseVendor(address);
  if (!vendor) return notFound(`“${esc(rawAddress)}” isn't an email address.`);
  const { name, phone } = recruiterDetail(address);
  const typedPhone = typedPhoneFor(address);
  const company = db.prepare(`SELECT company FROM jobs WHERE lower(recruiter_email) = ? AND coalesce(company, '') != '' ORDER BY id DESC LIMIT 1`).get(address)?.company ?? '';
  const status = db.prepare(`SELECT * FROM vendor_status WHERE address = ?`).get(address);
  const lock = lockFor(address);
  const block = blockedAddress(address);
  const emails = db.prepare(`
    SELECT a.id, a.status, a.subject, a.sent_at, a.updated_at, a.resume_folder, a.match_score, j.title, j.location_jd, j.location_listed, j.jd_text
    FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE lower(a.to_email) = ? AND a.status IN ('sent','sending','queued','draft','held','failed')
    ORDER BY coalesce(a.sent_at, a.updated_at) DESC`).all(address);
  const sent = emails.filter(wentOut);
  const waiting = emails.filter((e) => !wentOut(e));
  const history = toldHistory(address);
  const current = toldFor(address);
  const cities = [...new Set(history.map((h) => h.place))];
  const monday = mondayYmd();
  const inGmail = db.prepare(`SELECT * FROM recruiter_contacts WHERE address = ?`).get(address);

  const facts = [
    `${sent.length} sent by Runner`,
    sent[0] && `Last ${esc(shortWhen(sent[0].sent_at ?? sent[0].updated_at))}`,
    `${sent.filter((e) => (e.sent_at ?? '') >= monday).length} this week`,
    inGmail && `In Gmail: ${joinParts([inGmail.received && `${fmtN(inGmail.received)} from them`, inGmail.sent && `${fmtN(inGmail.sent)} from you`])}, since ${esc(shortWhen(inGmail.first_at))}`,
    cities.length && `Location mentioned: ${esc(cities.join(', '))}`,
    status && esc(VENDOR_STATUSES[status.status]),
    lock && `Locked to ${esc(lock.resume_folder)}`,
  ].filter(Boolean).map((f) => `<span>${f}</span>`).join('') + (block ? '<span class="text-bad">Blocked</span>' : '');
  const statusOptions = `<option value="">No status</option>${Object.entries(VENDOR_STATUSES).map(([k, t]) => `<option value="${k}"${status?.status === k ? ' selected' : ''}>${t}</option>`).join('')}`;

  return `<div class="recruiter" data-address="${esc(address)}">
<header class="recruiter__head">
  <h1 class="page-title">${esc(name || address)}</h1>
  <p class="lede">${joinParts([name && esc(address), esc(company), phone && `<a href="${telHref(phone)}">${esc(phone)}</a>`]) || '&nbsp;'}</p>
  <div class="facts">${facts}</div>
</header>
<div class="stack">
${group({ title: 'Phone number',
    body: row({ label: phone ? `<a href="${telHref(phone)}">${esc(phone)}</a>` : '<span class="muted">None found.</span>',
      detail: typedPhone ? 'Typed by you. Clear the box and save to go back to the one Runner found, if any.' : `${phone ? 'Read from their emails or postings. ' : ''}One you type here shows everywhere for this recruiter.`,
      control: `<label class="visually-hidden" for="recruiter-phone">Phone number</label><input type="text" inputmode="tel" id="recruiter-phone" class="input--city" value="${esc(typedPhone)}" placeholder="(212) 555-0123" autocomplete="off">`
        + `<button type="button" class="btn btn--small" ${action('saveRecruiterPhone', EL)}>Save</button>` }) })}
${group({ title: 'Location mentioned', aside: history.length ? plural(history.length, 'time') : '',
    body: (history.map(toldRow).join('') || row({ label: '<span class="muted">Not found in your sent Gmail.</span>' }))
      + row({ label: 'Mentioned somewhere else?', detail: 'On a call or WhatsApp. This beats Gmail until you clear it.',
        control: `<label class="visually-hidden" for="recruiter-told">City you mentioned</label><input type="text" id="recruiter-told" class="input--city" value="${esc(current?.source === 'manual' ? current.place : '')}" placeholder="City, ST" autocomplete="off">`
          + `<button type="button" class="btn btn--small" ${action('saveRecruiterTold', EL)}>Save</button>` }) })}
${group({ title: 'Emails you sent', aside: sent.length,
    body: `${waiting.length ? `<div class="list-rows">${waiting.map(emailRow).join('')}</div>` : ''}<div class="list-rows">${sent.map(emailRow).join('') || '<div class="empty-state empty-state--small">Nothing sent to them yet.</div>'}</div>` })}
${group({ title: 'Status',
    body: `<div class="setting setting--wrap">
  <span class="select"><select id="recruiter-status" aria-label="Status">${statusOptions}</select></span>
  <input type="text" id="recruiter-date" class="input--date" value="${esc(status?.on_date ?? '')}" placeholder="YYYY-MM-DD" inputmode="numeric" maxlength="10" autocomplete="off" aria-label="Date">
  <input type="text" id="recruiter-note" class="grow" value="${esc(status?.note ?? '')}" placeholder="Note" aria-label="Note">
  <button type="button" class="btn btn--small" ${action('saveRecruiterStatus', EL)}>Save</button>
</div>` })}
${group({ title: 'Resume lock',
    body: lock ? row({ lead: icon('lock'), label: esc(lockLabel(lock)), detail: `${esc(lock.resume_folder)}${lock.reason ? ` · ${esc(lock.reason)}` : ''}`,
      control: `<button type="button" class="btn btn--small" ${action('post', `/api/locks/${lock.id}/delete`, {}, EL, 'Remove this lock?')}>Remove</button>` })
      : lockForm(vendor, address) })}
${group({ title: 'Block',
    body: row({ label: block ? `Blocked (“${esc(block)}”)` : 'Never email them again', detail: block ? 'Unblock in Settings → Blocked.' : 'Their unsent emails are skipped too.',
      control: block ? '' : `<button type="button" class="btn btn--small btn--danger" ${action('blockRecruiter', address, EL)}>Block…</button>` }) })}
</div>
</div>`;
}

