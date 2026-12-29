// Reading one fetched email: who it is from and to, whether software sent it, and which words are the writer's own
// (the quoted email under a reply cut off). Shared by everything in this folder; nothing here talks to Gmail.
import { fmtLocal } from '../core/time.js';
import { cleanAddress } from '../recruiters/address.js';
import { htmlToText } from './client.js';

// Your own words only: cut the quoted email under a reply, and your signature block.
export function ownText(text) {
  const lines = String(text ?? '').replace(/\r/g, '').split('\n');
  const out = [];
  for (const l of lines) {
    if (/^\s*>/.test(l)) break;
    if (/^\s*On .{6,200}wrote:\s*$/i.test(l) || /^-{2,}\s*(?:Original|Forwarded) Message/i.test(l) || /^\s*From:\s.+@/i.test(l) || /^_{5,}/.test(l)) break;
    out.push(l);
  }
  return out.join('\n');
}

// Your part of an HTML reply: everything above Gmail's quote block / the first blockquote.
export function ownHtml(html) {
  const h = String(html ?? '');
  const cut = h.search(/<div[^>]+class="[^"]*gmail_quote|<blockquote|<div[^>]+id="(?:divRplyFwdMsg|appendonsend)"|<hr[^>]*>\s*<div[^>]*>\s*<b>From:/i);
  return cut >= 0 ? h.slice(0, cut) : h;
}

// Senders that are software, not a person: alerts, notifications, applicant-tracking systems, job boards.
const AUTOMATED_LOCAL = /^(?:no-?reply|do-?not-?reply|donotreply|reply|notifications?|notify|alerts?|jobalerts?|job-?alerts?|mailer-daemon|postmaster|bounces?|news(?:letter)?|updates?|digest|calendar-notification)\b/i;
const AUTOMATED_DOMAINS = /(?:^|\.)(?:linkedin\.com|indeed\.com|indeedemail\.com|dice\.com|glassdoor\.com|ziprecruiter\.com|monster\.com|careerbuilder\.com|myworkday\.com|myworkdayjobs\.com|greenhouse\.io|lever\.co|icims\.com|smartrecruiters\.com|google\.com|github\.com|facebookmail\.com)$/i;

export const isAutomated = (address) => {
  const [local, domain = ''] = String(address).split('@');
  return AUTOMATED_LOCAL.test(local) || AUTOMATED_DOMAINS.test(domain);
};

// Raw header lines from an IMAP fetch, as a lowercase name → value map.
export function headerMap(raw) {
  const out = {};
  for (const line of String(raw ?? '').replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}
/** The headers isBulk reads, for a fetch. */
export const BULK_HEADERS = ['list-id', 'list-unsubscribe', 'precedence', 'auto-submitted'];
export const isBulk = (headers) => Boolean(headers['list-id'] || headers['list-unsubscribe'] || /^(?:bulk|list|junk)$/i.test(headers.precedence ?? '')
  || /^auto-/i.test(headers['auto-submitted'] ?? ''));

/** A subject without its "Re:" and "Fwd:"s. */
export const withoutReplyMarks = (subject) => String(subject ?? '').replace(/^(?:\s*(?:re|fwd?|fw)\s*:\s*)+/i, '');

/** An envelope's from, to or cc list as [{ address, name }], addresses lower-cased. */
export const people = (list) => (list ?? []).map((p) => ({ address: cleanAddress(p.address), name: String(p.name ?? '').trim() }))
  .filter((p) => p.address.includes('@'));

// When it arrived, as Runner writes times; whether you wrote it; and its text, the writer's own words or all of it.
export const localTime = (m) => fmtLocal(new Date(m.internalDate ?? Date.now()));
export const fromMe = (m, mine) => mine.has(people(m.envelope?.from)[0]?.address ?? '');
export const ownWords = (body) => ownText(body.plain || htmlToText(ownHtml(body.html)));
export const plainOf = (body) => body.plain || htmlToText(body.html);
