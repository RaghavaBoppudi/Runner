// Resume locks: a recruiter or company that must always get the same resume. (drafts/rules.js applies them.)
import { audit, db, logEvent, now } from '../core/db.js';
import { listResumeFiles } from '../matching/resume-library.js';

export function setLock({ domain, local = '', resume_folder, reason = '' }) {
  const d = String(domain ?? '').trim().toLowerCase().replace(/^\*?@/, '');
  const l = String(local ?? '').trim().toLowerCase().replace(/@.*$/, '');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) throw new Error(`"${domain}" is not a domain like cdf.com`);
  if (!listResumeFiles().some(f => f.folder === String(resume_folder))) throw new Error(`The ${resume_folder} resume isn't in your resume folder.`);
  const before = db.prepare(`SELECT * FROM vendor_locks WHERE domain = ? AND local = ?`).get(d, l);
  db.prepare(`INSERT INTO vendor_locks (domain, local, resume_folder, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(domain, local) DO UPDATE SET resume_folder = excluded.resume_folder, reason = excluded.reason, updated_at = excluded.updated_at`)
    .run(d, l, String(resume_folder), reason, now(), now());
  audit(before ? 'lock_changed' : 'lock_added', { lock: `${l || '*'}@${d}`, before: before ? { folder: before.resume_folder, reason: before.reason } : null, after: { folder: String(resume_folder), reason } });
  logEvent('info', 'lock', null, `${before ? 'Changed' : 'Added'} lock ${l || '*'}@${d} → resume folder ${resume_folder}`);
}

export function removeLock(id) {
  const before = db.prepare(`SELECT * FROM vendor_locks WHERE id = ?`).get(Number(id));
  if (!before) throw new Error('Lock not found');
  db.prepare(`DELETE FROM vendor_locks WHERE id = ?`).run(before.id);
  audit('lock_removed', { lock: `${before.local || '*'}@${before.domain}`, before: { folder: before.resume_folder, reason: before.reason } });
  logEvent('info', 'lock', null, `Removed lock ${before.local || '*'}@${before.domain}`);
}
