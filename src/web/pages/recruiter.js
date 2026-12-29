// One recruiter: where you told them you live, every email you sent, your status with them, the resume lock and the
// block switch. Behaviour: public/js/pages/recruiter.js.
import { db } from '../../core/db.js';
import { inQueue } from '../../drafts/status.js';
import { gmailLink } from '../../gmail/client.js';
import { toldFor, toldHistory } from '../../gmail/told/store.js';
import { cleanAddress, FREE_MAIL, parseVendor } from '../../recruiters/address.js';
import { blockedAddress } from '../../recruiters/blocklist.js';
import { lockFor } from '../../recruiters/locks.js';
import { typedPhoneFor } from '../../recruiters/phones.js';
import { VENDOR_STATUSES } from '../../recruiters/status.js';
import { cityState } from '../../text/place.js';
import { libraryOptions, lockRow } from '../components/resume-lock.js';
import { group, row } from '../components/settings-list.js';
import { cleanTitle, fmtN, mondayYmd, shortWhen, telHref } from '../format.js';
import { action, EL, esc, joinParts, plural } from '../html.js';
import { notFound } from '../layout.js';
import { recruiterDetail } from '../queries.js';

export const recruiterHref = (address) => `/recruiter/${encodeURIComponent(String(address).toLowerCase())}`;

const saveButton = (run) => `<button type="button" class="btn btn--small" ${action(run, EL)}>Save</button>`;
const phoneLink = (phone) => `<a href="${telHref(phone)}">${esc(phone)}</a>`;

// ── The top: who they are, and the facts in one line ────────────────────────

function head({ address, name, phone, sent, history, status, lock, block }) {
  const company = db.prepare(`SELECT company FROM jobs WHERE lower(recruiter_email) = ? AND coalesce(company, '') != '' ORDER BY id DESC LIMIT 1`).get(address)?.company ?? '';
  const inGmail = db.prepare(`SELECT * FROM recruiter_contacts WHERE address = ?`).get(address);
  const cities = [...new Set(history.map((h) => h.place))];
  const monday = mondayYmd();
  const facts = [
    `${sent.length} sent by Runner`,
    sent[0] && `Last ${esc(shortWhen(sent[0].sent_at ?? sent[0].updated_at))}`,
    `${sent.filter((e) => (e.sent_at ?? '') >= monday).length} this week`,
    inGmail && `In Gmail: ${joinParts([inGmail.received && `${fmtN(inGmail.received)} from them`, inGmail.sent && `${fmtN(inGmail.sent)} from you`])}, since ${esc(shortWhen(inGmail.first_at))}`,
    cities.length && `Location mentioned: ${esc(cities.join(', '))}`,
    status && esc(VENDOR_STATUSES[status.status]),
    lock && `Locked to ${esc(lock.resume_folder)}`,
  ].filter(Boolean).map((f) => `<span>${f}</span>`).join('') + (block ? '<span class="text-bad">Blocked</span>' : '');
  return `<header class="recruiter__head">
  <h1 class="page-title">${esc(name || address)}</h1>
  <p class="lede">${joinParts([name && esc(address), esc(company), phone && phoneLink(phone)]) || '&nbsp;'}</p>
  <div class="facts">${facts}</div>
</header>`;
}

// ── The groups under it ─────────────────────────────────────────────────────

function phoneGroup(address, phone) {
  const typed = typedPhoneFor(address);
  return group({
    title: 'Phone number',
    body: row({
      label: phone ? phoneLink(phone) : '<span class="muted">None found.</span>',
      detail: typed ? 'Typed by you. Clear the box and save to go back to the one Runner found, if any.' : `${phone ? 'Read from their emails or postings. ' : ''}One you type here shows everywhere for this recruiter.`,
      control: `<label class="visually-hidden" for="recruiter-phone">Phone number</label><input type="text" inputmode="tel" id="recruiter-phone" class="input--city" value="${esc(typed)}" placeholder="(212) 555-0123" autocomplete="off">${saveButton('saveRecruiterPhone')}`,
    }),
  });
}

function toldRow(t) {
  const link = t.source === 'gmail' && !String(t.message_id).startsWith('nomid:') ? gmailLink(t.message_id) : '';
  const detail = joinParts([shortWhen(t.said_at), t.source === 'manual' ? 'typed by you' : t.quote ? `“${t.quote}”` : ''].map((p) => p && esc(p)));
  return row({ label: esc(t.place), detail,
    control: link ? `<a class="btn btn--small btn--ghost" href="${esc(link)}" target="_blank" rel="noopener noreferrer" title="Opens the email in Gmail">Open Email</a>` : '' });
}

function toldGroup(address, history) {
  const current = toldFor(address);
  return group({
    title: 'Location mentioned', aside: history.length ? plural(history.length, 'time') : '',
    body: (history.map(toldRow).join('') || row({ label: '<span class="muted">Not found in your sent Gmail.</span>' }))
      + row({ label: 'Mentioned somewhere else?', detail: 'On a call or WhatsApp. This beats Gmail until you clear it.',
        control: `<label class="visually-hidden" for="recruiter-told">City you mentioned</label><input type="text" id="recruiter-told" class="input--city" value="${esc(current?.source === 'manual' ? current.place : '')}" placeholder="City, ST" autocomplete="off">${saveButton('saveRecruiterTold')}` }),
  });
}

const EMAIL_STATUS = { sent: '', sending: 'Sending', queued: 'Queued', draft: 'In Ready', held: 'Needs attention', failed: 'Send failed' };

function emailRow(e) {
  const href = inQueue(e.status) ? `/queue?open=${e.id}` : `/app/${e.id}`;
  return `<a class="list-row" href="${href}"><span class="list-row__title">${esc(cleanTitle(e.title ?? ''))}</span><span class="list-row__when">${esc(shortWhen(e.sent_at ?? e.updated_at))}</span>
<span class="list-row__meta">${esc(joinParts([cityState(e) || 'No location', e.resume_folder]))}</span><span class="list-row__status">${esc(EMAIL_STATUS[e.status] ?? e.status)}</span></a>`;
}

const emailsGroup = (sent, waiting) => group({
  title: 'Emails you sent', aside: sent.length,
  body: `${waiting.length ? `<div class="list-rows">${waiting.map(emailRow).join('')}</div>` : ''}<div class="list-rows">${sent.map(emailRow).join('') || '<div class="empty-state empty-state--small">Nothing sent to them yet.</div>'}</div>`,
});

function statusGroup(status) {
  const options = `<option value="">No status</option>${Object.entries(VENDOR_STATUSES).map(([k, t]) => `<option value="${k}"${status?.status === k ? ' selected' : ''}>${t}</option>`).join('')}`;
  return group({
    title: 'Status',
    body: `<div class="setting setting--wrap">
  <span class="select"><select id="recruiter-status" aria-label="Status">${options}</select></span>
  <input type="text" id="recruiter-date" class="input--date" value="${esc(status?.on_date ?? '')}" placeholder="YYYY-MM-DD" inputmode="numeric" maxlength="10" autocomplete="off" aria-label="Date">
  <input type="text" id="recruiter-note" class="grow" value="${esc(status?.note ?? '')}" placeholder="Note" aria-label="Note">
  ${saveButton('saveRecruiterStatus')}
</div>`,
  });
}

function lockForm(address) {
  const vendor = parseVendor(address);
  // A free-mail domain is people, not a company: a lock there covers one address, never "everyone at gmail.com".
  const scope = `${FREE_MAIL.has(vendor.domain) ? '' : `<option value="domain">Everyone at ${esc(vendor.domain)}</option>`}<option value="local">Only ${esc(address)}</option>`;
  return `<div class="setting setting--wrap" id="recruiter-lock" data-domain="${esc(vendor.domain)}" data-local="${esc(vendor.local)}">
  <span class="select"><select name="resume_folder" aria-label="Resume">${libraryOptions()}</select></span>
  <span class="select"><select name="scope" aria-label="Who the lock covers">${scope}</select></span>
  <input type="text" name="reason" class="grow" placeholder="Reason" aria-label="Reason">
  <button type="button" class="btn btn--small" ${action('lockRecruiter', EL)}>Lock</button>
</div>`;
}

const lockGroup = (address, lock) => group({ title: 'Resume lock', body: lock ? lockRow(lock) : lockForm(address) });

const blockGroup = (address, block) => group({
  title: 'Block',
  body: row({ label: block ? `Blocked (“${esc(block)}”)` : 'Never email them again', detail: block ? 'Unblock in Settings → Blocked.' : 'Their unsent emails are skipped too.',
    control: block ? '' : `<button type="button" class="btn btn--small btn--danger" ${action('blockRecruiter', address, EL)}>Block…</button>` }),
});

export function recruiterPage(rawAddress) {
  const address = cleanAddress(rawAddress);
  if (!parseVendor(address)) return notFound(`“${esc(rawAddress)}” isn't an email address.`);
  const { name, phone } = recruiterDetail(address);
  const status = db.prepare(`SELECT * FROM vendor_status WHERE address = ?`).get(address);
  const lock = lockFor(address);
  const block = blockedAddress(address);
  const history = toldHistory(address);
  const emails = db.prepare(`
    SELECT a.id, a.status, a.sent_at, a.updated_at, a.resume_folder, j.title, j.location_jd, j.location_listed, j.jd_text
    FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE lower(a.to_email) = ? AND a.status IN ('sent','sending','queued','draft','held','failed')
    ORDER BY coalesce(a.sent_at, a.updated_at) DESC`).all(address);
  const waiting = emails.filter((e) => inQueue(e.status));
  const sent = emails.filter((e) => !inQueue(e.status));

  return `<div class="recruiter" data-address="${esc(address)}">
${head({ address, name, phone, sent, history, status, lock, block })}
<div class="stack">
${[phoneGroup(address, phone), toldGroup(address, history), emailsGroup(sent, waiting), statusGroup(status), lockGroup(address, lock), blockGroup(address, block)].join('\n')}
</div>
</div>`;
}
