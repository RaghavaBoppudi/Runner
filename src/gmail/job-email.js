// Whether one email is about a job, and which recruiters it shows. Used by the recruiter audit; no Gmail and no database here.
import { findCityState } from '../text/place.js';
import { findRole } from '../text/role.js';
import { headerMap, isAutomated, isBulk, people, withoutReplyMarks } from './messages.js';

const MAX_RECIPIENTS = 5;          // more than this on one email you sent is a mass email, not a conversation

/** Whether this address, or name, is yours: another address of yours signs with your name. */
export const isYourName = (person, myName) => Boolean(myName) && person.name.toLowerCase() === myName.toLowerCase();

/**
 * The recruiters one email shows, as [{ address, name, direction: 'sent' | 'received' }]. Sent by you: whoever it went
 * to, unless it went to more than five people. Sent to you: whoever sent it, unless it is automated or a mailing list.
 * `mine` is your own addresses; `myName` catches another address of yours that signs with your name (a forward to
 * yourself from a second account).
 */
export function contactsIn(message, mine, myName = '') {
  const isMe = (p) => mine.has(p.address) || isYourName(p, myName);
  const from = people(message.envelope?.from)[0];
  if (!from) return [];
  if (isMe(from)) {
    const to = people([...(message.envelope?.to ?? []), ...(message.envelope?.cc ?? [])]).filter((p) => !isMe(p));
    const unique = [...new Map(to.map((p) => [p.address, p])).values()];
    if (!unique.length || unique.length > MAX_RECIPIENTS) return [];
    return unique.filter((p) => !isAutomated(p.address)).map((p) => ({ ...p, direction: 'sent' }));
  }
  if (isAutomated(from.address) || isBulk(headerMap(message.headers))) return [];
  return [{ ...from, direction: 'received' }];
}

// Step two: what a job email carries besides the role. One word each, however often it appears.
const JOB_DETAILS = [
  /\bc2c\b|corp[\s-]*to[\s-]*corp/i, /\bw-?2\b/i, /\b1099\b/, /\bcontract\b/i, /\bfull[\s-]?time\b/i, /\bduration\b/i,
  /\b(?:pay\s*|bill\s*)?rate\b/i, /\brtr\b|right\s+to\s+represent/i, /job\s+description|\bjd\b/i,
  /\bvisa\b|\bh-?1b\b|green\s*card|\bgc\b|\bopt\b|\bead\b/i, /\bon-?site\b|\bhybrid\b|\bremote\b/i, /\bclient\b/i,
  /\brequirements?\b/i, /\bresume\b/i, /\binterview\b/i, /\bposition\b|\bopening\b|\bopportunity\b/i, /\byears?\s+of\s+experience\b|\bexp(?:erience)?\s*:/i,
];
const MAX_TEXT = 20_000; // characters read from one email: a posting is near the top, a long thread adds nothing

/**
 * Whether an email is about a job. The posting parser (findRole) has to find a role, and the text has to carry the
 * details of a job email (each pattern above counts once, a named place counts as one more):
 *   - a role in the subject, and at least one detail: an application ("Senior AI Engineer - Resume"), or a reply in
 *     that thread ("Re: AI Engineer - Austin, TX", "Re: Rate confirmation" quoting the posting);
 *   - a role only in the text, and at least three: a posting whose subject says something else ("Urgent need!!").
 * Quoted replies count, since a reply about a role quotes the posting or the application.
 */
export function isJobEmail(subject, text) {
  const body = String(text ?? '').slice(0, MAX_TEXT);
  const title = withoutReplyMarks(subject);
  const details = JOB_DETAILS.filter((re) => re.test(body)).length + (findCityState(body) ? 1 : 0);
  if (findRole({ title, jd_text: '' })) return details >= 1;
  return details >= 3 && Boolean(findRole({ title: '', jd_text: body }));
}
