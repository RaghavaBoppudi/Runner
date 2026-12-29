// Pieces that describe a posting: its title and meta line, the job description, the recruiter's phone.
import { gmailPhoneFor } from '../../gmail/conversations.js';
import { typedPhoneFor } from '../../recruiters/phones.js';
import { extractPhone } from '../../text/phone.js';
import { cleanTitle, jobLocation, postedWhen, telHref, titleWithoutPlace } from '../format.js';
import { action, EL, esc, joinParts, swapLabel } from '../html.js';
import { icon } from '../icons.js';

/** The posting's title as a link to the original (pasted jobs have no page to link to). */
export function postingLink(job, { text = job.title } = {}) {
  if (job.source === 'manual') return esc(text);
  return `<a href="${esc(job.url)}" target="_blank" rel="noopener noreferrer" title="${esc(job.title)}">${esc(text)}</a>`;
}

export const manualTag = (job) => (job.source === 'manual' ? `<span class="tag">Manual #${job.id ?? job.job_id}</span>` : '');

/** One quiet line under the title: who, where, when. */
const jobMeta = (job) =>
  joinParts([job.company || job.recruiter_name, jobLocation(job) || 'Location not given', job.source === 'manual' ? 'pasted by you' : postedWhen(job), `#${job.id}`].map((p) => p && esc(p)));

/**
 * The header of a draft or a sent email. kicker: tags above the title (already HTML). notices: warning boxes under it
 * (already HTML); pass null to leave the notices region out, '' to render it empty and hidden.
 */
export function jobHeader(job, { kicker = '', notices = null } = {}) {
  const title = titleWithoutPlace(cleanTitle(job.title), jobLocation(job));
  const region = notices === null ? '' : `<div class="notices"${notices ? '' : ' hidden'}>${notices}</div>`;
  return `<header class="job-header">
  ${kicker ? `<div class="job-header__kicker">${kicker}</div>` : ''}
  <h2 class="job-header__title">${postingLink(job, { text: title })}</h2>
  <p class="job-header__meta">${jobMeta(job)}</p>
  ${region}
</header>`;
}

/** A card that folds open: title, a quiet summary on the right, a chevron. */
export const fold = ({ title, summary = '', open = false, body, className = '', summaryClass = '' }) =>
  `<details class="card fold${className ? ` ${className}` : ''}"${open ? ' open' : ''}>
  <summary><span class="fold__title">${title}</span><span class="fold__summary${summaryClass ? ` ${summaryClass}` : ''}">${summary}</span>${icon('down', 'fold__chevron')}</summary>
  ${body}
</details>`;

export const jobDescription = (job, { open = false } = {}) =>
  fold({ title: 'Job description', summary: 'The posting as it was read', open, body: `<pre class="jd">${esc(job.jd_text)}</pre>` });

const SITE_NAMES = { nvoids: 'Nvoids', dice: 'Dice' };

/** A button to the original listing on the site it came from. Pasted jobs have no page to open, so no field. */
export function listingField(job) {
  const site = SITE_NAMES[job.source];
  if (!site || !job.url) return '';
  return `<div class="field"><span class="field__label">Listing</span><div class="inline-actions">
    <a class="btn btn--small" href="${esc(job.url)}" target="_blank" rel="noopener noreferrer">${icon('external')}<span>Open on ${site}</span></a>
    <span class="muted">If it was taken down, the saved copy is under Job description</span>
  </div></div>`;
}

/** The recruiter's phone, to call or copy: the one you typed, else their own Gmail signature, else the posting's. */
export function phoneField(job) {
  const phone = typedPhoneFor(job.recruiter_email) || gmailPhoneFor(job.recruiter_email)?.phone || extractPhone(job.jd_text, job.recruiter_email);
  if (!phone) return '';
  return `<div class="field"><span class="field__label">Phone</span><div class="inline-actions">
    <a href="${telHref(phone)}">${esc(phone)}</a>
    <button type="button" class="btn btn--small btn--ghost" ${action('copyText', EL, phone)}>${swapLabel('Copy', 'Copied')}</button>
  </div></div>`;
}
