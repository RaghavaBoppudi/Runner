// CSV exports of Runner's tables (Settings → Data, and ⌘K).
import { Router } from 'express';
import { db } from '../../core/db.js';

const EXPORTS = {
  'jobs.csv': `SELECT id, source, ref_id, title, location_listed, location_jd, posted_raw, recruiter_name, recruiter_email, company, status, status_reason, scraped_at, url
               FROM jobs ORDER BY id DESC`,
  'applications.csv': `SELECT a.id, a.job_id, j.source, j.title, a.location, a.to_email, j.recruiter_name, j.company, a.resume_folder, a.resume_path, a.match_score, a.match_method,
                              a.locked, a.status, a.hold_kind, a.hold_reason, a.created_at AS drafted_at, a.approved_at, a.queued_at, a.sent_at, a.error, a.subject, j.url
                       FROM applications a JOIN jobs j ON j.id = a.job_id ORDER BY a.id DESC`,
  'events.csv': `SELECT id, ts, level, type, job_id, message, data FROM events ORDER BY id DESC`,
  'locks.csv': `SELECT domain, local, resume_folder, reason, created_at, updated_at FROM vendor_locks ORDER BY domain, local`,
  'vendors.csv': `SELECT address, status, on_date, note, updated_at FROM vendor_status ORDER BY updated_at DESC`,
};

/** RFC 4180 CSV. columns: the header row, so an empty export still has one. */
export function toCsv(rows, columns) {
  if (!columns.length) return '';
  const cell = (v) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\r\n');
}

export const exportRoutes = Router();

exportRoutes.get('/export/:name', (req, res) => {
  const sql = EXPORTS[req.params.name];
  if (!sql) return res.status(404).type('text/plain').send('Not found');
  const statement = db.prepare(sql);
  const rows = statement.all();
  // StatementSync#columns() is newer than the oldest Node Runner supports; the first row's keys do the same job.
  const columns = typeof statement.columns === 'function' ? statement.columns().map((c) => c.name) : Object.keys(rows[0] ?? {});
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="runner-${req.params.name}"` });
  res.send(`﻿${toCsv(rows, columns)}`);   // the byte-order mark makes Excel read it as UTF-8
});
