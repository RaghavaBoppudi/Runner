// Who a recruiter is: reading an address, and telling whether two addresses are the same vendor.
import { domainToASCII } from 'node:url';

/** An address as Runner compares and stores it. */
export const cleanAddress = (raw) => String(raw ?? '').trim().toLowerCase();

/** The part after the @, or ''. */
export const domainPart = (address) => String(address).split('@')[1] ?? '';

export function parseVendor(raw) {
  const m = /([^\s<>"'():;,]+)@([^\s<>"'():;,]+)/.exec(String(raw ?? '').replace(/^mailto:/i, ''));
  if (!m) return null;
  const local = m[1].toLowerCase();
  const domain = (domainToASCII(m[2].toLowerCase().replace(/\.$/, '')) || m[2].toLowerCase());
  if (!/\./.test(domain)) return null;
  return { local, domain, address: `${local}@${domain}` };
}

// Free mailboxes are people, not companies: for these only the exact address counts as "the same vendor".
export const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'ymail.com', 'rocketmail.com', 'aol.com', 'icloud.com', 'me.com', 'mac.com', 'protonmail.com', 'proton.me', 'zoho.com', 'rediffmail.com', 'gmx.com', 'yandex.com', 'mail.com', 'googlegroups.com']);
// Two parsed vendors are one recruiter: the same address, or the same company domain (never a free-mail domain).
export const sameVendor = (a, b) => Boolean(a && b && (a.address === b.address || (a.domain === b.domain && !FREE_MAIL.has(a.domain))));

// Their company's domain (a colleague of the RTR's sender counts as the same vendor); '' for gmail.com and the like.
export const companyDomain = (address) => { const d = domainPart(address); return FREE_MAIL.has(d) ? '' : d; };
