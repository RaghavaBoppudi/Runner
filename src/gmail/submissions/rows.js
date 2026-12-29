// The rows the Submissions page, its CSV and the evaluation script show, put together from the saved RTRs.
import { db } from '../../core/db.js';
import { DAY, parseLocal } from '../../core/time.js';
import { ccSet } from '../../mail/cc.js';
import { companyDomain } from '../../recruiters/address.js';
import { typedPhoneFor } from '../../recruiters/phones.js';
import { gmailPhoneFor } from '../conversations.js';
import { toldHistory } from '../told/store.js';
import { ROLE_NOT_NAMED } from './rtr.js';

const clientFor = db.prepare(`SELECT n.ip_client FROM submission_threads t JOIN submission_notes n ON n.thread_id = t.thread_id
                             WHERE t.submission_id = ? ORDER BY n.updated_at DESC LIMIT 1`);

const daysApart = (a, b) => Math.abs(parseLocal(a) - parseLocal(b)) / DAY;

/** Marks each row by your Cc list: via a recruiter of yours (shown as the vendor it came from), or that recruiter's own. */
function sortByCc(r, cc) {
  Object.assign(r, { via: '', recruiter: false });
  if (!cc.has(r.sender)) return r;
  if (r.origin && !cc.has(r.origin)) return Object.assign(r, { via: r.sender_name || r.sender, sender: r.origin, sender_name: r.origin_name || '' });
  r.recruiter = true;
  return r;
}

const UNNAMED = ROLE_NOT_NAMED.toLowerCase();
// Two role keys that may be one role: one's words inside the other's ("AI Engineer" / "Senior AI Engineer"), or either names none.
const baseRole = (r) => r.role_key.replace(/ via .*$/, '').replace(/ #.*$/, '');
function alikeRoles(x, y) {
  const a = baseRole(x), b = baseRole(y);
  return a === UNNAMED || b === UNNAMED || ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `);
}
const sameCompany = (a, b) => Boolean(companyDomain(a.sender)) && companyDomain(a.sender) === companyDomain(b.sender);

/** Leaves out the rows another row already covers, matched loosely, within two weeks. */
function withoutRepeats(rows) {
  const directs = rows.filter((r) => !r.via);
  const rtrs = rows.filter((r) => !r.no_rtr);
  // A passed-on RTR whose vendor also wrote to you directly about that role: keep the direct one.
  const passedOnToo = (r) => r.via && directs.some((d) => d.sender === r.sender && daysApart(d.last_at, r.last_at) <= 14 && alikeRoles(d, r));
  // A vendor you sent documents to, found in your sent mail, whose RTR did come: that RTR's row has it.
  const rtrCame = (r) => r.no_rtr && rtrs.some((d) => (d.sender === r.sender || sameCompany(d, r)) && daysApart(d.first_at, r.first_at) <= 14);
  return rows.filter((r) => !passedOnToo(r) && !rtrCame(r));
}

/**
 * Your recruiter's RTR that doesn't quote the vendor ("Re: Rate Confirmation"), and the vendor you sent your details
 * and documents to that same day or two: one submission. Joined only when each has just the one match, so a busy day
 * doesn't pair the wrong two.
 */
function joinWithVendors(rows, cc) {
  const near = (a, b) => daysApart(a.first_at, b.first_at) <= 2;
  const own = rows.filter((r) => r.recruiter);
  const sentOnly = rows.filter((r) => r.no_rtr && !cc.has(r.sender));
  const joined = new Set();
  for (const s of sentOnly) {
    const matches = own.filter((o) => near(o, s));
    if (matches.length !== 1 || sentOnly.filter((x) => near(matches[0], x)).length !== 1) continue;
    const o = matches[0];
    joined.add(o);
    Object.assign(s, { via: o.sender_name || o.sender, status: String(s.status || 'No RTR').replace(/^No RTR/, 'RTR sent'), rtr_count: o.rtr_count,
      first_at: o.first_at < s.first_at ? o.first_at : s.first_at });
    if (s.role === ROLE_NOT_NAMED && !s.role_found) s.role_found = o.role_found || null;
  }
  return rows.filter((r) => !joined.has(r));
}

/** What the page shows for one row: the rules' reading, with Claude's (when it's on) where the rules found nothing. */
function fillIn(r) {
  // On a passed-on RTR the signature is your recruiter's, not the vendor's this row shows. A number you typed wins.
  r.phone_read = (r.via ? null : r.phone) || gmailPhoneFor(r.sender)?.phone || null;
  r.phone = typedPhoneFor(r.sender) || r.phone_read;
  r.ip_client = clientFor.get(r.id)?.ip_client ?? '';
  const ai = r.ai ? JSON.parse(r.ai) : null;
  r.role_rules = r.role_found || r.role;
  r.role_shown = r.role_rules !== ROLE_NOT_NAMED ? r.role_rules : ai?.role || r.role_rules;
  r.role_location_shown = r.role_location || ai?.role_location || r.job_location || '';
  if (!r.told) {
    const upTo = r.docs_at ?? r.last_at;
    const earlier = toldHistory(r.sender).find((t) => (t.said_at ?? '') <= upTo);
    if (earlier) Object.assign(r, { told: earlier.place, told_source: 'an earlier email' });
    else if (ai?.location_told) Object.assign(r, { told: ai.location_told, told_source: 'Claude' });
  }
  r.link_message_id = r.docs_message_id || r.message_id;
  return r;
}

/**
 * Every RTR, newest first, sorted by your Cc list as it is right now (so adding or removing a recruiter in Settings
 * re-sorts at once, nothing is read again):
 *   rows            every submission. One your recruiter passed on from another vendor shows as that vendor, "via"
 *                   your recruiter; one that is your recruiter's own is counted too, marked `recruiter`. role_shown,
 *                   role_location_shown, told: the rules' reading, Claude's where the rules found nothing.
 *   fromRecruiters  the rows that are your recruiters' own
 * Where your reply didn't say where you live, the newest place you told that sender in any email up to then.
 */
export function submissionRows(cc = ccSet()) {
  const all = db.prepare(`SELECT * FROM submissions ORDER BY last_at DESC, id DESC`).all().map((r) => sortByCc(r, cc));
  const rows = joinWithVendors(withoutRepeats(all), cc).map(fillIn);
  return { rows, fromRecruiters: rows.filter((r) => r.recruiter) };
}
