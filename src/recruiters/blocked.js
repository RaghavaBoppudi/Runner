// Your Blocked list: adding to it and removing from it. (blocklist.js checks postings and addresses against it.)
import { audit, db, logEvent, setJobStatus, updateApp } from '../core/db.js';
import { now } from '../core/time.js';
import { blacklistHit } from './blocklist.js';

// Blacklist: a domain, an address or a company name. Matching postings are skipped when scraped, and any
// draft/queued email to them is held at send time. Existing drafts from them are skipped now.
export function addBlacklist({ term, note = '' }) {
  const t = String(term ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');
  if (t.length < 3) throw new Error('Type a domain (cdf.com), an address or a company name (3+ characters)');
  db.prepare(`INSERT INTO vendor_blacklist (term, note, created_at) VALUES (?, ?, ?) ON CONFLICT(term) DO UPDATE SET note = excluded.note`).run(t, String(note).slice(0, 300), now());
  audit('blacklist_added', { term: t, note });
  let skipped = 0;
  const open = db.prepare(`SELECT a.id, a.job_id, a.to_email, j.title, j.jd_text, j.company FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status IN ('draft','held','failed','queued')`).all();
  for (const a of open) {
    if (blacklistHit({ ...a, recruiter_email: a.to_email })) {
      updateApp(a.id, { status: 'skipped', error: `blacklisted vendor: ${t}` });
      setJobStatus(a.job_id, 'skipped', `blacklisted vendor: ${t}`);
      skipped++;
    }
  }
  logEvent('info', 'blacklist', null, `Blacklisted “${t}”${skipped ? `; skipped ${skipped} open draft(s) from them` : ''}`);
  return { skipped };
}
export function removeBlacklist(id) {
  const row = db.prepare(`SELECT * FROM vendor_blacklist WHERE id = ?`).get(Number(id));
  if (!row) throw new Error('Not found');
  db.prepare(`DELETE FROM vendor_blacklist WHERE id = ?`).run(row.id);
  audit('blacklist_removed', { term: row.term });
  logEvent('info', 'blacklist', null, `Removed “${row.term}” from the blacklist`);
}
