// Local wall-clock time, the way Runner stores it: "2026-10-21 14:05:09". It sorts and compares as text.
const pad = (n) => String(n).padStart(2, '0');

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const fmtLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
export const now = () => fmtLocal(new Date());
export const today = () => now().slice(0, 10);
/** The stored form of a moment `ms` before now: `ago(30 * DAY)`. */
export const ago = (ms) => fmtLocal(new Date(Date.now() - ms));

/** A stored time as a Date (an invalid one when there is none). */
export const parseLocal = (ts) => new Date(String(ts ?? '').replace(' ', 'T'));

/** Monday 00:00 of this week, local time. */
export function startOfWeek() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}
