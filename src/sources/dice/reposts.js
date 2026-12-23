// Vendors repost the same Dice job about once a day, each time under a new Dice id. This folds those copies into one.
//
// A copy is the same company, the same listed place and the same description, word for word. "Mostly alike" is not
// enough here: one company's separate openings often differ only by a job number and the pay.
import { config } from '../../core/config.js';
import { db, fmtLocal } from '../../core/db.js';

const words = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const place = (s) => (/\bremote\b/i.test(s ?? '') ? 'remote' : words(s));
const copyKey = (job) => (words(job.jd_text) ? [words(job.company), place(job.location_listed), words(job.jd_text)].join('|') : `#${job.id}`);
const postedAt = (job) => Date.parse(job.posted_utc ?? '') || Date.parse(String(job.scraped_at).replace(' ', 'T')) || 0;

export const isSkippedByYou = (job) => job.status === 'skipped' && job.status_reason === 'Skipped by you';
const isHandled = (job) => job.status === 'applied_site' || isSkippedByYou(job);

/** Every copy of these jobs Runner has read, the jobs themselves included: Map(copy key → jobs, newest posting first). */
function copiesOf(jobs) {
  const hashes = [...new Set(jobs.map((j) => j.jd_hash).filter(Boolean))];   // the hash finds candidates; the key decides
  const rows = db.prepare(`SELECT id, company, location_listed, jd_text, posted_utc, scraped_at, status, status_reason, updated_at
                           FROM jobs WHERE source = 'dice' AND jd_hash IN (SELECT value FROM json_each(?))`).all(JSON.stringify(hashes));
  const groups = new Map();
  for (const row of rows) {
    const key = copyKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  for (const group of groups.values()) group.sort((a, b) => postedAt(b) - postedAt(a) || b.id - a.id);
  return groups;
}

/** This job's other copies. */
export const otherCopies = (job) => [...copiesOf([job]).values()].flat().filter((c) => c.id !== job.id && copyKey(c) === copyKey(job));

/**
 * Jobs waiting for you, one row per job: { fresh, reposts }. Each row gains `times` (how often it was posted) and
 * `first_posted` (ms). reposts are jobs you applied to or skipped lately and that were posted again since; their
 * `handled` is the copy you dealt with. Copies older than the one you dealt with are in neither.
 */
export function foldReposts(jobs) {
  const groups = copiesOf(jobs);
  const cutoff = fmtLocal(new Date(Date.now() - config.sameJobDays * 86_400_000));
  const fresh = [], reposts = [], seen = new Set();
  for (const job of [...jobs].sort((a, b) => postedAt(b) - postedAt(a) || b.id - a.id)) {
    const key = copyKey(job);
    if (seen.has(key)) continue;
    seen.add(key);
    const copies = groups.get(key) ?? [job];
    const row = { ...job, times: copies.length, first_posted: postedAt(copies.at(-1)) };
    const handled = copies.filter((c) => isHandled(c) && c.updated_at >= cutoff);
    if (!handled.length) fresh.push(row);
    else if (postedAt(job) > postedAt(handled[0])) {
      reposts.push({ ...row, handled: handled.reduce((a, b) => (b.updated_at > a.updated_at ? b : a)) });
    }
  }
  return { fresh, reposts };
}
