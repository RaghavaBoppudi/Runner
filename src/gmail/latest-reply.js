// The newest message in your conversation with a recruiter, whoever wrote it, in the few lines a draft's warning has
// room for. Read by conversations.js, which keeps it.
import { config } from '../core/config.js';
import { cleanAddress } from '../recruiters/address.js';
import { bodyOf, fetchMail } from './client.js';
import { fromMe, localTime, ownWords, people } from './messages.js';

export const NOT_AUTO_REPLY = '-subject:"automatic reply" -subject:"out of office" -subject:autoreply -subject:"auto reply"';
const MAX_TEXT = 600;
const WRAPPED_AT = 60;   // a plain-text line at least this long was broken by the mail app, not by its writer

// Only the address you send from. Someone on your Cc list is shown by name, not as "you".
const you = () => new Set([config.mailUser, config.senderEmail].map(cleanAddress).filter(Boolean));

// An HTML email's line breaks are its tags, not its source's; and its styles are not words.
const tidyHtml = (html) => String(html ?? '').replace(/<!--[\s\S]*?-->|<(style|script|head)\b[\s\S]*?<\/\1>/gi, ' ').replace(/\s+/g, ' ');

const joinWrapped = (text) => text.split('\n').reduce((lines, line) => {
  const before = lines.at(-1) ?? '';
  if (before.length >= WRAPPED_AT && line && !/^(?:[-*•·]|\d+[.)])\s/.test(line)) lines[lines.length - 1] = `${before} ${line}`;
  else lines.push(line);
  return lines;
}, []).join('\n');

function shorten(text) {
  if (text.length <= MAX_TEXT) return text;
  return `${text.slice(0, MAX_TEXT).replace(/\s+\S*$/, '')}…`;
}

// Forms you filled in for a recruiter: the numbers in them have no business on a draft's card or in Runner's database.
const PRIVATE_LABEL = String.raw`[^\n:]*\b(?:ssn|social security|passport (?:no|number|#)|dob|date of birth|birth date|driver'?s? licen[cs]e (?:no|number|#))\b[^\n:\d]*`;
const hidePrivate = (text) => text.replace(new RegExp(`^(${PRIVATE_LABEL}(?::[ \\t]*|[ \\t]*\\n+))([^\\n]*\\d[^\\n]*)`, 'gim'), '$1(hidden)')
  .replace(new RegExp(`^(${PRIVATE_LABEL})(\\d[^\\n]*)`, 'gim'), '$1(hidden)');

/** What the writer said, without the email they answered, their signature, or a mail app's leftovers. */
export function replyText(body) {
  const text = ownWords({ plain: body.plain, html: tidyHtml(body.html) })
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '').replace(/[^\S\n]+/g, ' ')
    .replace(/(?:^|\n) ?On (?=[^\n]*\d)[^\n]{6,200}(?:\n[^\n]{0,200}){0,2}wrote: ?\s*$/i, '')   // "On … wrote:" over two lines
    .replace(/(?:^|\n) ?\*?From:[^\n]*\n+ ?\*?(?:Sent|Date):[\s\S]*$/i, '')                     // Outlook's header, name only
    .replace(/\[(?:cid|image):[^\]]*\]|<(?:https?:|mailto:|tel:)[^>]*>/gi, '')
    .replace(/^ ?(?:Sent from my \w+|Get Outlook for \w+).*$/gim, '')
    .split('\n').map((line) => line.trim()).join('\n').trim()
    .replace(/\n\*?(?:--|(?:(?:thanks|thank you)(?: ?(?:&|and) ?|, ?))?(?:(?:best|kind|warm|warmest) )?regards?[,.!]?|best,|sincerely,?|thanks,|thank you,)\*?\n[\s\S]*$/i, '');
  return shorten(joinWrapped(hidePrivate(text)).replace(/\n{3,}/g, '\n\n').trim());
}

/**
 * { at, mine, name, text, messageId } for the newest message in the Gmail thread `theirs` is in (their newest email to
 * you, fetched with threadId). Your unsent drafts and auto-replies don't count.
 */
export async function latestReply(client, theirs) {
  const uids = theirs.threadId ? await client.search({ threadId: theirs.threadId, draft: false, gmraw: NOT_AUTO_REPLY }, { uid: true }) : [];
  const thread = await fetchMail(client, [...new Set([theirs.uid, ...(uids || [])])]);
  const newest = thread.reduce((a, b) => (new Date(b.internalDate ?? 0) > new Date(a.internalDate ?? 0) ? b : a));
  const [from] = people(newest.envelope?.from);
  return {
    at: localTime(newest), mine: fromMe(newest, you()), name: from?.name || from?.address || '',
    text: replyText(await bodyOf(client, newest)), messageId: newest.envelope?.messageId ?? null,
  };
}
