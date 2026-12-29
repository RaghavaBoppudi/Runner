// Finds RTRs in your Gmail, read-only, the same way as the recruiter audit: the first pass reads your whole history a
// few hundred emails at a time and keeps its place by IMAP UID; later passes read only what's new.
//
// An email counts as an RTR when it is to you, from someone who isn't you or on your Cc list (your own recruiters
// send RTRs too, and those aren't submissions), isn't automated or a mailing list, and says "RTR" or "right to
// represent" in its subject or text.
import { config } from '../../core/config.js';
import { db, fmtLocal, getState, logEvent, now, setState, transaction } from '../../core/db.js';
import { ccSet } from '../../mail/cc.js';
import { companyDomain } from '../../recruiters/address.js';
import { extractPhone } from '../../text/phone.js';
import { backgroundReader } from '../background.js';
import { bodyOf, newUids } from '../client.js';
import { fromMe, headerMap, isAutomated, isBulk, localTime, ownWords, people, plainOf } from '../messages.js';
import { attachmentsOf, sendsDocs } from './attachments.js';
import { hasDetails, isResume, typedIds } from './documents.js';
import { lookUp } from './lookup.js';
import { isRtr, quotedOrigin } from './rtr.js';
import { recordRtr, threadSeen } from './store.js';

// Gmail's search, wide; isRtr below decides. Your own mail is left out here and again by address.
const QUERY = '{rtr "right to represent" "right-to-represent"} -from:me -in:chats -category:social -category:forums';
// Bump when the rules change, so the next pass reads all your mail again with them.
const RULES_VERSION = 11;

const BATCH = 100, PER_PASS = 500, LOOKUPS_PER_PASS = 20;
const CATCH_UP_SECONDS = 5, IDLE_MINUTES = 15;   // short waits while the first read is still going
const KEEP_LOOKING_DAYS = 14;      // an RTR is looked at again (documents, I-94 back and forth) for this long
const RECHECK_MINUTES = 30;
const recentSince = () => fmtLocal(new Date(Date.now() - KEEP_LOOKING_DAYS * 86_400_000));
// Your own addresses: mailbox, sender, and other addresses of yours the recruiter audit learned. Not the Cc list: RTRs
// from your recruiters are kept too, and sorted at read time (submissionRows), so adding or removing someone in
// Settings → Cc re-sorts the page at once, with nothing to re-read.
const selves = () => new Set([config.mailUser, config.senderEmail, ...JSON.parse(getState('recruiter_audit_aliases', '[]'))]
  .map((a) => String(a ?? '').trim().toLowerCase()).filter(Boolean));

// ── A pass ──────────────────────────────────────────────────────────────────

const STATE = { sentUid: 'submissions_sent_uid', uid: 'submissions_uid', validity: 'submissions_uidvalidity', done: 'submissions_done_at', error: 'submissions_error' };

export function submissionsStatus() {
  return {
    caughtUpAt: getState(STATE.done, ''),
    error: getState(STATE.error, ''),
    running: reader.isRunning(),
  };
}

// Your sent mail that might carry documents or IDs; sentPass decides.
const SENT_QUERY = '{has:attachment passport "date of birth" dob ssn "last 4" "dl number" visa i94 "i-94"} -in:chats';
const sentNear = db.prepare(`SELECT id FROM submissions WHERE (sender = :to OR origin = :to OR (:domain != '' AND (sender LIKE '%@' || :domain OR origin LIKE '%@' || :domain)))
                             AND abs(julianday(last_at) - julianday(:at)) <= 14 LIMIT 1`);

/** Reads up to PER_PASS of your sent emails past the saved UID; records a row for each vendor you sent documents to. */
async function sentPass(client, { mine, cc, takeTurns }) {
  const after = Number(getState(STATE.sentUid, '0'));
  const uids = await newUids(client, `from:me ${SENT_QUERY}`, after);
  const todo = uids.slice(0, PER_PASS);
  for (let i = 0; i < todo.length; i += BATCH) {
    const chunk = todo.slice(i, i + BATCH);
    const messages = await client.fetchAll(chunk, { uid: true, envelope: true, internalDate: true, bodyStructure: true, threadId: true }, { uid: true });
    const found = [];
    for (const m of messages.sort((a, b) => a.uid - b.uid)) {
      if (!fromMe(m, mine)) continue;
      const to = people(m.envelope?.to).filter((p) => !mine.has(p.address) && !cc.has(p.address) && !isAutomated(p.address));
      if (!to.length) continue;
      const files = attachmentsOf(m.bodyStructure);
      if (files.length && files.every(isResume)) continue;          // an application: a resume and nothing else
      // The cheap checks first: opening an email is the slow part.
      const threadId = m.threadId ? String(m.threadId) : null;
      if (threadId && threadSeen.get(threadId)) continue;            // an RTR's thread: that row has it already
      const at = localTime(m);
      const vendor = to[0];
      if (sentNear.get({ to: vendor.address, domain: companyDomain(vendor.address), at })) continue;        // an RTR from them close by: the same submission
      const body = await bodyOf(client, m);
      const words = ownWords(body);
      if (!typedIds(words) && !hasDetails(words) && !(await sendsDocs(client, m, files))) continue;
      const text = plainOf(body);
      found.push({ sender: vendor.address, name: vendor.name, subject: m.envelope?.subject ?? '', text, at, messageId: m.envelope?.messageId ?? null,
        threadId, phone: null, noRtr: true });
    }
    transaction(() => {
      for (const row of found) recordRtr(row);
      setState(STATE.sentUid, String(chunk.at(-1)));
    });
    await takeTurns();
  }
  return uids.length > todo.length;
}

/** Reads up to PER_PASS RTR emails past the saved UID, then looks for your reply to a few. Returns true while there's more. */
export async function submissionsPass(client, { mine = selves(), cc = ccSet(), takeTurns = async () => {} } = {}) {
  const validity = `${client.mailbox?.uidValidity ?? ''}/${RULES_VERSION}`;
  if (getState(STATE.validity, '') !== validity) {
    db.exec(`DELETE FROM submissions; DELETE FROM submission_threads; DELETE FROM submission_files;`);
    setState(STATE.uid, '0'); setState(STATE.sentUid, '0'); setState(STATE.done, ''); setState(STATE.validity, validity);
  }
  const after = Number(getState(STATE.uid, '0'));
  const uids = await newUids(client, QUERY, after);
  const todo = uids.slice(0, PER_PASS);
  let added = 0;
  for (let i = 0; i < todo.length; i += BATCH) {
    const chunk = todo.slice(i, i + BATCH);
    const messages = await client.fetchAll(chunk, { uid: true, envelope: true, internalDate: true, bodyStructure: true, threadId: true,
      headers: ['list-id', 'list-unsubscribe', 'precedence', 'auto-submitted'] }, { uid: true });
    const found = [];
    for (const m of messages.sort((a, b) => a.uid - b.uid)) {
      const from = people(m.envelope?.from)[0];
      if (!from || mine.has(from.address) || isAutomated(from.address) || isBulk(headerMap(m.headers))) continue;
      const body = await bodyOf(client, m);
      const text = plainOf(body);
      if (!isRtr(m.envelope?.subject, text)) continue;
      // From one of your recruiters: note who it was passed on from, in case you remove them from the Cc list later
      // or it really is another vendor's RTR they forwarded.
      const origin = cc.has(from.address) ? quotedOrigin(text, new Set([...mine, ...cc])) : null;
      found.push({ sender: from.address, name: from.name, origin: origin?.address, originName: origin?.name, subject: m.envelope?.subject ?? '', text, at: localTime(m),
        messageId: m.envelope?.messageId ?? null, threadId: m.threadId ? String(m.threadId) : null, phone: extractPhone(ownWords(body), from.address) });
    }
    transaction(() => {
      for (const rtr of found) if (recordRtr(rtr) === 'new') added++;
      setState(STATE.uid, String(chunk.at(-1)));
    });
    await takeTurns();
  }
  // Then your own sent mail: a vendor you sent anything beyond a resume to (DL, visa, passport number, …) is a
  // submission too, even if no RTR ever came. Read after the RTRs, so one that came with an RTR joins its row.
  const more = uids.length > todo.length || await sentPass(client, { mine, cc, takeTurns });
  if (!more) setState(STATE.done, now());

  const stale = fmtLocal(new Date(Date.now() - RECHECK_MINUTES * 60_000));
  const pending = db.prepare(`SELECT * FROM submissions WHERE checked_at IS NULL OR (last_at >= ? AND checked_at <= ?)
                              ORDER BY last_at DESC LIMIT ?`).all(recentSince(), stale, LOOKUPS_PER_PASS);
  for (const sub of pending) {
    await lookUp(client, sub, mine);   // several seconds each
    await takeTurns();
  }
  return { more: more || pending.length === LOOKUPS_PER_PASS, added };
}

// ── In the background ───────────────────────────────────────────────────────

const reader = backgroundReader({
  label: 'Submissions', event: 'submissions', errorKey: STATE.error,
  notConnected: 'Submissions are read from Gmail, and Gmail isn\'t set up. Open Settings to connect it.',
  firstAfterSeconds: 45, catchUpSeconds: CATCH_UP_SECONDS, idleMinutes: IDLE_MINUTES,
  pass: async (client, takeTurns) => {
    const { more, added } = await submissionsPass(client, { takeTurns });
    if (added) logEvent('info', 'submissions', null, `Submissions: ${added} new RTR${added === 1 ? '' : 's'} found in your Gmail`);
    return more;
  },
});
export const startSubmissions = reader.start;
/**
 * Its part of Scan Gmail (../scan.js): reads new RTRs, and looks again at the RTRs of the last KEEP_LOOKING_DAYS for your
 * replies, documents and the role. Older ones are left as they are: each look takes seconds, and little changes in them.
 */
export const scanSubmissions = () => reader.scan(() => db.prepare(`UPDATE submissions SET checked_at = NULL WHERE last_at >= ?`).run(recentSince()));
/** How many RTRs are still waiting for a look. */
export const submissionsToCheck = () => db.prepare(`SELECT COUNT(*) n FROM submissions WHERE checked_at IS NULL`).get().n;
