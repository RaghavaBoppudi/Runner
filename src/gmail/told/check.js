// Does this draft's job contradict where you told the recruiter you live? (store.js has what you told them.)
import { db } from '../../core/db.js';
import { FREE_MAIL } from '../../recruiters/address.js';
import { escapeRegExp } from '../../text/patterns.js';
import { jobPlaces, samePlace } from '../../text/place.js';
import { gmailLink } from '../client.js';
import { toldFor } from './store.js';

const CITY_OF = (p) => String(p).split(',')[0].trim().toLowerCase();

// The sentence to add: "I'm currently based in Dallas, TX."
export const toldLine = (place) => `I'm currently based in ${place}.`;

// Someone else at the same company you told a different place, newest first, or null. Personal mailboxes aren't companies.
function toldColleague(address, place) {
  const a = String(address ?? '').trim().toLowerCase(), domain = a.split('@')[1] ?? '';
  if (!domain || FREE_MAIL.has(domain)) return null;
  return db.prepare(`SELECT * FROM told_locations WHERE address != ? AND substr(address, instr(address, '@') + 1) = ? ORDER BY said_at DESC`).all(a, domain)
    .find((r) => !samePlace(r.place, place)) ?? null;
}

// { told, jobPlace, differs, already, colleague, link } — differs only when the job names places, can't be done
// remotely, and none of its places is the one you gave.
export function toldCheck(app, job) {
  const told = toldFor(app.to_email);
  if (!told) return null;
  const places = jobPlaces(job);
  const differs = places.length > 0 && !places.some((p) => samePlace(told.place, p));
  const already = new RegExp(String.raw`(?<![a-z])${escapeRegExp(CITY_OF(told.place))}(?![a-z])`, 'i').test(String(app.body ?? ''));
  return { told, jobPlace: places[0] ?? '', differs, already, colleague: toldColleague(app.to_email, told.place), link: gmailLink(told.message_id) };
}
