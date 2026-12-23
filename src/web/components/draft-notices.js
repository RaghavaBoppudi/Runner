// Everything a draft card says before you send: the rules' notices (src/drafts/notices.js), plus the ones that need a
// link or a button (what Gmail knows about this recruiter) and the ones about the email's own state (held, failed).
// notice.js draws them.
import { draftNotices, HOLD_TITLES, noticeFacts } from '../../drafts/notices.js';
import { lastSendTo, resumesOf } from '../../drafts/past-sends.js';
import { gmailLink } from '../../gmail/client.js';
import { conversationWith } from '../../gmail/conversations.js';
import { toldCheck, toldLine } from '../../gmail/told/check.js';
import { shortWhen } from '../format.js';
import { action, EL, esc, plural, swapLabel } from '../html.js';
import { noticeSummary } from './notice.js';

/** This recruiter has already written to you directly. Another email about a new job rarely helps. */
function conversationNotice(app, lastSend) {
  const c = conversationWith(app.to_email);
  if (!c?.count) return null;
  const when = shortWhen(c.last_at);
  const link = gmailLink(c.message_id);
  return {
    key: 'talked', level: 'check', title: 'Already in a conversation with this recruiter', next: 'Reply there instead of sending a new email.', resumes: resumesOf([lastSend]), status: `${plural(c.count, 'email')} from them`,
    notes: [`${app.to_email} has written to you directly${c.count > 1 ? ` ${c.count} times` : ''}${when ? `, most recently ${when}` : ''}${c.subject ? `: “${c.subject}”` : ''}. Another email about a new job is unlikely to help.`],
    actions: link ? `<div class="notice__actions"><a class="btn btn--small" href="${esc(link)}" target="_blank" rel="noopener noreferrer" title="Opens their latest email in Gmail">Open in Gmail</a></div>` : '',
  };
}

/** You told this recruiter one city, and this job is in another or a colleague of theirs heard a different one. */
function toldNotice(app, job, lastSend) {
  const c = toldCheck(app, job);
  const elsewhere = Boolean(c?.differs && !c.already);
  if (!elsewhere && !c?.colleague) return null;
  const told = c.told;
  const line = toldLine(told.place);
  const when = shortWhen(told.said_at);
  const notes = [
    told.source === 'gmail' ? `${when ? `${when}, ` : ''}you wrote: “${told.quote}”` : `You set this yourself${when ? ` on ${when}` : ''}.`,
    ...(c.colleague ? [`You told ${c.colleague.address}, at the same company, ${c.colleague.place}. Make sure both have the right one.`] : []),
  ];
  const actions = `<div class="notice__actions"><button type="button" class="btn btn--small" data-line="${esc(line)}" ${action('addToldLine', EL)}>${swapLabel(`Add “${line}”`, 'Added')}</button>`
    + `${c.link ? `<a class="btn btn--small btn--ghost" href="${esc(c.link)}" target="_blank" rel="noopener noreferrer" title="Opens the email in Gmail">Open That Email</a>` : ''}</div>`;
  return { key: 'told', level: 'check', title: elsewhere ? `You told them ${told.place}, and this job is in ${c.jobPlace}` : 'Their colleague heard a different city from you',
    next: elsewhere ? `Mention ${told.place} again so what you’ve said stays the same.` : `You said ${told.place} here and ${c.colleague.place} there.`, status: told.source === 'gmail' ? 'from Gmail' : 'set by you', resumes: resumesOf([lastSend]), notes, actions };
}

const PAST_SEND_HOLDS = new Set(['repost', 'same_day', 'weekly_cap']);   // holds that are about an email they already got

/** A hold no other notice explains (the limit has passed since, or it is about the email's own text). */
const heldNotice = (app, lastSend) => ({
  key: 'held', level: 'stop', title: HOLD_TITLES[app.hold_kind] ?? 'Not sent: needs your decision', next: 'Not sent. Choose what to do with the buttons below.',
  resumes: PAST_SEND_HOLDS.has(app.hold_kind) ? resumesOf([lastSend]) : [], notes: [app.hold_reason ?? ''], held: true,
});

const failedNotice = (app) => ({ key: 'failed', level: 'stop', title: 'The last send failed', next: app.error ?? 'Unknown error', held: true });

/**
 * A function that draws the card for one resume, since some notices depend on which one the email uses. The slow
 * lookups run once here, not once per resume.
 */
export function noticesForResumes(app, job) {
  const facts = noticeFacts(app, job);
  const lastSend = lastSendTo(app.to_email);
  const fromGmail = [conversationNotice(app, lastSend), toldNotice(app, job, lastSend)].filter(Boolean);
  return (folder) => {
    const notices = [...fromGmail, ...draftNotices({ ...app, resume_folder: folder }, job, facts)];
    if (app.status === 'held' && !notices.some((n) => n.held)) notices.unshift(heldNotice(app, lastSend));
    if (app.status === 'failed') notices.unshift(failedNotice(app));
    return noticeSummary(notices);
  };
}
