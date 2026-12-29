// The fields of a draft card: the Resume menu, who it goes to, and the city you mentioned to this recruiter.
import { recipientChoices } from '../../drafts/recipients.js';
import { toldCheck } from '../../gmail/told/check.js';
import { ccOf, getCcEmails, splitCc } from '../../mail/cc.js';
import { cleanAddress } from '../../recruiters/address.js';
import { lockFor } from '../../recruiters/locks.js';
import { EL, esc, joinParts, onChange } from '../html.js';
import { icon } from '../icons.js';

/**
 * Where you told this recruiter you live (from Gmail, or typed here). Typing a city overrides Gmail; clearing it lets
 * Gmail say again. No name attribute, so Approve never sends it along with the email.
 */
export function toldField(app) {
  const told = toldCheck(app, {})?.told ?? null;
  const manual = told?.source === 'manual';
  const placeholder = told && !manual ? `${told.place} (from your Gmail)` : 'City you mentioned to this recruiter, if any';
  return `<div class="field"><label class="field__label" for="told-${app.id}">Location mentioned</label>
    <input id="told-${app.id}" type="text" data-told="${esc(app.to_email)}" value="${esc(manual ? told.place : '')}" placeholder="${esc(placeholder)}" autocomplete="off" ${onChange('saveTold', EL)}></div>`;
}

export function resumeOptions(app, ranked) {
  const lock = lockFor(app.to_email);
  // This draft's resume was deleted from the folder: say so, selected but not pickable, so Approve asks for another.
  const gone = ranked.some((r) => r.folder === app.resume_folder) ? ''
    : `<option value="" selected disabled>${esc(app.resume_folder)} (deleted from your resume folder: pick another or Re-match)</option>`;
  return gone + ranked.map((r) => {
    const notes = [`${r.score}%`, r === ranked[0] && 'best', r.uploaded && 'uploaded', lock && r.folder === lock.resume_folder && 'locked'].filter(Boolean).join(', ');
    const disabled = lock && r.folder !== lock.resume_folder;
    return `<option value="${esc(r.folder)}"${r.folder === app.resume_folder ? ' selected' : ''}${disabled ? ' disabled' : ''}>${esc(r.name ?? r.folder)} (${notes})</option>`;
  }).join('');
}

/**
 * Upload a resume for this email only: it is scored against this job, added to the menu and picked. A "+ Add custom
 * resume" text button under the Resume menu, drawn as a <label> around the file input, so the browser opens its own
 * file chooser on the click itself. (A menu item that opened it from script did nothing in Firefox, which only lets a
 * click or a key press open a file chooser.) No name attribute, so the file is never part of what Approve sends.
 */
export const uploadButton = (app) => `<label class="btn btn--text" title="Score a .docx or .pdf against this job and use it for this email only">${icon('plus')}<span>Add custom resume</span><input type="file" class="visually-hidden" accept=".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" ${onChange('uploadResume', app.id, EL)}></label>`;

/**
 * A held email was approved already, so its To and Cc are shown read-only, exactly as they will go out. An open email
 * has no To or Cc on its card: both are picked on the second screen (Next), with nothing preselected.
 */
export function heldRecipients(app) {
  const cc = ccOf(app).join(', ') || 'None';
  return `<div class="field"><label class="field__label" for="to-${app.id}">To</label><input id="to-${app.id}" type="email" value="${esc(app.to_email)}" disabled></div>
  <div class="field"><label class="field__label" for="cc-${app.id}">Cc</label><input id="cc-${app.id}" type="text" value="${esc(cc)}" disabled></div>`;
}

/**
 * An open email shows who the draft is addressed to (from the posting, or the JD you pasted), with the company, so you
 * see it before you go on. It is read-only and only a suggestion: Next still asks you to pick the recruiter, with
 * nothing picked, so this address goes out only if you choose it there.
 */
export function suggestedTo(app, job) {
  const c = recipientChoices(app, job).find((r) => r.address === cleanAddress(app.to_email));
  const who = joinParts([c?.company, c?.name]);
  return `<div class="field"><span class="field__label">To</span><span class="field__value">${esc(app.to_email)}${who ? ` <span class="muted">· ${esc(who)}</span>` : ''}</span></div>`;
}

/**
 * The Cc addresses the second screen offers: your saved list (Settings), plus any other address this email was set to
 * Cc before (an email you stopped and are approving again). None of them is picked: you choose one, or No Cc.
 */
export function ccChoices(app) {
  const saved = getCcEmails();
  const earlier = splitCc(app.cc_emails).map((s) => s.trim()).filter((e) => e && !saved.some((x) => x.toLowerCase() === e.toLowerCase()));
  return [...saved, ...earlier].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}
