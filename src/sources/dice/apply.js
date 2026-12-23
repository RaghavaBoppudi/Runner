// Dice jobs with no recruiter email: the resume picked for each, the Apply on Dice list, and what you do with one.
import { resolve, sep } from 'node:path';
import { config } from '../../core/config.js';
import { db, getJob, logEvent, now, setJobStatus } from '../../core/db.js';
import { recentSql } from '../../core/listing-window.js';
import { openInFirefox, revealInFinder } from '../../core/mac.js';
import { classify } from '../../matching/filters.js';
import { rankResumes } from '../../matching/rank.js';
import { liveRanking } from '../../matching/resume-library.js';
import { isDiceJobUrl } from './parse.js';
import { foldReposts, isSkippedByYou, otherCopies } from './reposts.js';

// A Dice job with no recruiter email: rank your resumes and put it in Apply on Dice, or in Low resume fit when even the
// best one matches too little. Returns the status it set and the resume it picked.
export async function fileForApply(job, verdict) {
  const { ranked, method, jdSkills } = await rankResumes(job.jd_text || job.title, job.title);
  if (!ranked.length) { setJobStatus(job.id, 'no_resume', 'no resumes in your resume folder'); return { status: 'no_resume' }; }
  const best = ranked[0];
  const fit = best.keyword ?? best.score;
  db.prepare(`UPDATE jobs SET match_score = ?, match_method = ?, ranking_json = ?, updated_at = ? WHERE id = ?`).run(best.score, method, JSON.stringify(ranked), now(), job.id);
  if (jdSkills.length >= config.minJdSkills && fit < config.minMatchScore) {
    setJobStatus(job.id, 'low_match', `best resume (${best.folder}) matches ${fit}% (minimum ${config.minMatchScore}%)`);
    return { status: 'low_match', folder: best.folder };
  }
  setJobStatus(job.id, 'dice_apply', `best resume: ${best.folder} (${best.score}%)${verdict.flags.length ? ` · ${verdict.flags.join(' · ')}` : ''}`);
  return { status: 'dice_apply', folder: best.folder };
}

// Rescan resumes: re-score every Apply on Dice / Low resume fit posting against the resume folder as it is now. A check
// never revisits a job it already knows, so without this a posting keeps the match it got when it was first read.
// no_resume is included: it only means the folder was empty when the job was read. Filters are re-applied too.
// Recent listings only: older postings are hidden on Boards, so they aren't re-scored either.
export async function resyncDiceMatches() {
  const recent = recentSql();
  const rows = db.prepare(`SELECT * FROM jobs WHERE source = 'dice' AND status IN ('dice_apply', 'low_match', 'no_resume') AND ${recent.sql}`).all(...recent.params);
  let changed = 0;
  for (const job of rows) {
    const verdict = classify(job);
    if (!verdict.keep) { setJobStatus(job.id, 'filtered_out', verdict.reason); changed++; continue; }
    const before = JSON.parse(job.ranking_json ?? '[]')[0]?.folder;
    const { status, folder } = await fileForApply(job, verdict);
    if (status !== job.status || folder !== before) changed++;
  }
  if (rows.length) logEvent('info', 'dice_resync', null, `Rescan resumes: re-scored ${rows.length} Dice posting(s) in Apply on Dice / Low resume fit, ${changed} changed`);
  return { changed };
}

// ── What you do with an "Apply on Dice" job ─────────────────────────────────────

function diceJob(id) {
  const job = getJob(id);
  if (!job || job.source !== 'dice' || !isDiceJobUrl(job.url)) throw new Error('Not a Dice job');
  return job;
}

function resumeReason(job) {
  const best = liveRanking(JSON.parse(job.ranking_json ?? '[]'))[0];
  return best ? `best resume: ${best.folder} (${best.score}%)` : 'to apply on Dice';
}

export function markDice(id, what) {
  const job = diceJob(id);
  const to = { applied: ['applied_site', 'You applied on Dice'], skip: ['skipped', 'Skipped by you'], undo: ['dice_apply', job.status_reason] }[what];
  if (!to) throw new Error('Unknown action');
  if (!['dice_apply', 'applied_site', 'skipped'].includes(job.status)) throw new Error('This job is no longer in the Apply on Dice list');
  if (what === 'undo') {
    to[1] = resumeReason(job);
    // Restore brings the job back, so no other copy you skipped may keep it out of the list.
    if (isSkippedByYou(job)) for (const copy of otherCopies(job).filter(isSkippedByYou)) setJobStatus(copy.id, 'dice_apply', resumeReason(getJob(copy.id)));
  }
  setJobStatus(job.id, to[0], to[1]);
  logEvent('info', `dice_${what}`, job.id, `${job.title} (${job.company || 'Dice'}): ${what === 'applied' ? 'marked applied' : what === 'skip' ? 'skipped' : 'back in Apply on Dice'}`);
}

export const openDiceJob = (id) => openInFirefox(diceJob(id).url);

// Shows the picked resume in Finder, so it's one drag into Dice's upload box.
export function revealDiceResume(id) {
  const best = liveRanking(JSON.parse(diceJob(id).ranking_json ?? '[]'))[0];
  if (!best?.path) throw new Error('No resume picked for this job: its resume was deleted from your folder. Run Rescan resumes.');
  const file = resolve(best.path), dir = resolve(config.resumesDir);
  if (!file.startsWith(dir + sep)) throw new Error('That resume is not in your resume folder');
  return revealInFinder(file);
}

/** What Boards lists: rows to apply to, reposts of jobs you already dealt with (reposts.js), and the ones you finished. */
export function diceApplyList() {
  const recent = recentSql();   // Recent listings only: older postings are hidden, not changed
  const open = db.prepare(`SELECT * FROM jobs WHERE source = 'dice' AND status = 'dice_apply' AND ${recent.sql}
                           ORDER BY coalesce(posted_utc, scraped_at) DESC, id DESC`).all(...recent.params);
  const applied = db.prepare(`SELECT * FROM jobs WHERE source = 'dice' AND status = 'applied_site' AND updated_at >= date('now','localtime') ORDER BY updated_at DESC`).all();
  // Jobs you skipped, most recent skip first, so a Restore always lands back in it.
  const skipped = db.prepare(`SELECT * FROM jobs WHERE source = 'dice' AND status = 'skipped' AND status_reason = 'Skipped by you' AND ${recent.sql}
                              ORDER BY updated_at DESC, id DESC`).all(...recent.params);
  const { fresh, reposts } = foldReposts(open);
  return { rows: fresh, reposts, applied, skipped };
}
