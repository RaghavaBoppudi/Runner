// Reading one RTR (right to represent) email: whether it is one, the role, where the job is, and who it came from.
// Text in, facts out: no Gmail and no database here.
import { config } from '../../core/config.js';
import { escapeRegExp } from '../../text/patterns.js';
import { findRole, NAMES_ROLE } from '../../text/role.js';
import { isAutomated, withoutReplyMarks } from '../messages.js';

const RTR = /\brtr\b|right[\s-]+to[\s-]+represent/i;
const MAX_TEXT = 20_000;
/** The role of an RTR that doesn't say what it is for. */
export const ROLE_NOT_NAMED = 'Role not named';

export const isRtr = (subject, text) => RTR.test(String(subject ?? '')) || RTR.test(String(text ?? '').slice(0, MAX_TEXT));

// Words in an RTR subject that aren't the role: the RTR itself and what comes with it.
const SUBJECT_NOISE = /\b(?:rtr|rto|right[\s-]+to[\s-]+represent(?:ation)?|rate\s+confirmation|pay\s+rate|confirm(?:ation)?(?:\s+of)?|declaration|request(?:ed)?|needed|required|urgent|as\s+discussed|please|the)\b/gi;
const tidyRole = (r) => String(r ?? '').replace(/[*_#>]+/g, ' ').replace(/^(?:[\s:\-–|,.&]|\b(?:for|of|and|with|at|in)\b)+|[\s:\-–|,.&]+$/gi, '').replace(/\s+/g, ' ').trim();
const ROLE_ISH = /\b(?:eng|engineer|developer|scientist|architect|analyst|lead|manager|consultant|fde|specialist|programmer|admin(?:istrator)?)\b/i;

/**
 * The role an RTR is for: the posting parser on the subject (without "RTR", "Rate confirmation" and your own name),
 * then on the email's text (quote marks and bold stars taken out), else ROLE_NOT_NAMED. Never your name, never "( )".
 */
export function rtrRole(subject, text, me = config.senderName) {
  return shortRole(rawRole(subject, text, me));
}
// A subject used whole as the role ("Coforge / American Airlines - Final Round In Person Interview Senior AI Engineer"):
// keep the job title at its end. Short roles pass through.
const ROLE_NOUN = String.raw`(?:engineer|developer|scientist|architect|analyst|consultant|manager|lead|specialist|programmer|administrator|fde)s?`;
const NOT_ROLE_WORDS = /\b(?:final|round|in[\s-]+person|interview|virtual|onsite|f2f|submission|update|urgent|immediate|need|needed|requirement)\b/gi;
export function shortRole(raw) {
  // "AI/ML Developer Location: Philadelphia PA": the next label ran into the role.
  const role = raw.replace(/\s+(?:job\s+)?(?:location|client|duration|rate|visa|type)\s*[:\-–].*$/i, '').trim() || raw;
  if (role.split(/\s+/).length <= 6) return role;
  const t = role.replace(NOT_ROLE_WORDS, ' ').replace(/\s+/g, ' ');
  const senior = [...t.matchAll(new RegExp(String.raw`(?:sr|jr|senior|junior|lead|staff|principal|chief|head)\.?\s+(?:[\w/+&.-]+\s+){0,3}?${ROLE_NOUN}\b`, 'gi'))].at(-1);
  const plain = [...t.matchAll(new RegExp(String.raw`(?:[A-Za-z][\w/+&.-]*\s+){0,2}${ROLE_NOUN}\b`, 'gi'))].at(-1);
  return tidyRole((senior ?? plain)?.[0] ?? role);
}
function rawRole(subject, text, me) {
  const names = [me, ...String(me ?? '').split(/\s+/)].filter((n) => n && n.length > 2).map(escapeRegExp);
  const meRe = names.length ? new RegExp(`\\b(?:${names.join('|')})\\b`, 'gi') : null;
  const isMe = (r) => Boolean(meRe && r.replace(meRe, '').replace(/[^a-z]/gi, '').length === 0);
  let title = withoutReplyMarks(subject);
  if (meRe) title = title.replace(meRe, ' ');
  title = title.replace(SUBJECT_NOISE, ' ').replace(/\(\s*\)|\[\s*\]/g, ' ').replace(/[*#]+/g, ' ')
    .replace(/\s*(?:\|\||::|\s(?:ll|II)\s|[|_]|#{2,})\s*/g, ' - ').replace(/(?:\s*-\s*){2,}/g, ' - ');
  title = tidyRole(title);
  const body = String(text ?? '').slice(0, MAX_TEXT).replace(/^[ \t]*(?:>[ \t]?)+/gm, '').replace(/\*+/g, '');
  // A role starts with a capital ("based access controls" is a sentence's tail) and isn't you or the RTR itself.
  const ok = (r) => r && /^[A-Z0-9]/.test(r) && /[a-z]/i.test(r) && !isMe(r) && !RTR.test(r) ? r : '';
  const subjectRole = ok(tidyRole(findRole({ title, jd_text: '' })));
  if (subjectRole) return subjectRole;
  // "Job Title: Senior AI Engineer", or the RTR form's own sentence: "… to represent you … for the position of X".
  const named = ok(tidyRole(labelled(body, ROLE_LABEL).replace(/\s+(?:at|with|for)\s+.*$|\s*[(,].*$/i, '')))
    || ok(tidyRole(/represent\s+(?:me|you)\b[^\n]{0,160}?\b(?:position|role|job|opening)\s+(?:of|as|for|titled)\s+(?:an?\s+|the\s+)?([^,.;\n()]{3,60})/i.exec(body)?.[1]));
  if (named) return named;
  const bodyRole = ok(tidyRole(findRole({ title: '', jd_text: body })));
  if (bodyRole) return bodyRole;
  const head = tidyRole(title.split(/\s+-\s+/)[0]);
  if (head && (NAMES_ROLE(head) || ROLE_ISH.test(head)) && !isMe(head)) return head;
  return ROLE_NOT_NAMED;
}
export const roleKey = (role) => String(role).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// A labelled value in the RTR: "End Client: Delta Airlines", "Implementation Partner - Xebia", "for CLIENT: T-Mobile".
const labelled = (text, label) => {
  const m = new RegExp(String.raw`(?:^|[\s(|,;])(?:${label})\s*(?:name)?\s*[:\-–]+\s*([^\n|;]{2,80})`, 'im').exec(String(text ?? '').replace(/[*_]+/g, '').slice(0, MAX_TEXT));
  return m ? m[1].replace(/\s{2,}.*$|\s+(?:location|rate|duration|role|position|job)\s*[:\-–].*$/i, '').replace(/[.,\s]+$/, '').trim() : '';
};
const ROLE_LABEL = String.raw`job\s+title|position\s+title|title\s+of\s+the\s+(?:position|role)|position|role|job\s+role`;
const LOCATION_LABEL = String.raw`job\s+location|work\s+location|location`;
/** Where the job is, from a "Location:" line: "Tampa, FL and Colorado". '' when there's none. */
export function roleLocationIn(text) {
  const t = String(text ?? '').replace(/^[ \t]*(?:>[ \t]?)+/gm, '');
  const place = labelled(t, LOCATION_LABEL).replace(/\s+(?:client|duration|rate|role|position|job\s+title|visa|type)\b.*$/i, '').trim();
  // Not a place: "TBD", or the next label run in ("Exp:", "Duration: 12 months").
  const clean = place.replace(/\s*\b[A-Za-z][\w ]{0,15}:.*$/, '').trim();
  return clean && !/^(?:tbd|n\/?a|-+)$/i.test(clean) ? clean.slice(0, 60) : '';
}

/**
 * Who an RTR passed along really came from: the newest quoted header ("On Tue, Dec 15 at 8:49 PM Sachin L <s@x.com>
 * wrote:" or "From: Sachin L <s@x.com>") whose address isn't the forwarder's, yours, or automated. { address, name } or null.
 */
export function quotedOrigin(text, skip = new Set()) {
  const re = /^[ \t>]*(?:On\s[^\n]{4,200}?\s([^<>\n]*?)\s*<([^<>\s@]+@[^<>\s]+)>\s*wrote:|From:\s*([^<>\n]*?)\s*[<[](?:mailto:)?([^<>\s@\]]+@[^<>\s\]]+)[>\]])/gim;
  // Gmail wraps a long "On … <address> wrote:" line; put it back on one line first.
  const t = String(text ?? '').replace(/<\s*\n[ \t>]*/g, '<');
  for (const m of t.matchAll(re)) {
    const address = (m[2] ?? m[4]).toLowerCase();
    if (skip.has(address) || isAutomated(address)) continue;
    const name = (m[1] ?? m[3] ?? '').replace(/^.*\b(?:AM|PM|\d{1,2}:\d{2})\s*,?\s*/i, '').replace(/["']/g, '').trim();
    return { address, name };
  }
  return null;
}
