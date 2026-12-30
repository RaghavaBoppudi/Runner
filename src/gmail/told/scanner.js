// Finds where you told recruiters you live, in your sent Gmail:
//   1. A sweep of ALL your sent mail, twice a day (SWEEP_HOURS, 8 AM and 7 PM, this Mac's clock). The first one reads
//      your whole history; later ones read only what's new since the last. A sweep missed while the Mac was asleep or
//      Runner was off runs as soon as it's back. Gmail's own search picks the emails ("based in", "located in"…), so a
//      sweep touches only those, not every email you ever sent.
//   2. In between, every 30 min, what you've sent since the last read to each recruiter with an email waiting on you,
//      so a city you mention at noon shows on their draft before the evening sweep.
// Quoted replies are cut off; the newest such line wins; the draft links to that email in Gmail.
import { config, emailConfigured } from '../../core/config.js';
import { db, getState, logEvent, setState } from '../../core/db.js';
import { ago, fmtLocal, MINUTE, now } from '../../core/time.js';
import { ownAddresses } from '../../mail/cc.js';
import { readError } from '../background.js';
import { bodyOf, fetchMail, gmailAfter, oldestFirst, searchMail, withAllMail } from '../client.js';
import { conversationWith, readConversation } from '../conversations.js';
import { localTime, people } from '../messages.js';
import { findStatement } from './statement.js';
import { correctTold, recordTold } from './store.js';

const SWEEP_HOURS = [8, 19];
// Gmail search terms for a sweep: one of these phrases in an email from you. placeIn() then reads the actual sentence.
// "location" covers every form label (Current Location, Candidate Location, DL Location…).
const PHRASES = ['location', 'based in', 'based out of', 'located in', 'live in', 'living in', 'residing', 'reside in', 'staying in', 'current city', 'I am in', "I'm in",
  'where are you', 'where do you live'];   // their question, quoted under your reply
const SCAN_EVERY_MIN = 30;
// Bump when the reader learns something new: the next sweep re-reads all your sent mail with it, and every recruiter's
// newest emails are read again. (2: skill-matrix forms and tables; 3: every statement kept in told_history;
// 4: bare answers to "location?", see answer.js; 5: "Re-Location" is not a city.)
const READER_VERSION = '5';
const TICK_SECONDS = 120;
const MAX_MESSAGES = 25;       // newest emails read per recruiter
const STATE = { sweptAt: 'told_sweep_at', reader: 'told_reader', result: 'told_sweep_result', error: 'told_last_error' };   // and told_scan:<address>, when each was last read
const hitOf = (st, m) => ({ ...st, at: localTime(m), mid: m.envelope?.messageId ?? null, subject: m.envelope?.subject ?? '' });

// Read your sent mail to each address; store the newest statement. Returns how many addresses got a city.
async function scanAddresses(addresses) {
  if (!addresses.length || !emailConfigured()) return 0;
  let found = 0;
  await withAllMail(async (client, takeTurns) => {
    for (const a of addresses) {
      // Only mail since this recruiter was last read, or since the last sweep (which already read everything before
      // it). Neither yet: the newest 25.
      const since = getState(`told_scan:${a}`, '') || getState(STATE.sweptAt, '');
      const query = `from:me to:${a}${since ? ` ${gmailAfter(since)}` : ''}`;
      const uids = await searchMail(client, query);
      const newest = [...uids].sort((x, y) => y - x).slice(0, MAX_MESSAGES);
      let hit = false;
      for (const m of oldestFirst(await fetchMail(client, newest))) {   // each goes in the history, the newest ends up current
        const st = findStatement(await bodyOf(client, m));
        if (st && recordTold(a, hitOf(st, m))) hit = true;
      }
      if (hit) found++;
      await readConversation(client, a);
      setState(`told_scan:${a}`, now());
      await takeTurns();
    }
  });
  return found;
}

// ── The twice-a-day sweep ───────────────────────────────────────────────────

// full: your whole sent history. Otherwise from a day before the last sweep (Gmail's after: is by day on some servers).
async function sweep({ full = false } = {}) {
  if (!emailConfigured()) throw new Error('Gmail is not configured');
  const since = full ? '' : getState(STATE.sweptAt, '');
  const query = `from:me (${PHRASES.map(p => `"${p}"`).join(' OR ')})${since ? ` ${gmailAfter(since)}` : ''}`;
  const mine = ownAddresses();
  let read = 0, saved = 0;
  await withAllMail(async (client) => {
    for (const m of oldestFirst(await fetchMail(client, await searchMail(client, query)))) {   // so the newest statement ends up stored
      const to = [...new Set(people(m.envelope?.to).map((p) => p.address).filter((a) => !mine.has(a)))];
      if (!to.length || to.length > 5) continue;   // nobody, or a mass email: not something you told one recruiter
      read++;
      const st = findStatement(await bodyOf(client, m));
      if (full) correctTold(m.envelope?.messageId, st?.place ?? '');
      if (!st) continue;
      for (const a of to) if (recordTold(a, hitOf(st, m))) saved++;
    }
  });
  setState(STATE.sweptAt, now());
  if (full) {
    setState(STATE.reader, READER_VERSION);
    db.prepare(`UPDATE state SET value = '' WHERE key LIKE 'told_scan:%'`).run();
  }
  // "0 emails read" reads like the check failed; it actually means the search found no new mentions of
  // your location since last time, which is the normal case.
  setState(STATE.result, read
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
  return { hours: SWEEP_HOURS.map(hr), last: getState(STATE.sweptAt, ''), result: getState(STATE.result, ''), running: Boolean(sweeping),
    error: getState(STATE.error, ''), recruiters: db.prepare(`SELECT COUNT(*) n FROM told_locations`).get().n,
    manual: db.prepare(`SELECT COUNT(*) n FROM told_locations WHERE source = 'manual'`).get().n };
}
// Shown in Settings; logged only when it changes, not on every retry.
function noteError(doing, error) {
  const message = readError(error);
  if (getState(STATE.error, '') !== message) logEvent('error', 'told_location', null, `${doing}: ${message}`);
  setState(STATE.error, message);
}

let sweeping = null;   // the sweep under way, for others to wait on
function runSweep(full) {
  sweeping ??= sweep({ full })
    .then(() => setState(STATE.error, ''), (e) => noteError('Location sweep', e))
    .finally(() => { sweeping = null; });
  return sweeping;
}
// The first ever, or a better reader: all of your history.
const needsFullSweep = () => !getState(STATE.sweptAt, '') || getState(STATE.reader, '') !== READER_VERSION;
// Its part of Scan Gmail (../scan.js): a sweep of everything since the last one. Resolves when it is done.
export const scanLocations = () => runSweep(needsFullSweep());

// Recruiters with an email still waiting on you (Ready, Needs attention, Queued), not read in the last 30 min, or
// never checked for a conversation or for its latest reply (so both reach every waiting recruiter on the first ticks).
const neverRead = (c) => !c || (c.count > 0 && !c.latest_at);
function staleAddresses() {
  const cutoff = ago(SCAN_EVERY_MIN * MINUTE);
  return db.prepare(`SELECT DISTINCT lower(to_email) a FROM applications WHERE status IN ('draft','held','queued','failed')`).all()
    .map(r => r.a).filter(a => a && (getState(`told_scan:${a}`, '') < cutoff || neverRead(conversationWith(a))));
}

export function startToldScanner() {
  // It searches with Gmail's own search syntax (X-GM-RAW), so it only runs for Gmail.
  if (config.mail.id !== 'gmail') { logEvent('info', 'told', null, `"Location mentioned" reads Gmail only; off for ${config.mail.name}`); return () => {}; }
  let timer, busy = false, stopped = false;
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const full = needsFullSweep();
      if (!sweeping && (full || getState(STATE.sweptAt, '') < lastSlot())) await runSweep(full);
      const todo = staleAddresses().slice(0, 40);
      if (todo.length) await scanAddresses(todo);
      if (getState(STATE.error, '')) setState(STATE.error, '');
    } catch (e) {
      noteError('Reading your sent mail for locations', e);
    } finally {
      busy = false;
      if (!stopped) timer = setTimeout(tick, TICK_SECONDS * 1000);
    }
  };
  timer = setTimeout(tick, 15_000);
  return () => { stopped = true; clearTimeout(timer); };
}
