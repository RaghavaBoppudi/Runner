// A draft in the Queue (or a held / failed email), and a queued email waiting to send.
//
// The match and what the job is, across the top. Under it, on the left, where the email goes and what it says; on the
// right, anything to check, then the match and the posting folded away. The actions stay at the foot of the window. Everything on the card that depends on the chosen resume (warnings, actions, message, match
// details) is built for every ranked resume up front and embedded as JSON, so the Resume menu swaps them instantly in
// the browser (public/js/pages/queue.js) and the page always shows what Approve would send.
import { recipientChoices } from '../../drafts/recipients.js';
import { buildDraft } from '../../mail/compose.js';
import { isPriority, queuedInOrder } from '../../mail/queue.js';
import { liveRanking, rankingOf } from '../../matching/ranking.js';
import { action, EL, esc, jsonBlock } from '../html.js';
import { ccChoices, heldRecipients, resumeOptions, suggestedTo, toldField, uploadButton } from './draft-fields.js';
import { noticesForResumes } from './draft-notices.js';
import { emailView } from './email.js';
import { fold, jobDescription, jobHeader, manualTag, phoneField } from './job.js';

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

const keywordsHtml = (r) => {
  const found = (r.matched ?? []).map((k) => `<span class="keyword is-found">${esc(k)}</span>`).join('') || '–';
  const missing = (r.missing ?? []).map((k) => `<span class="keyword">${esc(k)}</span>`).join('') || '–';
  const partial = r.related?.length ? `<br>Partial credit: ${r.related.map(esc).join(', ')}` : '';
  const industry = r.industry?.length ? `<br><span class="muted">Industry background it asks for, not counted in the match: ${r.industry.map(esc).join(', ')}</span>` : '';
  return `In this resume: ${found}${partial}<br>Not found: ${missing}${industry}`;
};

// ── The card ────────────────────────────────────────────────────────────────

export function draftView(app, job) {
  const ranked = liveRanking(rankingOf(app));
  const chosen = ranked.find((r) => r.folder === app.resume_folder) ?? ranked[0] ?? { matched: [], missing: [] };
  const held = app.status === 'held';
  const disabled = held ? ' disabled' : '';
  const edited = app.body !== app.auto_body;

  const noticesFor = noticesForResumes(app, job);

  const skip = `<button type="button" class="btn" data-act="skip" ${action('cardAction', `/api/skip/${app.id}`, app.id, EL, 'Skipped')} title="You can undo it">Skip</button>`;
  const status = '<span class="draft__message" role="status"></span>';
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
  const kicker = `${priority ? '<span class="tag">New</span>' : ''}${manualTag(job)}`;
  const score = `<p class="draft__score"><b data-score>${app.match_score ?? chosen.score ?? '–'}</b><span>% match</span></p>`;

  return `<article class="draft" id="app-${app.id}" data-id="${app.id}">
${jobHeader(job, { kicker, lead: score })}
<div class="draft__columns">
<section class="card form" aria-label="Email">
  <div class="field"><label class="field__label" for="resume-${app.id}">Resume</label><div class="field__stack"><span class="select"><select id="resume-${app.id}" name="resume_folder">${resumeOptions(app, ranked)}</select></span>${uploadButton(app)}</div></div>
  ${held ? heldRecipients(app) : suggestedTo(app, job)}
  <div class="field"><label class="field__label" for="subject-${app.id}">Subject</label><input id="subject-${app.id}" type="text" name="subject" value="${esc(app.subject)}"${disabled}></div>
  ${phoneField(job)}
  ${toldField(app)}
<div class="field field--message"><label class="field__label" for="body-${app.id}">Message${edited ? '<span class="field__note">Edited by you</span>' : ''}</label><textarea id="body-${app.id}" name="body"${disabled}>${esc(app.body)}</textarea></div>
</section>
<aside class="draft__aside">
<div class="notices"${current.notices ? '' : ' hidden'}>${current.notices}</div>
${fold({ title: 'Why this resume', summary: `${(chosen.matched ?? []).length} found, ${(chosen.missing ?? []).length} missing`, summaryClass: 'js-keyword-count',
    body: `<div class="keywords">${keywordsHtml(chosen)}</div>` })}
${jobDescription(job)}
</aside>
</div>
<script type="application/json" class="js-variants">${jsonBlock(variants)}</script>
${held ? '' : `<script type="application/json" class="js-recipients">${jsonBlock({ recruiters: recipientChoices(app, job), cc: ccChoices(app) })}</script>`}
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
<div class="draft__actions"><span class="draft__message is-neutral">Waiting to send${position ? ` · #${position} in line` : ''}</span>
  <button type="button" class="btn btn--primary" ${action('stopQueued', app.id, EL)} title="Take it out of the line and open it in Ready to edit">Stop and Edit</button></div>
</article>`;
}
