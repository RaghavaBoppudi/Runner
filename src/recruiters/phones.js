// Phone numbers you typed for a recruiter: on Submissions, on the recruiter's page, or while adding a job description.
// Kept by address, apart from the ones Runner reads (recruiter_phones in gmail/conversations.js, jobs.recruiter_phone), so a Gmail
// read never overwrites yours. Yours is shown everywhere until you clear it; then the number Runner read shows again.
import { db, logEvent } from '../core/db.js';
import { now } from '../core/time.js';
import { cleanAddress } from './address.js';

db.exec(`
CREATE TABLE IF NOT EXISTS recruiter_phones_typed (
  address     TEXT PRIMARY KEY,                   -- recruiter address, lowercase
  phone       TEXT NOT NULL,                      -- as cleanPhone writes it
  updated_at  TEXT NOT NULL
);`);

/**
 * A typed number, written the way Runner writes the ones it reads: "(212) 555-0123 ext. 45". One outside the US and
 * Canada needs its country code and keeps your spacing: "+91 98765 43210". '' for an empty box; throws when it can't
 * be a phone number.
 */
export function cleanPhone(value) {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!text) return '';
  const [, main, ext = ''] = /^(.*?)(?:[\s,;]*(?:extension|extn|ext|x|#)[\s.:#-]*(\d{1,6}))?$/i.exec(text);
  const digits = main.replace(/\D/g, '');
  const tail = ext && ` ext. ${ext}`;
  if (/^\+?[\d\s().-]+$/.test(main)) {
    const us = /^1?([2-9]\d{2})(\d{3})(\d{4})$/.exec(digits);
    if (us && (!main.startsWith('+') || digits.length === 11)) return `(${us[1]}) ${us[2]}-${us[3]}${tail}`;
    if (/^\+(?!1)/.test(main) && digits.length >= 8 && digits.length <= 15) return `${main.trim()}${tail}`;
  }
  throw new Error(`“${text.slice(0, 40)}” doesn't look like a phone number. Type 10 digits, or start with + and the country code.`);
}

const typed = db.prepare(`SELECT phone FROM recruiter_phones_typed WHERE address = ?`);
/** The number you typed for this recruiter, or ''. */
export const typedPhoneFor = (address) => typed.get(cleanAddress(address))?.phone ?? '';

/** Saves the number you typed for a recruiter; '' clears it. Returns the number as saved. */
export function setTypedPhone(address, value) {
  const a = cleanAddress(address);
  if (!/^[^\s@]+@[^\s@]+$/.test(a)) throw new Error('A phone number is saved under the recruiter\'s email: add their email first.');
  const phone = cleanPhone(value);
  if (phone === typedPhoneFor(a)) return phone;
  if (phone) {
    db.prepare(`INSERT INTO recruiter_phones_typed (address, phone, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(address) DO UPDATE SET phone = excluded.phone, updated_at = excluded.updated_at`).run(a, phone, now());
  } else db.prepare(`DELETE FROM recruiter_phones_typed WHERE address = ?`).run(a);
  logEvent('info', 'recruiter_phone', null, phone ? `You set: ${a}'s phone is ${phone}` : `Cleared the phone you set for ${a}`);
  return phone;
}
