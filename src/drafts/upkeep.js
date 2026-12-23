// Keeping unapproved drafts current at startup and after a settings change: the wording and the filters.
import { db, logEvent, rankingEntry, setJobStatus, updateApp } from '../core/db.js';
import { buildDraft } from '../mail/compose.js';
import { classify } from '../matching/filters.js';
import { jobOf } from './open-draft.js';

// Drafts you haven't approved yet carry no edits (edits are saved on approve), so after the template
// changes they are simply rebuilt with the current wording. Called at startup.
export function refreshDrafts({ keepEdited = false } = {}) {
  let n = 0;
  for (const app of db.prepare(`SELECT * FROM applications WHERE status = 'draft'`).all()) {
    if (keepEdited && app.body !== app.auto_body) continue;
    const entry = rankingEntry(app, app.resume_folder);
    const d = buildDraft(jobOf(app), entry, { thin: Boolean(app.thin) });
    if (d.body === app.body && d.subject === app.subject) continue;
    updateApp(app.id, { subject: d.subject, body: d.body, auto_body: d.body });
    n++;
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
