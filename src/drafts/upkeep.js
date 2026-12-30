// Keeping unapproved drafts current at startup and after a settings change: the wording and the filters.
import { db, logEvent, setJobStatus, updateApp } from '../core/db.js';
import { classify } from '../matching/filters.js';
import { rankingEntry } from '../matching/ranking.js';
import { bodyEdited, rewrittenText } from './draft-text.js';
import { AI_WORD, NAMES_ROLE, titleOf } from '../text/role.js';
import { jobOf } from './open-draft.js';

// Before 2026-12-30 a pasted posting could be titled with its first line instead of its role: "From", "Location", "If
// interested, please …". Reads those again, at startup; refreshDrafts then rewrites the drafts that aren't sent yet. A
// title that names a role is left alone, and so is one that isn't in the posting: you typed it.
export function renameMisread() {
  const misread = (job) => {
    const title = job.title.trim().toLowerCase();
    return !NAMES_ROLE(title) && !AI_WORD.test(job.title) && job.jd_text.split('\n').some((l) => l.trim().replace(/^from\s*:\s*(?=\S)/i, '').toLowerCase().startsWith(title));
  };
  let n = 0;
  for (const job of db.prepare(`SELECT id, title, jd_text FROM jobs WHERE source = 'manual' AND title != ''`).all().filter(misread)) {
    const title = titleOf(job.jd_text);
    if (title === job.title) continue;
    db.prepare(`UPDATE jobs SET title = ? WHERE id = ?`).run(title, job.id);
    logEvent('info', 'title_reread', job.id, `Title read again: “${job.title}” is now “${title}”`);
    n++;
  }
  return n;
}

// Rebuilds waiting drafts with the current template and your current details, at startup and after those are saved in
// Settings. Text you edited is kept: edits are saved on Approve, so a draft you approved and then stopped can carry some.
export function refreshDrafts() {
  let n = 0;
  for (const app of db.prepare(`SELECT * FROM applications WHERE status = 'draft'`).all()) {
    if (bodyEdited(app)) continue;
    const entry = rankingEntry(app, app.resume_folder);
    const text = rewrittenText(app, jobOf(app), entry);
    if (Object.entries(text).every(([column, value]) => app[column] === value)) continue;
    updateApp(app.id, text);
    if (text.body !== app.body || text.subject !== app.subject) n++;
  }
  if (n) logEvent('info', 'drafts_refreshed', null, `Rewrote ${n} unapproved draft(s) with the current email template`);
  return n;
}

// Unapproved nvoids drafts made under older filters: re-run today's filters and skip the ones that no
// longer qualify (e.g. Java/DevOps drafts left over from before the AI/ML-only filter). Called at startup.
// Approved, held and pasted-by-you emails are left alone.
export function purgeOffTargetDrafts() {
  let n = 0;
  for (const app of db.prepare(`SELECT a.id, a.job_id FROM applications a JOIN jobs j ON j.id = a.job_id
                                WHERE a.status = 'draft' AND j.id >= 1000000`).all()) {
    const v = classify(jobOf(app));
    if (v.keep) continue;
    updateApp(app.id, { status: 'skipped', error: `filters changed: ${v.reason}` });
    setJobStatus(app.job_id, 'filtered_out', v.reason);
    logEvent('info', 'skipped', app.job_id, `Draft skipped: no longer passes the filters (${v.reason})`);
    n++;
  }
  if (n) logEvent('info', 'drafts_purged', null, `Skipped ${n} unapproved draft(s) that no longer pass the AI/ML filters`);
  return n;
}
