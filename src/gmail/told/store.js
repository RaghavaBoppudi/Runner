// Where you told each recruiter you live, so a later email for a job somewhere else doesn't contradict it.
// The newest place per recruiter (told_locations) and every time you said it (told_history). Filled from your sent
// Gmail by scanner.js, or by hand for what you said on a call or WhatsApp: the "Location mentioned" box on the draft.
// A city you set by hand beats Gmail until you clear it. Runner's own emails never say where you live, so this only
// ever reflects what you wrote or typed yourself.
import { db, logEvent, now, setState } from '../../core/db.js';

db.exec(`
CREATE TABLE IF NOT EXISTS told_locations (
  address     TEXT PRIMARY KEY,                   -- recruiter address, lowercase
  place       TEXT NOT NULL,                      -- "Dallas, TX" (or just "Dallas" if that's all you said)
  source      TEXT NOT NULL,                      -- gmail | manual
  said_at     TEXT,                               -- local time of the email (gmail) or when you typed it (manual)
  message_id  TEXT,                               -- the email's Message-ID header (gmail), for the link
  quote       TEXT,                               -- the sentence it came from (gmail)
  subject     TEXT,
  updated_at  TEXT NOT NULL
);`);
db.exec(`
-- Every time you said it, not just the newest: the recruiter page lists them, and the Recruiters column shows each
-- city once. One row per email and city (a typed city gets 'manual:<time>' as its key).
CREATE TABLE IF NOT EXISTS told_history (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  address     TEXT NOT NULL,
  place       TEXT NOT NULL,
  source      TEXT NOT NULL,                      -- gmail | manual
  said_at     TEXT,
  message_id  TEXT NOT NULL,
  quote       TEXT,
  subject     TEXT,
  UNIQUE(address, message_id, place)
);
CREATE INDEX IF NOT EXISTS idx_told_history ON told_history(address, said_at);`);

// Everything you told one recruiter, newest first.
export const toldHistory = (address) => db.prepare(`SELECT * FROM told_history WHERE address = ? ORDER BY said_at DESC, id DESC`).all(String(address ?? '').trim().toLowerCase());
// Every recruiter's cities, each once, newest first: Map(address → ['Jersey City, NJ', 'Dallas, TX']).
export function toldPlaces() {
  const out = new Map();
  for (const r of db.prepare(`SELECT address, place FROM told_history ORDER BY said_at DESC, id DESC`).all()) {
    const list = out.get(r.address) ?? [];
    if (!list.some(p => p.toLowerCase() === r.place.toLowerCase())) list.push(r.place);
    out.set(r.address, list);
  }
  return out;
}

const addHistory = db.prepare(`INSERT OR IGNORE INTO told_history (address, place, source, said_at, message_id, quote, subject) VALUES (?, ?, ?, ?, ?, ?, ?)`);
export const toldFor = (address) => db.prepare(`SELECT * FROM told_locations WHERE address = ?`).get(String(address ?? '').trim().toLowerCase()) ?? null;

export function setToldManually(address, place) {
  const a = String(address ?? '').trim().toLowerCase();
  if (!/@/.test(a)) throw new Error('No recruiter address on this draft.');
  const p = String(place ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!p) {   // cleared: forget the hand-typed city, and let Gmail say again on the next scan
    db.prepare(`DELETE FROM told_locations WHERE address = ? AND source = 'manual'`).run(a);
    db.prepare(`DELETE FROM told_history WHERE address = ? AND source = 'manual'`).run(a);
    setState(`told_scan:${a}`, '');
    logEvent('info', 'told_location', null, `Cleared the city you set for ${a}`);
    return null;
  }
  db.prepare(`INSERT INTO told_locations (address, place, source, said_at, message_id, quote, subject, updated_at) VALUES (?, ?, 'manual', ?, NULL, NULL, NULL, ?)
              ON CONFLICT(address) DO UPDATE SET place = excluded.place, source = 'manual', said_at = excluded.said_at, message_id = NULL, quote = NULL, subject = NULL, updated_at = excluded.updated_at`)
    .run(a, p, now(), now());
  addHistory.run(a, p, 'manual', now(), `manual:${now()}`, null, null);
  logEvent('info', 'told_location', null, `You set: told ${a} you're in ${p}`);
  return toldFor(a);
}

// Store a statement from Gmail unless you typed a city for them, or we already have a newer one.
export function recordTold(address, hit) {
  addHistory.run(address, hit.place, 'gmail', hit.at, hit.mid ?? `nomid:${hit.at}`, hit.quote, hit.subject);
  const cur = toldFor(address);
  if (cur?.source === 'manual') return false;
  if (cur && (cur.said_at ?? '') > hit.at) return false;
  if (cur && cur.message_id === hit.mid && cur.place === hit.place) return true;
  db.prepare(`INSERT INTO told_locations (address, place, source, said_at, message_id, quote, subject, updated_at) VALUES (?, ?, 'gmail', ?, ?, ?, ?, ?)
              ON CONFLICT(address) DO UPDATE SET place = excluded.place, source = 'gmail', said_at = excluded.said_at, message_id = excluded.message_id, quote = excluded.quote, subject = excluded.subject, updated_at = excluded.updated_at`)
    .run(address, hit.place, hit.at, hit.mid, hit.quote, hit.subject, now());
  logEvent('info', 'told_location', null, `Gmail: on ${hit.at.slice(0, 16)} you told ${address} you're in ${hit.place} (“${hit.quote.slice(0, 80)}”)`);
  return true;
}
