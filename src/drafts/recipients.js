// Who an email can go to. Approve never assumes: Next opens a second screen where you pick the recruiter from this
// list every time, with nothing picked for you, whatever the email came from (nvoids, Dice or a JD you pasted). The list is every address
// on the posting and in the job description, plus the one the draft is addressed to now, each with the company and
// name Runner knows for it, so the wrong recruiter is easy to spot.
import { config } from '../core/config.js';
import { db } from '../core/db.js';
import { getCcEmails } from '../mail/email.js';
import { FREE_MAIL, parseVendor } from './rules.js';

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;
// Never a recruiter: job boards, placeholders.
const NOT_RECRUITER = /@(?:(?:[a-z0-9-]+\.)*(?:dice\.com|nvoids\.com)|example\.(?:com|org)|sentry\.io)$/i;

// Rejoin an address split across lines: "maya\n.rao@x.com" (next line starts with . or @), or
// "maya.\nrao@x.com" only when that line is nothing but the address fragment, so a sentence ending
// "…share resumes via Email." is never glued onto the address below it ("email.sourav@…").
export function glueLines(text) {
  return String(text ?? '').replace(/([A-Za-z0-9._%+-])[ \t]*\n\s*([.@])/g, '$1$2')
    .replace(/(^|\n)[ \t]*([A-Za-z0-9._%+-]+[.@])[ \t]*\n\s*(?=[A-Za-z0-9])/g, '$1$2');
}

/** Your own addresses (sender, mailbox, saved Cc list): never offered as the recruiter. */
const mine = () => new Set([config.gmailUser, config.senderEmail, ...config.ccEmails, ...getCcEmails()].map((s) => String(s).trim().toLowerCase()).filter(Boolean));

/** Every address in a job description, in the order they appear, lower-cased, without yours or job boards'. */
export function addressesIn(text) {
  const skip = mine();
  const seen = new Set();
  const out = [];
  for (const m of glueLines(text).matchAll(EMAIL_RE)) {
    const v = parseVendor(m[0].replace(/\.$/, ''));
    if (!v || seen.has(v.address) || skip.has(v.address) || NOT_RECRUITER.test(v.address)) continue;
    seen.add(v.address);
    out.push(v.address);
  }
  return out;
}

const KNOWN = () => db.prepare(`SELECT
    (SELECT company FROM jobs WHERE lower(recruiter_email) = ? AND coalesce(company, '') != '' ORDER BY id DESC LIMIT 1) AS company,
    (SELECT recruiter_name FROM jobs WHERE lower(recruiter_email) = ? AND coalesce(recruiter_name, '') != '' ORDER BY id DESC LIMIT 1) AS name,
    (SELECT count(*) FROM applications WHERE status = 'sent' AND lower(to_email) = ?) AS sent`);

/**
 * The recruiters this email could go to: [{ address, company, name, where, sent }]. `where` says how Runner found the
 * address (on the posting, in the job description, typed by you); `sent` is how many emails already went to it.
 * Nothing here is marked as picked: the order is only the order they were found in.
 */
export function recipientChoices(app, job = {}) {
  const posting = parseVendor(job.recruiter_email)?.address ?? '';
  const current = parseVendor(app.to_email)?.address ?? '';
  const inJd = addressesIn(job.jd_text);
  const order = [...new Set([posting, ...inJd, current].filter(Boolean))].filter((a) => !mine().has(a));
  const known = KNOWN();
  return order.map((address) => {
    const k = known.get(address, address, address) ?? {};
    const domain = address.split('@')[1];
    const company = (address === posting && job.company) || k.company || (FREE_MAIL.has(domain) ? '' : domain);
    const name = (address === posting && job.recruiter_name) || k.name || '';
    const where = [address === posting && 'on the posting', inJd.includes(address) && address !== posting && 'in the job description',
      address === current && address !== posting && !inJd.includes(address) && 'typed by you'].filter(Boolean).join(', ');
    return { address, company, name, where, sent: Number(k.sent ?? 0) };
  });
}
