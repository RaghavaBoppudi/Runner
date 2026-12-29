// Who is Cc'd on your recruiter emails (Settings → Cc), and which addresses
// are yours, so none of them is ever taken for a recruiter.
import { config } from '../core/config.js';
import { getState, logEvent, setState } from '../core/db.js';
import { cleanAddress } from '../recruiters/address.js';
import { blockedAddress } from '../recruiters/blocklist.js';

// Everyone CC'd on a recruiter email, minus the recipient themself.
export function getCcEmails() {
  return getState('cc_emails', '').split(',').map(s => s.trim()).filter(Boolean);
}

/** The Cc list as it will be saved; throws with what to fix. */
export function checkCcEmails(raw) {
  const unique = normalizeCcEmails(raw);
  const blocked = unique.find(c => blockedAddress(c));
  if (blocked) throw new Error(`${blocked} is on your Blocked list, so it can't be CC'd.`);
  return unique;
}

export function setCcEmails(raw) {
  const unique = checkCcEmails(raw);
  setState('cc_emails', unique.join(','));
  logEvent('info', 'cc_updated', null, `Dashboard CC list updated (${unique.length} recipient${unique.length === 1 ? '' : 's'})`);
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

export const ccFor = (to) => getCcEmails().filter(c => c.toLowerCase() !== cleanAddress(to));

/** The Cc picked when an email was approved, or (one approved before that was asked) your saved list. */
export const ccOf = (app) => (typeof app.cc_emails === 'string' ? splitCc(app.cc_emails) : ccFor(app.to_email));
/** A stored Cc list as addresses. */
export const splitCc = (stored) => String(stored ?? '').split(',').filter(Boolean);

/** Your own addresses (mailbox, sender, Cc list), lower-cased: never a recruiter. */
export const ownAddresses = () => new Set([config.mailUser, config.senderEmail, ...getCcEmails()]
  .map(cleanAddress).filter(Boolean));

export const ccSet = () => new Set(getCcEmails().map(cleanAddress));
