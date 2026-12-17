// CSV exports of Runner's tables (Settings → Data, ⌘K, and the Recruiters page).
import { Router } from 'express';
import { db } from '../../core/db.js';
import { recruiterDetails, recruiterRoster } from '../queries.js';
import { submissionsCsv } from '../pages/submissions.js';

/** An export backed by one SQL query; its columns are the query's own. */
const sqlExport = (sql) => () => {
  const statement = db.prepare(sql);
  const rows = statement.all();
  // StatementSync#columns() is newer than the oldest Node Runner supports; the first row's keys do the same job.
  const columns = typeof statement.columns === 'function' ? statement.columns().map((c) => c.name) : Object.keys(rows[0] ?? {});
  return { columns, rows };
};

/**
 * Recruiters to hand to friends: name, email and phone, only for those with a phone. The columns are fixed here, on the
 * server, so nothing else Runner knows about a recruiter (above all where you told them you live) can end up in it.
 */
function recruiterContacts() {
  const { people } = recruiterRoster();
  const details = recruiterDetails(people);
  const rows = people
    .filter((address) => details.get(address).phone)
    .map((address) => ({ Name: details.get(address).name, Email: address, Phone: details.get(address).phone }));
  return { columns: ['Name', 'Email', 'Phone'], rows };
}

const EXPORTS = {
  'jobs.csv': sqlExport(`SELECT id, source, ref_id, title, location_listed, location_jd, posted_raw, recruiter_name, recruiter_email, company, status, status_reason, scraped_at, url
               FROM jobs ORDER BY id DESC`),
  'applications.csv': sqlExport(`SELECT a.id, a.job_id, j.source, j.title, a.location, a.to_email, j.recruiter_name, j.company, a.resume_folder, a.resume_path, a.match_score, a.match_method,
                              a.locked, a.status, a.hold_kind, a.hold_reason, a.created_at AS drafted_at, a.approved_at, a.queued_at, a.sent_at, a.error, a.subject, j.url
                       FROM applications a JOIN jobs j ON j.id = a.job_id ORDER BY a.id DESC`),
  'events.csv': sqlExport(`SELECT id, ts, level, type, job_id, message, data FROM events ORDER BY id DESC`),
  'locks.csv': sqlExport(`SELECT domain, local, resume_folder, reason, created_at, updated_at FROM vendor_locks ORDER BY domain, local`),
  'vendors.csv': sqlExport(`SELECT address, status, on_date, note, updated_at FROM vendor_status ORDER BY updated_at DESC`),
  'recruiters.csv': recruiterContacts,
  'submissions.csv': submissionsCsv,
};

/**
 * One CSV cell, quoted when it holds a comma, quote or line break (RFC 4180). A value a spreadsheet would run as a
 * formula (=, @, a tab or CR, or + or - not followed by a digit, so phone numbers stay as they are) gets a leading
 * apostrophe, so a file passed on can't run anything when it is opened.
 */
function cell(value) {
  let s = String(value ?? '');
  if (/^(?:[=@\t\r]|[+-](?![\d(]))/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180 CSV. columns: the header row, so an empty export still has one. */
function toCsv(rows, columns) {
  if (!columns.length) return '';
  return [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\r\n');
}

export const exportRoutes = Router();

exportRoutes.get('/export/:name', (req, res) => {
  // Own keys only, so a name like "constructor" is a plain 404.
  const build = Object.hasOwn(EXPORTS, req.params.name) ? EXPORTS[req.params.name] : null;
  if (!build) return res.status(404).type('text/plain').send('Not found');
  const { columns, rows } = build();
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="runner-${req.params.name}"` });
  res.send(`﻿${toCsv(rows, columns)}`);   // the byte-order mark makes Excel read it as UTF-8
});
