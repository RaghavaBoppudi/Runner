// An email as it went out (or will go out), and the resume it carried.
import { existsSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { config } from '../../core/config.js';
import { ccFor } from '../../mail/cc.js';
import { sentBodyHtml } from '../../mail/compose.js';
import { capitalize, parseLocal, shortWhen } from '../format.js';
import { esc, joinParts } from '../html.js';
import { jobDescription, jobHeader, manualTag, phoneField } from './job.js';

/**
 * Which file an email carried, and how sure we are it is the same bytes:
 *   exact    the copy saved at send time          same     the original, unchanged since the send
 *   changed  the original, edited after the send  pending  not sent yet: the file it will attach
 *   missing  no file on disk any more
 */
export function attachmentOf(app) {
  if (app.sent_resume && existsSync(app.sent_resume)) return { path: app.sent_resume, state: 'exact' };
  if (!app.resume_path || !existsSync(app.resume_path)) return { path: app.resume_path ?? '', state: 'missing' };
  if (app.status !== 'sent' || !app.sent_at) return { path: app.resume_path, state: 'pending' };
  const sentMs = parseLocal(app.sent_at).getTime();
  return { path: app.resume_path, state: statSync(app.resume_path).mtimeMs > sentMs + 1000 ? 'changed' : 'same' };
}

const ATTACHMENT_NOTE = {
  exact: 'the exact file attached', same: 'unchanged since sent', changed: 'edited after sending: opens the newer version',
  pending: 'will be attached', missing: 'no longer on disk',
};

/** CC: what really went out if recorded; otherwise what this email is set to use. */
function ccLine(app) {
  const list = (s) => s.split(',').filter(Boolean);
  if (app.sent_cc != null) return esc(list(app.sent_cc).join(', ') || 'None');
  if (app.cc_emails != null) return esc(list(app.cc_emails).join(', ') || 'None');
  if (app.status === 'sent') return '<span class="muted">Not recorded for this send</span>';
  const cc = ccFor(app.to_email);
  return cc.length ? `${esc(cc.join(', '))} <span class="muted">(your CC list)</span>` : 'None';
}

const readOnlyField = (label, value) => `<div class="field"><span class="field__label">${label}</span><span class="field__value">${value}</span></div>`;

export function emailView(app, job) {
  const when = joinParts([
    app.sent_at && `${app.delivered_as === 'draft' ? 'Saved to Drafts' : 'Sent'} ${esc(shortWhen(app.sent_at))}`,
    app.approved_at && `approved ${esc(shortWhen(app.approved_at))}`,
  ]);
  const status = app.status === 'sent' && app.delivered_as === 'draft' ? 'In Drafts' : capitalize(app.status);
  const tone = app.status === 'failed' ? ' tag--bad' : app.status === 'sent' ? '' : ' tag--accent';
  const kicker = `<span class="tag${tone}">${esc(status)}</span>${manualTag(job)}${when ? `<span>${when}</span>` : ''}`;
  const from = config.senderName ? `${config.senderName} <${config.mailUser}>` : config.mailUser;
  const to = job.recruiter_name ? `${job.recruiter_name} <${app.to_email}>` : app.to_email;

  const att = attachmentOf(app);
  const problem = att.state === 'changed' || att.state === 'missing';
  const attached = `<span class="inline-actions"><span${problem ? ' class="text-bad"' : ''}>${esc(att.path ? basename(att.path) : '—')} <span class="muted">· ${ATTACHMENT_NOTE[att.state]}</span></span>`
    + `${att.state === 'missing' ? '' : `<a class="btn btn--small" href="/app/${app.id}/attachment">Open</a><a class="btn btn--small" href="/app/${app.id}/attachment/file" download>Download</a>`}</span>`;

  return `<div class="email">
${jobHeader(job, { kicker, notices: app.error ? `<div class="callout">${esc(app.error)}</div>` : '' })}
<section class="card form" aria-label="Email">
  ${readOnlyField('From', esc(from))}
  ${readOnlyField('To', esc(to))}
  ${phoneField(job)}
  ${readOnlyField('Cc', ccLine(app))}
  ${readOnlyField('Subject', esc(app.subject.replace(/\*\*/g, '')))}
  ${readOnlyField('Resume', `${esc(app.resume_folder)} · ${app.match_score ?? '?'}%${app.locked ? ' · locked' : ''}`)}
  ${readOnlyField('Attached', attached)}
</section>
<section class="card email__body" aria-label="Message"><pre>${sentBodyHtml(app.body)}</pre>${app.auto_body && app.auto_body !== app.body ? '<p class="note">You edited this message before it was sent.</p>' : ''}</section>
${jobDescription(job)}
${app.message_id ? `<p class="note">Message-ID ${esc(app.message_id)}</p>` : ''}
</div>`;
}

const RESUME_NOTE = {
  exact: 'The exact file attached to this email.', same: 'Unchanged since this email was sent.',
  changed: 'Edited after the email was sent: this is the newer version, not the one the recruiter got.', pending: 'The file this email will attach.',
};

/** The attached resume, read in place (converted from .docx). Links are limited to web and mail addresses. */
export function resumePreview(app, att, html) {
  const safe = String(html).replace(/\s(href|src)="([^"]*)"/gi, (m, attr, value) =>
    ((attr.toLowerCase() === 'src' ? /^data:image\//i.test(value) : /^(https?:|mailto:)/i.test(value)) ? m : ''));
  return `<div class="toolbar"><span class="spacer"></span><span class="muted">${esc(basename(att.path))} · ${esc(RESUME_NOTE[att.state] ?? '')}</span>
  <a class="btn btn--small" href="/app/${app.id}/attachment/file" download>Download</a></div>
<div class="card resume-document">${safe}</div>`;
}
