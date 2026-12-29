// A saved resume ranking: every resume's score for one job and the skills it matched, best first (rank.js makes it).
// Emails (applications) and postings (jobs) both carry one in ranking_json.
import { existsSync } from 'node:fs';
import { db } from '../core/db.js';
import { now } from '../core/time.js';
import { listResumeFiles } from './resume-library.js';

export const rankingOf = (row) => JSON.parse(row.ranking_json || '[]');
/** One resume's entry in an email's ranking, or a bare entry when that resume wasn't ranked. */
export const rankingEntry = (app, folder) => rankingOf(app).find((r) => r.folder === folder) ?? { folder, matched: [] };

/** What the minimum match (Settings) is held against: the share of the job's skills a resume names. */
export const keywordFit = (entry) => entry.keyword ?? entry.score;

/** Keep a ranking on a posting that gets no email draft. */
export function saveJobRanking(jobId, ranked, method) {
  db.prepare(`UPDATE jobs SET match_score = ?, match_method = ?, ranking_json = ?, updated_at = ? WHERE id = ?`)
    .run(ranked[0].score, method, JSON.stringify(ranked), now(), jobId);
}

// The resume names in the folder right now, for liveRanking.
export const libraryNames = () => new Set(listResumeFiles().map(f => f.folder));

// A ranking is saved when a job is matched (a draft's Resume menu, a Dice posting's pick), so it still lists a resume you
// have since deleted from the folder until a re-match reaches that job: Rescan resumes works through drafts in the
// background, and skips postings outside Recent listings only. Read rankings through this so a deleted resume never
// shows up again or gets picked. Uploaded resumes stay while their file does.
export function liveRanking(ranking, names = libraryNames()) {
  return (ranking ?? []).filter(r => (r.uploaded ? Boolean(r.path) && existsSync(r.path) : names.has(r.folder)));
}
