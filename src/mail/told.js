// Where you told each recruiter you live, so a later email for a job somewhere else doesn't contradict it.
//   From Gmail  1. A sweep of ALL your sent mail, twice a day (TOLD_SWEEP_HOURS, default 8 AM and 7 PM, this Mac's
//                  clock). The first one, right after this feature arrives, reads your whole history; later ones read
//                  only what's new since the last. A sweep missed while the Mac was asleep or Runner was off runs as
//                  soon as it's back. Gmail's own search picks the emails ("based in", "located in"…), so a sweep
//                  touches only those, not every email you ever sent.
//               2. In between, every 30 min, what you've sent since the last read to each recruiter with an email
//                  waiting on you, so a city you mention at noon shows on their draft before the evening sweep.
//               Quoted replies are cut off; the newest such line wins; the draft links to that email in Gmail.
//   By hand     for what you said on a call or WhatsApp: the "Location mentioned" box on the draft. A city you set by
//               hand beats Gmail until you clear it.
// Runner's own emails never say where you live, so this only ever reflects what you wrote or typed yourself.
//
// The same per-recruiter read also asks Gmail whether that recruiter has written to you directly (you in To or Cc,
// auto-replies left out), so a draft to someone you're already talking with says so: a fresh email about another job
// does little there. A requirement blast you were BCC'd on doesn't count.
import { config, emailConfigured } from '../core/config.js';
import { db, now, fmtLocal, logEvent, getState, setState } from '../core/db.js';
import { findCityState, cityState, US_STATES } from './email.js';
import { extractPhone } from '../sources/nvoids.js';
import { bodyOf, gmailAfter, htmlToText, withAllMail } from './gmail.js';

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
);
-- Recruiters who have written to you directly (from the per-recruiter read). count 0 = checked, nothing found.
CREATE TABLE IF NOT EXISTS conversations (
  address     TEXT PRIMARY KEY,                   -- recruiter address, lowercase
  count       INTEGER NOT NULL,                   -- emails from them to you
  last_at     TEXT,                               -- local time of the newest
  subject     TEXT,
  message_id  TEXT,                               -- the newest one's Message-ID, for the Gmail link
  checked_at  TEXT NOT NULL
);
-- A recruiter's own phone, read from their signature in an email they sent you (same per-recruiter read as
-- conversations, above). Only ever set from a message whose From is this exact address, and only from the
-- text above their quoted reply, so a number belonging to someone else on the thread -- you, a different
-- recruiter CC'd, something forwarded -- never ends up attached to them.
CREATE TABLE IF NOT EXISTS recruiter_phones (
  address     TEXT PRIMARY KEY,
  phone       TEXT NOT NULL,
  message_id  TEXT,
  said_at     TEXT,
  updated_at  TEXT NOT NULL
);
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
// Cities saved before the history existed (typed on a draft, or from the first sweeps): copied in once, so the
// Recruiters column and the recruiter page show them.
db.exec(`INSERT OR IGNORE INTO told_history (address, place, source, said_at, message_id, quote, subject)
         SELECT address, place, source, said_at, coalesce(message_id, 'manual:' || coalesce(said_at, updated_at)), quote, subject FROM told_locations`);
const addHistory = db.prepare(`INSERT OR IGNORE INTO told_history (address, place, source, said_at, message_id, quote, subject) VALUES (?, ?, ?, ?, ?, ?, ?)`);

const SWEEP_HOURS = String(process.env.TOLD_SWEEP_HOURS ?? '8,19').split(',').map(Number).filter(h => h >= 0 && h < 24).sort((a, b) => a - b);
// Gmail search terms for a sweep: one of these phrases in an email from you. placeIn() then reads the actual sentence.
// "location" covers every form label (Current Location, Candidate Location, DL Location…).
const PHRASES = ['location', 'based in', 'based out of', 'located in', 'live in', 'living in', 'residing', 'reside in', 'staying in', 'current city', 'I am in', "I'm in"];
const SCAN_EVERY_MIN = 30;
// Bump when the reader learns something new (2: skill-matrix forms and tables): the next sweep re-reads all your
// sent mail with it, and every recruiter's newest emails are read again.
const READER_VERSION = '3';   // 3: keeps every statement (told_history), not just the newest     // a recruiter's sent mail is re-read at most this often
const TICK_SECONDS = 120;
const MAX_MESSAGES = 25;       // newest emails read per recruiter

export const conversationWith = (address) => db.prepare(`SELECT * FROM conversations WHERE address = ?`).get(String(address ?? '').trim().toLowerCase()) ?? null;
export const gmailPhoneFor = (address) => db.prepare(`SELECT * FROM recruiter_phones WHERE address = ?`).get(String(address ?? '').trim().toLowerCase()) ?? null;
// Every recruiter whose phone came from their own Gmail signature: Map(address → phone).
export function gmailPhones() {
  return new Map(db.prepare(`SELECT address, phone FROM recruiter_phones`).all().map(r => [r.address, r.phone]));
}
const savePhoneStmt = db.prepare(`INSERT INTO recruiter_phones (address, phone, message_id, said_at, updated_at) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(address) DO UPDATE SET phone = excluded.phone, message_id = excluded.message_id, said_at = excluded.said_at, updated_at = excluded.updated_at
            WHERE excluded.said_at >= recruiter_phones.said_at`);
const RECRUITER_PHONE_SCAN = 5;   // their newest emails to you, checked newest first until one's signature has a number
// Reads a recruiter's own phone out of their signature, from the newest of their emails to you that has one.
// Skipped once a phone is already on file for them -- a signature number doesn't change often, and re-reading
// message bodies on every scan would be wasted IMAP traffic for no benefit.
async function readRecruiterPhone(client, a, uids) {
  if (gmailPhoneFor(a) || !uids.length) return;
  const newest = [...uids].sort((x, y) => y - x).slice(0, RECRUITER_PHONE_SCAN);
  const msgs = (await client.fetchAll(newest, { uid: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true }))
    .sort((x, y) => new Date(y.internalDate ?? 0) - new Date(x.internalDate ?? 0));   // newest first: their current number, not an old one
  for (const m of msgs) {
    // Only their own words: cuts off whatever they quoted or forwarded below, the same way told_locations does,
    // so a number belonging to someone else in the thread is never read as theirs.
    const body = await bodyOf(client, m);
    const own = ownText(body.plain || htmlToText(ownHtml(body.html)));
    const phone = extractPhone(own, a);
    if (!phone) continue;
    savePhoneStmt.run(a, phone, m.envelope?.messageId ?? null, fmtLocal(new Date(m.internalDate ?? Date.now())), now());
    logEvent('info', 'recruiter_phone', null, `Gmail: ${a}'s signature gives ${phone}`);
    return;
  }
}
const CONVO_QUERY = (a) => `from:${a} to:me -subject:"automatic reply" -subject:"out of office" -subject:autoreply -subject:"auto reply"`;
// Whether this recruiter has written to you (the conversations row), and their phone from their signature. The
// recruiter audit (recruiter-audit.js) calls it too, for recruiters found in your mail.
export async function readConversation(client, a) {
  const uids = (await client.search({ gmraw: CONVO_QUERY(a) }, { uid: true })) || [];
  let last = null;
  if (uids.length) [last] = await client.fetchAll([Math.max(...uids)], { uid: true, envelope: true, internalDate: true }, { uid: true });
  db.prepare(`INSERT INTO conversations (address, count, last_at, subject, message_id, checked_at) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(address) DO UPDATE SET count = excluded.count, last_at = excluded.last_at, subject = excluded.subject,
              message_id = excluded.message_id, checked_at = excluded.checked_at`)
    .run(a, uids.length, last?.internalDate ? fmtLocal(new Date(last.internalDate)) : null, last?.envelope?.subject ?? null, last?.envelope?.messageId ?? null, now());
  await readRecruiterPhone(client, a, uids);
}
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

// ── Reading a sentence ──────────────────────────────────────────────────────

const LEAD = String.raw`(?:\b(?:i\s*am|i'?m|i’m|am)\s+)?(?:currently\s+|presently\s+|now\s+)?(?:based\s+(?:in|out\s+of|at)|located\s+(?:in|at)|living\s+in|residing\s+in|staying\s+in|reside\s+in|i\s+(?:currently\s+)?(?:live|stay|reside)\s+in|my\s+(?:current\s+)?location\s+is|current(?:ly)?\s+location\s*[:\-–]|i'?m\s+in|i’m\s+in|i\s+am\s+in|(?:i\s*am|i'?m|i’m)\s+(?:currently|presently|now)\s+(?:in|at))\s+`;
const LEAD_RE = new RegExp(LEAD, 'gi');
const NOT_PLACE = /^(?:the|a|an|my|your|this|that|touch|town|contact|need|search|process|between|good|position|interview|office|us|usa|united|states|india|remote|hybrid|onsite|it|ai|ml|data|tech|need|middle|talks?|discussion|loop|charge|line|time|today|tomorrow)$/i;

// The place in one of your own sentences, or ''. "I'm based in Dallas, TX" → "Dallas, TX"; "I live in Austin." → "Austin".
export function placeIn(sentence) {
  for (const m of String(sentence).matchAll(LEAD_RE)) {
    if (/\b(?:we|they|he|she|it|client|company|office|team|role|position|job)\s+(?:are|is|was|were)\s*$/i.test(sentence.slice(Math.max(0, m.index - 25), m.index))) continue;   // about someone else
    const after = sentence.slice(m.index + m[0].length, m.index + m[0].length + 60).replace(/\s+/g, ' ').replace(/^the\s+(?=[A-Z])/, '');
    const cs = findCityState(after.replace(/^([^.!?\n;]*).*$/, '$1'), true);
    if (cs && after.toLowerCase().startsWith(cs.split(',')[0].toLowerCase())) return cs;
    const words = [];
    for (const w of after.split(' ')) {
      const clean = w.replace(/[^A-Za-z.'-]/g, '').replace(/\.$/, '');
      if (!/^[A-Z][a-z]/.test(clean) || NOT_PLACE.test(clean) || words.length >= 3) break;
      words.push(clean);
      if (/[,.;!?)]$/.test(w)) break;
    }
    if (words.length) return words.join(' ');
  }
  return '';
}

// Your own words only: cut the quoted email under a reply, and your signature block.
export function ownText(text) {
  const lines = String(text ?? '').replace(/\r/g, '').split('\n');
  const out = [];
  for (const l of lines) {
    if (/^\s*>/.test(l)) break;
    if (/^\s*On .{6,200}wrote:\s*$/i.test(l) || /^-{2,}\s*(?:Original|Forwarded) Message/i.test(l) || /^\s*From:\s.+@/i.test(l) || /^_{5,}/.test(l)) break;
    out.push(l);
  }
  return out.join('\n');
}

// ── Reading a filled-in form (skill matrix, candidate details) ──────────────
// Labels that mean "where you live", best first. Rank 3 ("Location:" alone) only counts when nothing better is there,
// since a form can also carry the job's location. Never: Relocation, Location Preference, Job/Work/Client location.
const LABELS = [
  [1, /^(?:candidate'?s?\s+|consultant'?s?\s+|your\s+)?(?:current|present)\s+(?:location|city|residence|residential\s+location|residing\s+(?:city|location)|address|city\s*(?:[,&/]|and)\s*state)(?:\s*\([^)]*\))?(?:\s+(?:with|&|and|\/)\s*zip(?:\s*code)?)?$/i],
  [1, /^(?:candidate'?s?|consultant'?s?)\s+(?:current\s+)?(?:location|city)(?:\s*\([^)]*\))?$/i],
  [1, /^(?:residing|residential)\s+(?:city|location|in)(?:\s*\([^)]*\))?$/i],
  [1, /^location\s*\(\s*city[^)]*\)$/i],
  [2, /^(?:dl|driver'?s?\s+licen[cs]e)\s+(?:location|state|city)$/i],
  [2, /^city\s*(?:[,&/]|and)\s*state$/i],
  [3, /^location$/i],
];
// Other form labels: a header row's neighbour cell is a label, not an answer.
const FORM_WORD = /^(?:visa|name|full|candidate|email|e-mail|phone|mobile|contact|rate|pay|experience|exp|years?|total|skills?|linkedin|relocation|relocate|availability|available|work|authorization|status|dob|date|ssn|education|degree|employer|notice|interview|comments?|remarks?|state|city|country|zip|location|current|present)$/i;
const BAD_VALUE = /^(?:yes|no|y|n|n\/?a|na|nil|none|open|any|anywhere|flexible|remote|tbd|tbc|will\s+share|-+|\?+|\.+)\b/i;
const labelRank = (label) => {
  const l = String(label).replace(/[*_•]+/g, '').replace(/\s+/g, ' ').replace(/\s*[:\-–|]+\s*$/, '').replace(/^\s*(?:\d+\s*[.)]|[a-z]\s*[.)])\s*/i, '').trim();
  return LABELS.find(([, re]) => re.test(l))?.[0] ?? 0;
};
// "Dallas, TX", "Dallas, Texas", "Dallas TX", "Jersey City" → a place; "Yes", "Open to relocate", "" → ''.
export function placeValue(v) {
  const t = String(v ?? '').replace(/[*_]+/g, '').replace(/\s+/g, ' ').replace(/^(?:with\s+)?zip\s*(?:code)?\s*[:\-–]?\s*/i, '').trim();
  if (!t || t.length > 60 || BAD_VALUE.test(t)) return '';
  const cs = findCityState(t, true);
  if (cs) return cs;
  const m = /^([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,2})\s*(?:[,(]|$)/.exec(t);
  return m && !NOT_PLACE.test(m[1].split(' ')[0]) && !m[1].split(' ').some(w => FORM_WORD.test(w)) ? m[1] : '';
}
// "Current Location: Dallas, TX", "Current Location – Dallas, TX", "Current Location<tab>Dallas", or the value on the
// next line. Returns [{ place, quote, rank }].
function labelHits(text) {
  const lines = String(text).split('\n').map(l => l.trim());
  const out = [];
  lines.forEach((line, i) => {
    let m = /^(.{3,60}?)(?:\s*[:\-–|\t]+\s*|\s{2,})(.*)$/.exec(line) ?? (labelRank(line) ? [line, line, ''] : null);
    if (!m || !labelRank(m[1])) {   // "Current Location Dallas, TX": a table as Gmail writes it in plain text, no colon
      const words = line.split(' ');
      for (let k = 2; k <= Math.min(5, words.length - 1); k++) {
        const label = words.slice(0, k).join(' '), rest = words.slice(k).join(' ');
        if (labelRank(label) && labelRank(label) < 3 && findCityState(rest, true)) { m = [line, label, rest]; break; }
      }
    }
    if (!m) return;
    const rank = labelRank(m[1]);
    if (!rank) return;
    let value = m[2], shown = line;
    if (!value.trim()) {   // value on the next non-empty line, unless that line is another label
      const next = lines.slice(i + 1).find(Boolean) ?? '';
      if (/^[^:]{2,40}:/.test(next) && !findCityState(next, true)) return;
      value = next; shown = `${line} ${next}`;
    }
    const place = placeValue(value);
    if (place) out.push({ place, quote: shown.replace(/\s+/g, ' ').slice(0, 160), rank });
  });
  return out;
}

// Tables in the HTML part: rows like [Current Location | Dallas, TX], and grids with a header row
// [Name | Current Location | Visa] over a row of answers, including separate City and State columns.
const cellText = (h) => htmlToText(h).replace(/\s+/g, ' ').trim();
function tableHits(html) {
  const out = [];
  for (const [table] of String(html).matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map(([r]) => [...r.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c => cellText(c[1])));
    rows.forEach((cells, r) => {
      cells.forEach((cell, c) => {
        const rank = labelRank(cell);
        if (rank && cells[c + 1] !== undefined) {   // label | value
          const place = placeValue(cells[c + 1]);
          if (place) out.push({ place, quote: `${cell}: ${cells[c + 1]}`, rank });
        }
        if (rank && rows[r + 1]?.length === cells.length) {   // header over answers
          const place = placeValue(rows[r + 1][c]);
          if (place) out.push({ place, quote: `${cell}: ${rows[r + 1][c]}`, rank });
        }
      });
      const ci = cells.findIndex(x => /^city$/i.test(x)), si = cells.findIndex(x => /^state$/i.test(x));
      const ans = rows[r + 1];
      if (ci >= 0 && si >= 0 && ans?.length === cells.length && ans[ci] && ans[si]) {
        const place = placeValue(`${ans[ci]}, ${ans[si]}`);
        if (place) out.push({ place, quote: `City: ${ans[ci]}, State: ${ans[si]}`, rank: 2 });
      }
    });
  }
  return out;
}

// Your part of an HTML reply: everything above Gmail's quote block / the first blockquote.
function ownHtml(html) {
  const h = String(html ?? '');
  const cut = h.search(/<div[^>]+class="[^"]*gmail_quote|<blockquote|<div[^>]+id="(?:divRplyFwdMsg|appendonsend)"|<hr[^>]*>\s*<div[^>]*>\s*<b>From:/i);
  return cut >= 0 ? h.slice(0, cut) : h;
}

// The best "where you live" in one email you wrote. body: { plain, html } (either may be empty), or a plain string.
// A filled-in form or "I'm based in…" sentence (rank 1) beats DL Location / City+State (2), which beats a bare
// "Location:" (3). Within a rank, the first one in the email.
export function findStatement(body) {
  const { plain = '', html = '' } = typeof body === 'string' ? { plain: body } : body;
  const own = ownText(plain || htmlToText(ownHtml(html)));
  const hits = [...tableHits(ownHtml(html)), ...labelHits(own), ...labelHits(ownText(htmlToText(ownHtml(html))))];
  for (const s of own.split(/(?<=[.!?])\s+|\n+/)) {
    const place = placeIn(s);
    if (place) { hits.push({ place, quote: s.trim().slice(0, 240), rank: 1 }); break; }
  }
  hits.sort((a, b) => a.rank - b.rank);
  return hits[0] ? { place: hits[0].place, quote: hits[0].quote } : null;
}

// Store a statement from Gmail unless you typed a city for them, or we already have a newer one.
function record(address, hit) {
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
const hitOf = (st, m) => ({ ...st, at: fmtLocal(new Date(m.internalDate ?? Date.now())), mid: m.envelope?.messageId ?? null, subject: m.envelope?.subject ?? '' });

// Read your sent mail to each address; store the newest statement. Returns how many addresses got a city.
async function scanAddresses(addresses) {
  if (!addresses.length || !emailConfigured()) return 0;
  let found = 0;
  await withAllMail(async (client) => {
    for (const a of addresses) {
      // Only mail since this recruiter was last read, or since the last sweep (which already read everything before
      // it). Neither yet: the newest 25.
      const since = getState(`told_scan:${a}`, '') || getState('told_sweep_at', '');
      const query = `from:me to:${a}${since ? ` ${gmailAfter(since)}` : ''}`;
      const uids = (await client.search({ gmraw: query }, { uid: true })) || [];
      const newest = [...uids].sort((x, y) => y - x).slice(0, MAX_MESSAGES);
      let hit = null;
      if (newest.length) {
        const msgs = (await client.fetchAll(newest, { uid: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true }))
          .sort((x, y) => new Date(x.internalDate ?? 0) - new Date(y.internalDate ?? 0));   // oldest first: each goes in the history, the newest ends up current
        for (const m of msgs) {
          const st = findStatement(await bodyOf(client, m));
          if (st && record(a, hitOf(st, m))) hit = true;
        }
      }
      if (hit) found++;
      await readConversation(client, a);
      setState(`told_scan:${a}`, now());
    }
  });
  return found;
}

// ── The twice-a-day sweep ───────────────────────────────────────────────────

/** Your own addresses (and the ones you Cc), which are never a recruiter. */
export const myAddresses = () => new Set([config.gmailUser, config.senderEmail, ...config.ccEmails].filter(Boolean).map(s => String(s).toLowerCase()));

// full: your whole sent history. Otherwise from a day before the last sweep (Gmail's after: is by day on some servers).
async function sweep({ full = false } = {}) {
  if (!emailConfigured()) throw new Error('Gmail is not configured');
  const since = full ? '' : getState('told_sweep_at', '');
  const query = `from:me (${PHRASES.map(p => `"${p}"`).join(' OR ')})${since ? ` ${gmailAfter(since)}` : ''}`;
  const mine = myAddresses();
  let read = 0, saved = 0;
  await withAllMail(async (client) => {
    const uids = (await client.search({ gmraw: query }, { uid: true })) || [];
    const msgs = uids.length ? (await client.fetchAll(uids, { uid: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true })) : [];
    msgs.sort((x, y) => new Date(x.internalDate ?? 0) - new Date(y.internalDate ?? 0));   // oldest first, so the newest statement ends up stored
    for (const m of msgs) {
      const to = [...new Set((m.envelope?.to ?? []).map(a => String(a.address ?? '').toLowerCase()).filter(a => a.includes('@') && !mine.has(a)))];
      if (!to.length || to.length > 5) continue;   // nobody, or a mass email: not something you told one recruiter
      read++;
      const st = findStatement(await bodyOf(client, m));
      if (!st) continue;
      for (const a of to) if (record(a, hitOf(st, m))) saved++;
    }
  });
  setState('told_sweep_at', now());
  if (full) {
    setState('told_reader', READER_VERSION);
    db.prepare(`UPDATE state SET value = '' WHERE key LIKE 'told_scan:%'`).run();
  }
  // "0 emails read" reads like the check failed; it actually means the search found no new mentions of
  // your location since last time, which is the normal case.
  setState('told_sweep_result', read
    ? `${read} email${read === 1 ? '' : 's'} read${full ? ' (all of your history)' : ''}`
    : `no new mentions of your location${full ? ' in your sent history' : ''}`);
  logEvent('info', 'told_sweep', null, `Location sweep${full ? ' of all your sent mail' : ''}: ${read} email(s) mentioning where you are, ${saved} recruiter(s) updated`);
  return { read, saved };
}

// The newest scheduled sweep time that has already passed (today or yesterday), as local "YYYY-MM-DD HH:MM:SS".
function lastSlot(at = new Date()) {
  for (let back = 0; back <= 1; back++) {
    for (const h of [...SWEEP_HOURS].reverse()) {
      const d = new Date(at.getFullYear(), at.getMonth(), at.getDate() - back, h);
      if (d <= at) return fmtLocal(d);
    }
  }
  return '';
}
export function sweepStatus() {
  const hr = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
  return { hours: SWEEP_HOURS.map(hr), last: getState('told_sweep_at', ''), result: getState('told_sweep_result', ''), running: sweeping,
    error: getState('told_last_error', ''), recruiters: db.prepare(`SELECT COUNT(*) n FROM told_locations`).get().n,
    manual: db.prepare(`SELECT COUNT(*) n FROM told_locations WHERE source = 'manual'`).get().n };
}
let sweeping = false;
async function runSweep(full) {
  if (sweeping) return;
  sweeping = true;
  try { await sweep({ full }); setState('told_last_error', ''); }
  catch (e) {
    const msg = e.authenticationFailed ? 'Gmail refused the IMAP login' : e.message;
    if (getState('told_last_error', '') !== msg) logEvent('error', 'told_location', null, `Location sweep: ${msg}`);
    setState('told_last_error', msg);
  } finally { sweeping = false; }
}
// Settings → Check Now: a sweep of everything since the last one, in the background.
export function sweepNow() {
  if (sweeping) throw new Error('A check is already running.');
  runSweep(!getState('told_sweep_at', '') || getState('told_reader', '') !== READER_VERSION);
}

// Recruiters with an email still waiting on you (Ready, Needs attention, Queued), not read in the last 30 min, or
// never checked for a conversation (so the conversation check reaches every waiting recruiter on its first tick).
function staleAddresses() {
  const cutoff = fmtLocal(new Date(Date.now() - SCAN_EVERY_MIN * 60_000));
  return db.prepare(`SELECT DISTINCT lower(to_email) a FROM applications WHERE status IN ('draft','held','queued','failed')`).all()
    .map(r => r.a).filter(a => a && (getState(`told_scan:${a}`, '') < cutoff || !conversationWith(a)));
}

export function startToldScanner() {
  // It searches with Gmail's own search syntax (X-GM-RAW), so it only runs for Gmail.
  if (config.mail.id !== 'gmail') { logEvent('info', 'told', null, `"Location mentioned" reads Gmail only; off for ${config.mail.name}`); return () => {}; }
  let timer, busy = false, stopped = false;
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const last = getState('told_sweep_at', '');
      const upgrade = getState('told_reader', '') !== READER_VERSION;
      if (!sweeping && (upgrade || (SWEEP_HOURS.length && (!last || last < lastSlot())))) await runSweep(!last || upgrade);   // first ever, or a better reader = all history
      const todo = staleAddresses().slice(0, 40);
      if (todo.length) await scanAddresses(todo);
      if (getState('told_last_error', '')) setState('told_last_error', '');
    } catch (e) {
      const msg = e.authenticationFailed ? 'Gmail refused the IMAP login' : e.message;
      if (getState('told_last_error', '') !== msg) logEvent('error', 'told_location', null, `Reading your sent mail for locations: ${msg}`);
      setState('told_last_error', msg);
    } finally {
      busy = false;
      if (!stopped) timer = setTimeout(tick, TICK_SECONDS * 1000);
    }
  };
  timer = setTimeout(tick, 15_000);
  return () => { stopped = true; clearTimeout(timer); };
}

// ── Comparing ───────────────────────────────────────────────────────────────

const STATE_OF = (p) => /,\s*([A-Z]{2})$/.exec(p)?.[1] ?? '';
const CITY_OF = (p) => String(p).split(',')[0].trim().toLowerCase();
// A state on its own ("Texas", "TX"): the same place as any city in that state.
const STATE_ONLY = (p) => { const t = String(p).trim(); return US_STATES[t.toLowerCase()] ?? (/^[A-Z]{2}$/.test(t) && Object.values(US_STATES).includes(t) ? t : ''); };
const samePlace = (a, b) => {
  const sa = STATE_ONLY(a), sb = STATE_ONLY(b);
  if (sa || sb) return (sa || STATE_OF(a)) === (sb || STATE_OF(b));
  return CITY_OF(a) === CITY_OF(b) && (!STATE_OF(a) || !STATE_OF(b) || STATE_OF(a) === STATE_OF(b));
};

// Opens that exact email in Gmail (in the account Runner sends from).
export function gmailLink(messageId) {
  if (!messageId) return '';
  const id = String(messageId).replace(/^<|>$/g, '');
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(config.gmailUser ?? '')}#search/${encodeURIComponent(`rfc822msgid:${id}`)}`;
}

// The sentence to add: "I'm currently based in Dallas, TX."
export const toldLine = (place) => `I'm currently based in ${place}.`;

// { told, jobPlace, differs } — differs only when the job names a city and it isn't the one you gave.
export function toldCheck(app, job) {
  const told = toldFor(app.to_email);
  if (!told) return null;
  const jobPlace = cityState(job);
  const differs = Boolean(jobPlace && !/^remote$/i.test(jobPlace) && !samePlace(told.place, jobPlace));
  const already = String(app.body ?? '').toLowerCase().includes(CITY_OF(told.place));
  return { told, jobPlace, differs, already, link: gmailLink(told.message_id) };
}
