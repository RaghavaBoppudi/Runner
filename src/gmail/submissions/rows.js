// The rows the Submissions page, its CSV and the evaluation script show, put together from the saved RTRs.
import { db } from '../../core/db.js';
import { ccSet } from '../../mail/cc.js';
import { companyDomain } from '../../recruiters/address.js';
import { typedPhoneFor } from '../../recruiters/phones.js';
import { gmailPhoneFor } from '../conversations.js';
import { toldHistory } from '../told/store.js';

const clientFor = db.prepare(`SELECT n.ip_client FROM submission_threads t JOIN submission_notes n ON n.thread_id = t.thread_id
                             WHERE t.submission_id = ? ORDER BY n.updated_at DESC LIMIT 1`);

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
  const all = db.prepare(`SELECT * FROM submissions ORDER BY last_at DESC, id DESC`).all();
  const rows = [];
  for (const r of all) {
    r.via = '';
    r.recruiter = false;
    if (cc.has(r.sender)) {
      if (r.origin && !cc.has(r.origin)) Object.assign(r, { via: r.sender_name || r.sender, sender: r.origin, sender_name: r.origin_name || '' });
      else r.recruiter = true;
    }
    rows.push(r);
  }
  // A passed-on RTR whose vendor also wrote to you directly about that role is the same submission: keep the direct one.
  // Matched loosely: within two weeks, and one role's words inside the other's ("AI Engineer" / "Senior AI Engineer"),
  // or either names none.
  const days = (a, b) => Math.abs(Date.parse(a.replace(' ', 'T')) - Date.parse(b.replace(' ', 'T'))) / 86_400_000;
  const base = (r) => r.role_key.replace(/ via .*$/, '').replace(/ #.*$/, '');
  const alike = (a, b) => a === 'role not named' || b === 'role not named' || ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `);
  const directs = rows.filter((r) => !r.via);
  const rtrs = rows.filter((r) => !r.no_rtr);
  // A vendor you sent documents to, found in your sent mail, whose RTR came within two weeks: that RTR's row has it.
  const kept = rows.filter((r) => !r.via || !directs.some((d) => d.sender === r.sender && days(d.last_at, r.last_at) <= 14 && alike(base(d), base(r))))
    .filter((r) => !r.no_rtr || !rtrs.some((d) => (d.sender === r.sender || (companyDomain(r.sender) && companyDomain(d.sender) === companyDomain(r.sender)))
      && days(d.first_at, r.first_at) <= 14));
  // Your recruiter's RTR that doesn't quote the vendor ("Re: Rate Confirmation"), and the vendor you sent your details
  // and documents to that same day or two: one submission. Joined only when each has just the one match, so a busy
  // day doesn't pair the wrong two.
  const near = (a, b) => days(a.first_at, b.first_at) <= 2;
  const own = kept.filter((r) => r.recruiter);
  const sentOnly = kept.filter((r) => r.no_rtr && !cc.has(r.sender));
  const joined = new Set();
  for (const s of sentOnly) {
    const matches = own.filter((o) => near(o, s));
    if (matches.length !== 1 || sentOnly.filter((x) => near(matches[0], x)).length !== 1) continue;
    const o = matches[0];
    joined.add(o.id);
    Object.assign(s, { via: o.sender_name || o.sender, status: String(s.status || 'No RTR').replace(/^No RTR/, 'RTR sent'), rtr_count: o.rtr_count,
      first_at: o.first_at < s.first_at ? o.first_at : s.first_at });
    if (s.role === 'Role not named' && !s.role_found) s.role_found = o.role_found || null;
  }
  for (let i = kept.length - 1; i >= 0; i--) if (joined.has(kept[i].id)) kept.splice(i, 1);
  for (const r of kept) {
    // On a passed-on RTR the signature is your recruiter's, not the vendor's this row shows. A number you typed wins.
    r.phone_read = (r.via ? null : r.phone) || gmailPhoneFor(r.sender)?.phone || null;
    r.phone = typedPhoneFor(r.sender) || r.phone_read;
    r.ip_client = clientFor.get(r.id)?.ip_client ?? '';
    // What the page shows: the rules' reading, with Claude's (when it's on) where the rules found nothing.
    const ai = r.ai ? JSON.parse(r.ai) : null;
    r.role_rules = r.role_found || r.role;
    r.role_shown = r.role_rules !== 'Role not named' ? r.role_rules : ai?.role || r.role_rules;
    r.role_location_shown = r.role_location || ai?.role_location || r.job_location || '';
    if (!r.told) {
      const upTo = r.docs_at ?? r.last_at;
      const earlier = toldHistory(r.sender).find((t) => (t.said_at ?? '') <= upTo) ?? null;
      if (earlier) Object.assign(r, { told: earlier.place, told_source: 'an earlier email' });
      else if (ai?.location_told) Object.assign(r, { told: ai.location_told, told_source: 'Claude' });
    }
    r.link_message_id = r.docs_message_id || r.message_id;
  }
  return { rows: kept, fromRecruiters: kept.filter((r) => r.recruiter) };
}
