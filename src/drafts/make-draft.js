// A posting becomes a draft: match the resumes, write the email, and leave it in Ready for you. Shared by nvoids, Dice and
// the JDs you paste.
import { config } from '../core/config.js';
import { db, getJob, logEvent, setJobStatus } from '../core/db.js';
import { now } from '../core/time.js';
import { buildDraft } from '../mail/compose.js';
import { classify } from '../matching/filters.js';
import { rankResumes } from '../matching/rank.js';
import { keywordFit, saveJobRanking } from '../matching/ranking.js';
import { blacklistHit } from '../recruiters/blocklist.js';
import { lockFor, lockLabel } from '../recruiters/locks.js';
import { sameJdAtVendor } from './repeats.js';

// A JD you pasted (manual: true) is one you chose yourself, so it is never dropped: what would have skipped an nvoids
// posting (W2-only, not AI/ML, low resume fit) becomes a warning on the draft instead.
// force: you chose "Apply anyway" on a low-fit posting, so the minimum match is not applied (shown as a warning instead).
export async function makeDraft(job, verdict, { manual = false, matchResult, force = false } = {}) {
  const id = job.id;
  const { ranked, method, jdSkills } = matchResult ?? await rankResumes(job.jd_text || job.title, job.title);
  if (!ranked.length) { setJobStatus(id, 'no_resume', 'no resumes in your resume folder'); logEvent('error', 'no_resume', id, 'No resumes found — check the resume folder in Settings'); return null; }

  const thin = jdSkills.length < config.minJdSkills;
  const lock = lockFor(job.recruiter_email);
  const prior = lock ? null : sameJdAtVendor(job.recruiter_email, job);
  let chosen = ranked[0];
  if (lock) {
    // A permanent lock beats matching: draft with the locked resume from the start.
    chosen = ranked.find(r => r.folder === lock.resume_folder) ?? chosen;
  } else if (prior && ranked.some(r => r.folder === prior.folder)) {
    // The vendor company already has a resume for this job: stay consistent (the draft's company box says so).
    chosen = ranked.find(r => r.folder === prior.folder);
  } else if (!thin && keywordFit(chosen) < config.minMatchScore) {
    if (!manual && !force) {
      const reason = `best resume (folder ${chosen.folder}) scored ${chosen.score}% (${keywordFit(chosen)}% keyword coverage; minimum ${config.minMatchScore}%)`;
      saveJobRanking(id, ranked, method);
      setJobStatus(id, 'low_match', reason);
      logEvent('info', 'low_match', id, `${job.title}: ${reason}; no draft`);
      return null;
    }
    verdict.flags.push(force
      ? `Added with Apply Anyway: your best resume (${chosen.folder}) matches ${keywordFit(chosen)}% of this job, below your ${config.minMatchScore}% minimum`
      : `Low match: your best resume (${chosen.folder}) matches only ${keywordFit(chosen)}% of this job (Runner skips nvoids posts below ${config.minMatchScore}%)`);
  }

  const draft = buildDraft(job, chosen, { thin });
  const t = now();
  db.prepare(`INSERT OR IGNORE INTO applications (job_id, resume_folder, resume_path, match_score, match_method, ranking_json, to_email, subject, auto_subject, body, auto_body,
                                                  location, flags_json, thin, locked, status, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`)
    .run(id, chosen.folder, chosen.path, chosen.score, method, JSON.stringify(ranked), job.recruiter_email, draft.subject, draft.subject, draft.body, draft.body,
         draft.location, JSON.stringify(verdict.flags), thin ? 1 : 0, lock ? 1 : 0, t, t);
  const why = lock ? `LOCKED to folder ${chosen.folder} (${lockLabel(lock)})` : `best resume: folder ${chosen.folder} (${chosen.score}%)`;
  setJobStatus(id, 'pending_approval', why);
  logEvent('info', 'drafted', id, `${manual ? `MANUAL #${id} ` : ''}${job.title} — ${verdict.reason}. Draft → ${job.recruiter_email}, ${why}${thin ? ', THIN JD' : ''}${verdict.flags.length ? `, ${verdict.flags.length} warning(s)` : ''}`,
    { ranking: ranked.map(r => ({ folder: r.folder, score: r.score })), flags: verdict.flags, manual });
  return db.prepare(`SELECT * FROM applications WHERE job_id = ?`).get(id);
}

// Apply Anyway (Postings → Low resume fit): draft a low-fit posting with your best resume, whatever its match.
// It still waits in Ready for your approval and still goes through every vendor rule at send time.
export async function applyAnyway(id) {
  const job = getJob(id);
  if (!job || job.status !== 'low_match') throw new Error('This posting is not in the low-fit list');
  if (!job.recruiter_email) throw new Error('This posting has no recruiter email');
  const bl = blacklistHit(job);
  if (bl) throw new Error(`${job.recruiter_email} is on your Blocked list (“${bl}”)`);
  const existing = db.prepare(`SELECT id FROM applications WHERE job_id = ?`).get(job.id);
  if (existing) throw new Error('This posting is already in Drafts or Sent.');
  const verdict = classify(job);
  if (!verdict.keep) verdict.flags.unshift(`Today's filters would skip this posting: ${verdict.reason}`);
  const matchResult = await rankResumes(job.jd_text || job.title, job.title);
  if (!matchResult.ranked.length) throw new Error('No resumes found in your resume folder');   // nothing changed on the posting
  const app = await makeDraft(job, verdict, { force: true, matchResult });
  if (!app) throw new Error('No email could be made from it (see the Log).');
  logEvent('info', 'apply_anyway', job.id, `You chose Apply anyway: ${job.title} (${app.match_score}%)`);
  return { app_id: app.id, score: app.match_score };
}
