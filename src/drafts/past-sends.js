// Earlier emails, described for a person: where the job was, the role, the day it went out and the resume file attached.
// Used by the notices on a draft (notices.js) and by the reason a held email shows (rules.js).
import { config } from '../core/config.js';
import { db } from '../core/db.js';
import { fileName } from '../core/paths.js';
import { fmtLocal, startOfWeek, today } from '../core/time.js';
import { parseVendor } from '../recruiters/address.js';
import { cityState } from '../text/place.js';

// The emails this address got since Monday, oldest first, each named by the location in its subject plus
// the day it went out and the resume attached
// ("Austin, TX", "Remote"). The sent subject is the source of truth; if its location part can't be read,
// the location is worked out from the job the same way the subject is. No location → the role, marked
// "(no location)". Two emails to the same place → the role is added to each so they can be told apart.
const SEND_COLS = `a.id, a.status, a.to_email, a.subject, a.sent_at, a.queued_at, a.resume_folder, a.resume_path, j.title, j.location_jd, j.location_listed, j.jd_text`;
// Place and role of a sent email, read from its subject ("<role> - <City, ST> - <name>"), falling back to the job.
function describeSend(r) {
  const tail = config.senderName ? ` - ${config.senderName}` : '';
  let subj = String(r.subject ?? '').trim();
  if (tail && subj.endsWith(tail)) subj = subj.slice(0, -tail.length);
  const cut = subj.lastIndexOf(' - ');
  const last = cut > 0 ? subj.slice(cut + 3).trim() : '';
  const fromJob = cityState(r);
  const looksLikePlace = last && (last === fromJob || /^remote$/i.test(last) || /,\s*[A-Z]{2}$/.test(last));
  const at = r.sent_at ?? r.queued_at ?? '';
  return { id: r.id, status: r.status, to: String(r.to_email ?? '').toLowerCase(), place: looksLikePlace ? last : fromJob,
    role: (looksLikePlace ? subj.slice(0, cut) : subj).trim() || String(r.title ?? '').trim() || 'untitled role',
    folder: r.resume_folder ?? '', resume: fileName(r.resume_path) || r.resume_folder || '', sent_at: at, day: whenLabel(at) };
}
// "today", "Mon" within this week, else "Nov 24".
function whenLabel(at) {
  const day = String(at).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  if (day === today()) return 'today';
  const d = new Date(`${day}T12:00:00`);
  return d >= startOfWeek() ? d.toLocaleDateString('en-US', { weekday: 'short' }) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
/** "Mon, Dec 28": the date an email went out, or '' when it isn't known. */
export function sentDate(at) {
  const day = String(at ?? '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : '';
}
export function sendsById(ids) {
  const want = [...new Set(ids.filter(Boolean))]; if (!want.length) return [];
  return db.prepare(`SELECT ${SEND_COLS} FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id IN (${want.map(() => '?').join(',')}) ORDER BY COALESCE(a.sent_at, a.queued_at)`)
    .all(...want).map(describeSend);
}
/** The newest email that went out to an address, or null. */
export function lastSendTo(address) {
  const v = parseVendor(address); if (!v) return null;
  const row = db.prepare(`SELECT ${SEND_COLS} FROM applications a JOIN jobs j ON j.id = a.job_id
                          WHERE a.status = 'sent' AND lower(a.to_email) = ? ORDER BY a.sent_at DESC LIMIT 1`).get(v.address);
  return row ? describeSend(row) : null;
}
/** The resume files these emails carried, each once, in order. */
export const resumesOf = (sends) => [...new Set(sends.map((r) => r?.resume).filter(Boolean))];
// This week's sends to one address. text names each by place, adding the role when two went to the same place.
export function weeklySends(address) {
  const v = parseVendor(address); if (!v) return [];
  const sends = db.prepare(`SELECT ${SEND_COLS} FROM applications a JOIN jobs j ON j.id = a.job_id
                            WHERE a.status = 'sent' AND lower(a.to_email) = ? AND a.sent_at >= ? ORDER BY a.sent_at`)
    .all(v.address, fmtLocal(startOfWeek())).map(describeSend);
  const perPlace = new Map();
  for (const s of sends) if (s.place) perPlace.set(s.place.toLowerCase(), (perPlace.get(s.place.toLowerCase()) ?? 0) + 1);
  return sends.map(s => {
    const meta = [s.day, s.folder && `${s.folder} resume`].filter(Boolean).join(', ') || 'unknown send';
    const text = !s.place ? `${s.role} (no location, ${meta})` : perPlace.get(s.place.toLowerCase()) > 1 ? `${s.place} (${s.role}, ${meta})` : `${s.place} (${meta})`;
    return { ...s, text };
  });
}
// Text form (held reason, log): one email per line.
export function weeklyLine(address) {
  const sends = weeklySends(address);
  return sends.length ? `:\n${sends.map(x => `• ${x.text}`).join('\n')}\n` : '';
}
