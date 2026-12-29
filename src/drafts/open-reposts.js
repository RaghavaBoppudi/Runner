// Reposts of a job that already has an open email: one of them belongs in the Queue, not two.
import { config } from '../core/config.js';
import { db, setJobStatus, updateApp } from '../core/db.js';
import { parseVendor } from '../recruiters/address.js';
import { bodyEdited, subjectEdited } from './draft-text.js';
import { similarity } from './similarity.js';

// nvoids reposts a job under a new id, and each copy's text carries its own nvoids link and timestamp, so the exact
// JD hash differs and both would be drafted. An open email (draft, held, failed) to the same recruiter with a
// ≥ 70% identical JD is the same requirement: only one of them belongs in the Queue.
const OPEN_ROW = `SELECT a.id, a.status, a.subject, a.auto_subject, a.body, a.auto_body, a.to_email, j.id job_id, j.title, j.jd_text, j.source
                  FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status IN ('draft','held','failed')`;
export function openTwins(job) {
  const v = parseVendor(job.recruiter_email); if (!v) return [];
  return db.prepare(`${OPEN_ROW} AND lower(a.to_email) = ? AND j.id != ? ORDER BY j.id DESC LIMIT 50`).all(v.address, job.id)
    .filter(r => similarity(r.jd_text, job.jd_text) >= config.repostSimilarity);
}
// Something you did to it (pasted it, edited the text, a hold you still have to decide): never replaced by a repost.
export const touched = (r) => r.source === 'manual' || r.status !== 'draft' || bodyEdited(r) || subjectEdited(r);
export const repostedAs = (jobId) => `Reposted on nvoids as #${jobId}; the newer posting replaced this draft`;
export const repostOf = (jobId) => `repost of #${jobId}, already in your Drafts`;

// Once, at startup: collapse reposts already sitting in the Queue. Per recruiter, newest first, one email per
// requirement survives: the one you touched, else the newest posting. Two you both touched are left alone.
export function collapseOpenReposts() {
  const byTo = new Map();
  for (const r of db.prepare(`${OPEN_ROW} ORDER BY j.id DESC`).all()) {
    const to = String(r.to_email).toLowerCase();
    byTo.set(to, [...(byTo.get(to) ?? []), r]);
  }
  const drop = [];   // [row, why]
  for (const rows of byTo.values()) {
    if (rows.length < 2) continue;
    const keep = [];
    for (const r of rows) {
      const i = keep.findIndex(k => similarity(k.jd_text, r.jd_text) >= config.repostSimilarity);
      if (i < 0) { keep.push(r); continue; }
      const k = keep[i];
      if (!touched(r)) drop.push([r, k.job_id > r.job_id ? repostedAs(k.job_id) : repostOf(k.job_id)]);
      else if (!touched(k)) { drop.push([k, repostOf(r.job_id)]); keep[i] = r; }
    }
  }
  for (const [r, why] of drop) {
    updateApp(r.id, { status: 'skipped', error: why });
    setJobStatus(r.job_id, 'filtered_out', why);
  }
  return drop.map(([r, why]) => ({ id: r.id, job_id: r.job_id, title: r.title, why }));
}
