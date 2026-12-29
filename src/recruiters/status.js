// Your status with a recruiter: RTR given, submitted, interview, offer, placed, not interested.
import { audit, db, logEvent } from '../core/db.js';
import { now, today } from '../core/time.js';
import { parseVendor } from './address.js';

export const VENDOR_STATUSES = { rtr: 'RTR given', submitted: 'Submitted', interview: 'Interview', offer: 'Offer', placed: 'Placed', not_interested: 'Not interested' };
export function setVendorStatus({ address, status, on_date = '', note = '' }) {
  const v = parseVendor(address);
  if (!v) throw new Error(`"${address}" is not an email address`);
  if (status === '' || status === 'clear') {
    db.prepare(`DELETE FROM vendor_status WHERE address = ?`).run(v.address);
    audit('vendor_status_cleared', { address: v.address });
    logEvent('info', 'vendor_status', null, `Cleared status for ${v.address}`);
    return;
  }
  if (!VENDOR_STATUSES[status]) throw new Error(`Unknown status: ${status}`);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(on_date) ? on_date : today();
  db.prepare(`INSERT INTO vendor_status (address, status, on_date, note, updated_at) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(address) DO UPDATE SET status = excluded.status, on_date = excluded.on_date, note = excluded.note, updated_at = excluded.updated_at`)
    .run(v.address, status, d, String(note).slice(0, 500), now());
  audit('vendor_status', { address: v.address, status, on_date: d, note });
  logEvent('info', 'vendor_status', null, `${v.address}: ${VENDOR_STATUSES[status]} (${d})${note ? ` — ${note}` : ''}`);
}
