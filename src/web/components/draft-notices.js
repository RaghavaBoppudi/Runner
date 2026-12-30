// Everything a draft card says before you send: the rules' notices (src/drafts/notices.js), plus the ones that need a
// link or a button (what Gmail knows about this recruiter) and the ones about the email's own state (held, failed).
// notice.js draws them.
import { draftNotices, HOLD_TITLES, noticeFacts } from '../../drafts/notices.js';
import { lastSendTo, resumesOf } from '../../drafts/past-sends.js';
import { gmailLink } from '../../gmail/client.js';
import { conversationWith } from '../../gmail/conversations.js';
import { toldCheck, toldLine } from '../../gmail/told/check.js';
import { shortWhen, whenAgo } from '../format.js';
import { action, EL, esc, plural, swapLabel } from '../html.js';
import { noticeSummary } from './notice.js';

/** The recruiter, and the resume in the last email you sent them: the line under a title. */
const thisRecruiter = (app, lastSend) => [{ to: app.to_email, resume: lastSend?.resume }];

/** The newest message of the conversation: who wrote it, when, and what it says. */
function latestMessage(c) {
  const read = Boolean(c.latest_at);
  const title = !read ? 'Their latest email' : `Latest reply from ${c.latest_mine ? 'you' : c.latest_name || c.address}`;
  const text = !read ? 'Runner shows the message here once it has read it from Gmail.' : c.latest_text || 'No text in this email. Open it in Gmail to see what it holds.';
  return `<div class="check__message">
  <p class="check__message-head"><span class="check__message-who">${esc(title)}</span><span class="check__message-when">${esc(whenAgo(c.latest_at ?? c.last_at))}</span></p>
  <p class="check__message-text${read && c.latest_text ? '' : ' check__message-text--none'}">${esc(text)}</p>
</div>`;
}

/** This recruiter has already written to you directly. Another email about a new job rarely helps. */
function conversationNotice(app, lastSend) {
  const c = conversationWith(app.to_email);
  if (!c?.count) return null;
  const link = gmailLink(c.latest_id ?? c.message_id);
  return {
    key: 'talked', level: 'check', title: 'Already in a conversation', about: thisRecruiter(app, lastSend), resumes: resumesOf([lastSend]), status: `${plural(c.count, 'email')} from them${c.subject ? `, the latest “${c.subject}”` : ''}`,
    message: latestMessage(c),
    actions: link ? `<div class="notice__actions"><a class="btn btn--small" href="${esc(link)}" target="_blank" rel="noopener noreferrer" title="Opens this conversation in Gmail">Open in Gmail</a></div>` : '',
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
  const [said, ...notes] = [
    told.source === 'gmail' ? `${when ? `${when}, ` : ''}you wrote: “${told.quote}”` : `You set this yourself${when ? ` on ${when}` : ''}.`,
    ...(c.colleague ? [`${c.colleague.said_at ? `${shortWhen(c.colleague.said_at)}, ` : ''}you told ${c.colleague.address}, at the same company, ${c.colleague.place}.`] : []),
  ];
  const actions = `<div class="notice__actions"><button type="button" class="btn btn--small" data-line="${esc(line)}" ${action('addToldLine', EL)}>${swapLabel(`Add “${line}”`, 'Added')}</button>`
    + `${c.link ? `<a class="btn btn--small btn--ghost" href="${esc(c.link)}" target="_blank" rel="noopener noreferrer" title="Opens the email in Gmail">Open That Email</a>` : ''}</div>`;
  return { key: 'told', level: 'check', title: elsewhere ? `You told them ${told.place}, and this job is in ${c.jobPlace}` : 'Their colleague heard another city',
    next: elsewhere ? said : `${said}\n${notes.shift()}`, status: told.source === 'gmail' ? 'from Gmail' : 'set by you', about: thisRecruiter(app, lastSend), resumes: resumesOf([lastSend]), notes, actions };
}

const PAST_SEND_HOLDS = new Set(['repost', 'same_day', 'weekly_cap']);   // holds that are about an email they already got

/** A hold no other notice explains (the limit has passed since, or it is about the email's own text). */
const heldNotice = (app, lastSend) => ({
  key: 'held', level: 'stop', title: HOLD_TITLES[app.hold_kind] ?? 'Not sent: needs your decision', next: app.hold_reason || 'Not sent.',
  ...(PAST_SEND_HOLDS.has(app.hold_kind) && lastSend ? { about: thisRecruiter(app, lastSend), resumes: resumesOf([lastSend]) } : {}), held: true,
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
