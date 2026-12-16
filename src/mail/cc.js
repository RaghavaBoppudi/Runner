// Who is Cc'd on your recruiter emails (Settings → Cc; CC_EMAILS in .env is the starting list), and which addresses
// are yours, so none of them is ever taken for a recruiter.
import { config } from '../core/config.js';
import { getState, setState, logEvent } from '../core/db.js';
import { blockedAddress } from '../matching/filters.js';

// Everyone CC'd on a recruiter email, minus the recipient themself.
export function getCcEmails() {
  const saved = getState('cc_emails');
  const value = saved === null ? config.ccEmails.join(',') : saved;
  return value.split(',').map(s => s.trim()).filter(Boolean);
}

export function setCcEmails(raw) {
  const unique = normalizeCcEmails(raw);
  const blocked = unique.find(c => blockedAddress(c));
  if (blocked) throw new Error(`${blocked} is on your Blocked list, so it can't be CC'd.`);
  setState('cc_emails', unique.join(','));
  logEvent('info', 'cc_updated', null, `Dashboard CC list updated (${unique.length} recipient${unique.length === 1 ? '' : 's'})`);
  return { emails: unique };
}

export function normalizeCcEmails(raw) {
  if (typeof raw !== 'string' || raw.length > 2000) throw new Error('Enter up to 25 email addresses, separated by commas.');
  const addresses = raw.split(/[;,\n]/).map(s => s.trim()).filter(Boolean);
  if (addresses.length > 25) throw new Error('You can add up to 25 CC email addresses.');
  const valid = /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?)+$/i;
  const invalid = addresses.find(address => !valid.test(address));
  if (invalid) throw new Error(`“${invalid}” doesn’t look like a valid email address.`);
  return [...new Map(addresses.map(address => [address.toLowerCase(), address])).values()];
}

export function ccFor(to) {
  return getCcEmails().filter(c => c.toLowerCase() !== String(to).trim().toLowerCase());
}

/** Your own addresses (mailbox, sender, Cc list), lower-cased: never a recruiter. */
export const ownAddresses = () => new Set([config.mailUser, config.senderEmail, ...config.ccEmails, ...getCcEmails()]
  .map((s) => String(s ?? '').trim().toLowerCase()).filter(Boolean));
