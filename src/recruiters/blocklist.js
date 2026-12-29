import { db } from '../core/db.js';
import { escapeRegExp } from '../text/patterns.js';
import { domainPart } from './address.js';

// Your Blocked list (Recruiters). A term matches the recruiter's email domain or address, the company
// name, or appears as a phrase in the JD (e.g. "acme systems" in a gmail posting's signature).
const blacklistTerms = () => db.prepare(`SELECT term FROM vendor_blacklist`).all().map(r => r.term);

// An address term (abc@cdf.com) blocks that address; a domain or name term (cdf.com, @cdf.com, cdf) blocks every
// address at a domain containing it.
function termBlocksAddress(term, address) {
  const t = term.toLowerCase().trim().replace(/^@/, '');
  if (!t) return false;
  return t.includes('@') ? address === t : domainPart(address).includes(t);
}

export function blacklistHit(job) {
  const terms = blacklistTerms();
  if (!terms.length) return '';
  const email = String(job.recruiter_email ?? job.to_email ?? '').toLowerCase().trim();
  const company = String(job.company ?? '').toLowerCase();
  const text = `${job.title ?? ''}\n${job.jd_text ?? ''}`.toLowerCase();
  for (const term of terms) {
    const t = term.toLowerCase().trim();
    if (!t) continue;
    if (termBlocksAddress(term, email)) return term;
    const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(t).replace(/\s+/g, '\\s*')}(?![a-z0-9])`, 'i');
    if (re.test(company) || re.test(text)) return term;
  }
  return '';
}

// The address-only check used at the last step (deliver) and for CC lists: an address term blocks that address;
// a domain or name term blocks every address at a matching domain.
export function blockedAddress(address) {
  const e = String(address ?? '').toLowerCase().trim();
  return blacklistTerms().find((term) => termBlocksAddress(term, e)) ?? '';
}
