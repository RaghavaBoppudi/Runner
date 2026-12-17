// A draft in the Queue (or a held / failed email), and a queued email waiting to send.
//
// Top to bottom: what the job is, anything to check, where it goes, then the message, the match and the posting folded
// away, then the actions. Everything on the card that depends on the chosen resume (warnings, actions, message, match
// details) is built for every ranked resume up front and embedded as JSON, so the Resume menu swaps them instantly in
// the browser (public/js/pages/queue.js) and the page always shows what Approve would send.
import { rankingOf } from '../../core/db.js';
import { ccFor, getCcEmails } from '../../mail/cc.js';
import { buildDraft } from '../../mail/compose.js';
import { queuedInOrder, isPriority } from '../../mail/mailer.js';
import { conversationWith, gmailLink, toldCheck, toldLine } from '../../mail/told.js';
import { draftNotices, lockFor, noticeFacts } from '../../drafts/rules.js';
import { liveRanking } from '../../matching/resumes.js';
import { recipientChoices } from '../../drafts/recipients.js';
import { shortWhen } from '../format.js';
import { EL, action, esc, jsonBlock, onChange, plural, swapLabel } from '../html.js';
import { icon } from '../icons.js';
import { emailView } from './email.js';
import { fold, jobDescription, jobHeader, manualTag, phoneField } from './job.js';
import { noticeBox } from './notice.js';

// The buttons that resolve each kind of hold: [decision sent to /api/hold, label].
function holdChoices(app, folder) {
  const choices = {
    same_day: [['send_anyway_today', 'Send Anyway'], ['tomorrow', 'Send Tomorrow']],
    lock_edited: [['use_lock', 'Switch to Locked Resume']],
    lock_missing: [['retry', 'Retry']],
    job_details: [['to_draft', 'Edit the Email']],
    lock_low_fit: [['retry', 'Retry']],
    weekly_cap: [['next_week', 'Send Next Week']],
    repost: app.todays_folder
      ? [['send_same_resume', `Send Same Resume (${app.todays_folder})`], ['send_anyway', `Send Anyway (${folder})`]]
      : [['send_anyway', 'Send Anyway']],
    dry_run: [['retry', 'Queue Again']],
    blacklist: [['retry', 'Retry']],
    same_jd_edited: [['to_draft', 'Back to Ready']],
  };
  return choices[app.hold_kind] ?? [['retry', 'Retry']];
}

// ── Warnings that come from Gmail ───────────────────────────────────────────

/** This recruiter has already written to you directly. Another email about a new job rarely helps. */
function conversationNotice(app) {
  const c = conversationWith(app.to_email);
  if (!c?.count) return null;
  const when = shortWhen(c.last_at);
  const link = gmailLink(c.message_id);
  return {
    key: 'talked', tone: 'bad', title: 'Already in a conversation with this recruiter', status: `${plural(c.count, 'email')} from them`,
    notes: [`${app.to_email} has written to you directly${c.count > 1 ? ` ${c.count} times` : ''}${when ? `, most recently ${when}` : ''}${c.subject ? `: “${c.subject}”` : ''}. Another email about a new job is unlikely to help. Reply in that conversation instead.`],
    actions: link ? `<div class="notice__actions"><a class="btn btn--small" href="${esc(link)}" target="_blank" rel="noopener noreferrer" title="Opens their latest email in Gmail">Open in Gmail</a></div>` : '',
  };
}

/** You told this recruiter one city; this job is in another. Offers the sentence and the email you said it in. */
function toldNotice(app, job) {
  const c = toldCheck(app, job);
  if (!c || !c.differs || c.already) return null;
  const told = c.told;
  const line = toldLine(told.place);
  const when = shortWhen(told.said_at);
  const notes = [
    told.source === 'gmail' ? `${when ? `${when}, ` : ''}you wrote: “${told.quote}”` : `You set this yourself${when ? ` on ${when}` : ''}.`,
    `This job is in ${c.jobPlace}. Tell them ${told.place} again so what you've said stays the same.`,
  ];
  const actions = `<div class="notice__actions"><button type="button" class="btn btn--small" data-line="${esc(line)}" ${action('addToldLine', EL)}>${swapLabel(`Add “${line}”`, 'Added')}</button>`
    + `${c.link ? `<a class="btn btn--small btn--ghost" href="${esc(c.link)}" target="_blank" rel="noopener noreferrer" title="Opens the email in Gmail">Open That Email</a>` : ''}</div>`;
  return { key: 'told', tone: 'warn', title: `Location mentioned: ${told.place}`, status: told.source === 'gmail' ? 'from Gmail' : 'set by you', notes, actions };
}

/**
 * Where you told this recruiter you live (from Gmail, or typed here). Typing a city overrides Gmail; clearing it lets
 * Gmail say again. No name attribute, so Approve never sends it along with the email.
 */
function toldField(app) {
  const told = toldCheck(app, {})?.told ?? null;
  const manual = told?.source === 'manual';
  const placeholder = told && !manual ? `${told.place} (from your Gmail)` : 'City you mentioned to this recruiter, if any';
  return `<div class="field"><label class="field__label" for="told-${app.id}">Location mentioned</label>
    <input id="told-${app.id}" type="text" data-told="${esc(app.to_email)}" value="${esc(manual ? told.place : '')}" placeholder="${esc(placeholder)}" autocomplete="off" ${onChange('saveTold', EL)}></div>`;
}

// ── Form fields ─────────────────────────────────────────────────────────────

function resumeOptions(app, ranked) {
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
const uploadButton = (app) => `<label class="btn btn--text" title="Score a .docx or .pdf against this job and use it for this email only">${icon('plus')}<span>Add custom resume</span><input type="file" class="visually-hidden" accept=".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" ${onChange('uploadResume', app.id, EL)}></label>`;

/**
 * A held email was approved already, so its To and Cc are shown read-only, exactly as they will go out. An open email
 * has no To or Cc on its card: both are picked on the second screen (Next), with nothing preselected.
 */
function heldRecipients(app) {
  const cc = app.cc_emails != null ? (app.cc_emails.split(',').filter(Boolean).join(', ') || 'None')
    : (ccFor(app.to_email).join(', ') || 'None');
  return `<div class="field"><label class="field__label" for="to-${app.id}">To</label><input id="to-${app.id}" type="email" value="${esc(app.to_email)}" disabled></div>
  <div class="field"><label class="field__label" for="cc-${app.id}">Cc</label><input id="cc-${app.id}" type="text" value="${esc(cc)}" disabled></div>`;
}

/**
 * An open email shows who the draft is addressed to (from the posting, or the JD you pasted), with the company, so you
 * see it before you go on. It is read-only and only a suggestion: Next still asks you to pick the recruiter, with
 * nothing picked, so this address goes out only if you choose it there.
 */
function suggestedTo(app, job) {
  const c = recipientChoices(app, job).find((r) => r.address === String(app.to_email).trim().toLowerCase());
  const who = [c?.company, c?.name].filter(Boolean).join(' · ');
  return `<div class="field"><span class="field__label">To</span><span class="field__value">${esc(app.to_email)}${who ? ` <span class="muted">· ${esc(who)}</span>` : ''}</span></div>`;
}

/**
 * The Cc addresses the second screen offers: your saved list (Settings), plus any other address this email was set to
 * Cc before (an email you stopped and are approving again). None of them is picked: you choose one, or No Cc.
 */
function ccChoices(app) {
  const saved = getCcEmails();
  const earlier = String(app.cc_emails ?? '').split(',').map((s) => s.trim()).filter((e) => e && !saved.some((x) => x.toLowerCase() === e.toLowerCase()));
  return [...saved, ...earlier].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

const keywordsHtml = (r) => {
  const found = (r.matched ?? []).map((k) => `<span class="keyword is-found">${esc(k)}</span>`).join('') || '–';
  const missing = (r.missing ?? []).map((k) => `<span class="keyword">${esc(k)}</span>`).join('') || '–';
  const partial = r.related?.length ? `<br>Partial credit: ${r.related.map(esc).join(', ')}` : '';
  return `In this resume: ${found}${partial}<br>Not found: ${missing}`;
};

// ── The card ────────────────────────────────────────────────────────────────

export function draftView(app, job) {
  const ranked = liveRanking(rankingOf(app));
  const chosen = ranked.find((r) => r.folder === app.resume_folder) ?? ranked[0] ?? { matched: [], missing: [] };
  const held = app.status === 'held';
  const disabled = held ? ' disabled' : '';
  const edited = app.body !== app.auto_body;

  // The slow lookups behind the warnings run once (noticeFacts), not once per resume.
  const facts = noticeFacts(app, job);
  const told = toldNotice(app, job);
  const talked = conversationNotice(app);
  const noticesFor = (folder) => {
    const notices = draftNotices({ ...app, resume_folder: folder }, job, facts);
    if (told) notices.unshift(told);
    if (talked) notices.unshift(talked);
    // A hold is explained by the box it belongs to (marked Held); a hold with no box gets its own.
    if (held && !notices.some((n) => n.held)) notices.unshift({ key: 'held', tone: 'bad', title: 'Not sent: needs your decision', notes: [app.hold_reason ?? ''], held: true, plain: true });
    if (app.status === 'failed') notices.unshift({ key: 'failed', tone: 'bad', title: 'Last send failed', notes: [app.error ?? 'Unknown error'] });
    return notices.map(noticeBox).join('');
  };

  const skip = `<button type="button" class="btn" data-act="skip" ${action('cardAction', `/api/skip/${app.id}`, app.id, EL, 'Skipped')} title="You can undo it">Skip</button>`;
  const status = '<span class="draft__message" role="status"></span><span class="spacer"></span>';
  const actionsFor = (folder) => (held
    ? [skip, status, ...holdChoices(app, folder).map(([decision, label], i, all) =>
      `<button type="button" class="btn${i === all.length - 1 ? ' btn--primary' : ''}" ${action('holdAction', app.id, decision, EL)}>${esc(label)}</button>`)]
    : [skip,
      `<button type="button" class="btn" data-act="rematch" ${action('cardAction', `/api/rematch/${app.id}`, app.id, EL, '')}>Re-match</button>`,
      status,
      `<button type="button" class="btn btn--primary" data-act="approve" ${action('approveCard', app.id, EL)} title="Pick the recruiter and the Cc on the next screen, then approve">Next</button>`]
  ).join('');

  // The message each resume would send. An edited message is yours and stays whatever you pick (body: null).
  const bodyFor = (r) => (edited ? null : r.folder === app.resume_folder ? app.body : buildDraft(job, r, { thin: Boolean(app.thin) }).body);
  const best = ranked[0]?.folder;
  const tipFor = (r) => (best && best !== r.folder ? `Best: ${best} · selected: ${r.folder} (${r.score ?? '?'}%)` : `Resume: ${r.folder}`);
  const current = { notices: noticesFor(app.resume_folder), actions: actionsFor(app.resume_folder) };
  const variants = Object.fromEntries(ranked.map((r) => {
    const isCurrent = r.folder === app.resume_folder;
    return [r.folder, {
      keywords: keywordsHtml(r), found: (r.matched ?? []).length, missing: (r.missing ?? []).length, score: r.score,
      notices: isCurrent ? current.notices : noticesFor(r.folder),
      actions: isCurrent ? current.actions : actionsFor(r.folder),
      body: bodyFor(r), tip: tipFor(r),
    }];
  }));

  const priority = app.status === 'draft' && job.source !== 'manual' && isPriority({ posted_utc: job.posted_utc });
  const kicker = [priority ? '<span class="tag tag--accent">New</span>' : '', manualTag(job),
    `<span data-score>${app.match_score ?? chosen.score ?? '–'}% match</span>`].filter(Boolean).join('');

  return `<article class="draft" id="app-${app.id}" data-id="${app.id}">
${jobHeader(job, { kicker, notices: current.notices })}
<section class="card form" aria-label="Email">
  <div class="field"><label class="field__label" for="resume-${app.id}">Resume</label><div class="field__stack"><span class="select"><select id="resume-${app.id}" name="resume_folder">${resumeOptions(app, ranked)}</select></span>${uploadButton(app)}</div></div>
  ${held ? heldRecipients(app) : suggestedTo(app, job)}
  <div class="field"><label class="field__label" for="subject-${app.id}">Subject</label><input id="subject-${app.id}" type="text" name="subject" value="${esc(app.subject)}"${disabled}></div>
  ${phoneField(job)}
  ${toldField(app)}
</section>
${fold({ title: 'Message', summary: edited ? 'Edited by you' : 'Your standard message for this role', open: edited,
    body: `<textarea name="body" aria-label="Message"${disabled}>${esc(app.body)}</textarea>` })}
${fold({ title: 'Why this resume', summary: `${(chosen.matched ?? []).length} found, ${(chosen.missing ?? []).length} missing`, summaryClass: 'js-keyword-count',
    body: `<div class="keywords">${keywordsHtml(chosen)}</div>` })}
<script type="application/json" class="js-variants">${jsonBlock(variants)}</script>
${held ? '' : `<script type="application/json" class="js-recipients">${jsonBlock({ recruiters: recipientChoices(app, job), cc: ccChoices(app) })}</script>`}
${jobDescription(job)}
<div class="draft__actions">${current.actions}</div>
</article>`;
}

/**
 * A queued email, shown as it will go out. Stop and Edit takes it out of the line and opens it in Ready; approving it
 * again puts it back in the same place.
 */
export function queuedView(app, job) {
  const position = queuedInOrder().findIndex((r) => r.id === app.id) + 1;
  return `<article class="draft" id="app-${app.id}" data-id="${app.id}">
${emailView(app, job)}
<div class="draft__actions"><span class="draft__message is-neutral">Waiting to send${position ? ` · #${position} in line` : ''}</span><span class="spacer"></span>
  <button type="button" class="btn btn--primary" ${action('stopQueued', app.id, EL)} title="Take it out of the line and open it in Ready to edit">Stop and Edit</button></div>
</article>`;
}
