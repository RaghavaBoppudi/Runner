// Finds RTRs in your Gmail, read-only, the same way as the recruiter audit: the first pass reads your whole history,
// later ones only what is new (../passes.js).
//
// An email counts as an RTR when it is to you, from someone who isn't you or on your Cc list (your own recruiters
// send RTRs too, and those aren't submissions), isn't automated or a mailing list, and says "RTR" or "right to
// represent" in its subject or text.
import { config } from '../../core/config.js';
import { db, getState, logEvent, setState } from '../../core/db.js';
import { ago, DAY, MINUTE, now } from '../../core/time.js';
import { ccSet } from '../../mail/cc.js';
import { cleanAddress, companyDomain } from '../../recruiters/address.js';
import { extractPhone } from '../../text/phone.js';
import { backgroundReader } from '../background.js';
import { bodyOf } from '../client.js';
import { BULK_HEADERS, fromMe, headerMap, isAutomated, isBulk, localTime, ownWords, people, plainOf } from '../messages.js';
import { readNewMail, startOverIfNeeded } from '../passes.js';
import { attachmentsOf, sendsDocs } from './attachments.js';
import { hasDetails, isResume, typedIds } from './documents.js';
import { lookUp } from './lookup.js';
import { isRtr, quotedOrigin } from './rtr.js';
import { recordRtr, threadSeen } from './store.js';

// Gmail's search, wide; isRtr below decides. Your own mail is left out here and again by address.
const QUERY = '{rtr "right to represent" "right-to-represent"} -from:me -in:chats -category:social -category:forums';
// Bump when the rules change, so the next pass reads all your mail again with them.
const RULES_VERSION = 11;

const LOOKUPS_PER_PASS = 20;
const CATCH_UP_SECONDS = 5, IDLE_MINUTES = 15;   // short waits while the first read is still going
const KEEP_LOOKING_DAYS = 14;      // an RTR is looked at again (documents, I-94 back and forth) for this long
const RECHECK_MINUTES = 30;
const recentSince = () => ago(KEEP_LOOKING_DAYS * DAY);
// Your own addresses: mailbox, sender, and other addresses of yours the recruiter audit learned. Not the Cc list: RTRs
// from your recruiters are kept too, and sorted at read time (submissionRows), so adding or removing someone in
// Settings → Cc re-sorts the page at once, with nothing to re-read.
const selves = () => new Set([config.mailUser, config.senderEmail, ...JSON.parse(getState('recruiter_audit_aliases', '[]'))]
  .map(cleanAddress).filter(Boolean));

// ── A pass ──────────────────────────────────────────────────────────────────

const STATE = { sentUid: 'submissions_sent_uid', uid: 'submissions_uid', validity: 'submissions_uidvalidity', done: 'submissions_done_at', error: 'submissions_error' };

export function submissionsStatus() {
  return {
    caughtUpAt: getState(STATE.done, ''),
    error: getState(STATE.error, ''),
    running: reader.isRunning(),
  };
}

// Your sent mail that might carry documents or IDs; documentsSent decides.
const SENT_QUERY = '{has:attachment passport "date of birth" dob ssn "last 4" "dl number" visa i94 "i-94"} -in:chats';
const sentNear = db.prepare(`SELECT id FROM submissions WHERE (sender = :to OR origin = :to OR (:domain != '' AND (sender LIKE '%@' || :domain OR origin LIKE '%@' || :domain)))
                             AND abs(julianday(last_at) - julianday(:at)) <= 14 LIMIT 1`);

const threadOf = (m) => (m.threadId ? String(m.threadId) : null);
const byUid = (messages) => messages.sort((a, b) => a.uid - b.uid);

/** A row for a vendor this sent email took documents to, or null. The cheap checks come first: opening an email is the slow part. */
async function documentsSent(client, m, { mine, cc }) {
  if (!fromMe(m, mine)) return null;
  const vendor = people(m.envelope?.to).find((p) => !mine.has(p.address) && !cc.has(p.address) && !isAutomated(p.address));
  if (!vendor) return null;
  const files = attachmentsOf(m.bodyStructure);
  if (files.length && files.every(isResume)) return null;             // an application: a resume and nothing else
  const threadId = threadOf(m);
  if (threadId && threadSeen.get(threadId)) return null;              // an RTR's thread: that row has it already
  const at = localTime(m);
  if (sentNear.get({ to: vendor.address, domain: companyDomain(vendor.address), at })) return null;   // an RTR from them close by: the same submission
  const body = await bodyOf(client, m);
  const words = ownWords(body);
  if (!typedIds(words) && !hasDetails(words) && !(await sendsDocs(client, m, files))) return null;
  return { sender: vendor.address, name: vendor.name, subject: m.envelope?.subject ?? '', text: plainOf(body), at, messageId: m.envelope?.messageId ?? null,
    threadId, phone: null, noRtr: true };
}

/** The RTR this email is, or null. */
async function rtrIn(client, m, { mine, cc }) {
  const from = people(m.envelope?.from)[0];
  if (!from || mine.has(from.address) || isAutomated(from.address) || isBulk(headerMap(m.headers))) return null;
  const body = await bodyOf(client, m);
  const text = plainOf(body);
  if (!isRtr(m.envelope?.subject, text)) return null;
  // From one of your recruiters: note who it was passed on from, in case you remove them from the Cc list later
  // or it really is another vendor's RTR they forwarded.
  const origin = cc.has(from.address) ? quotedOrigin(text, new Set([...mine, ...cc])) : null;
  return { sender: from.address, name: from.name, origin: origin?.address, originName: origin?.name, subject: m.envelope?.subject ?? '', text, at: localTime(m),
    messageId: m.envelope?.messageId ?? null, threadId: threadOf(m), phone: extractPhone(ownWords(body), from.address) };
}

/** Reads new RTR emails, then looks for your reply to a few. Returns { more, added }: more while there is history left. */
export async function submissionsPass(client, { mine = selves(), cc = ccSet(), takeTurns = async () => {} } = {}) {
  startOverIfNeeded(client, STATE.validity, RULES_VERSION, () => {
    db.exec(`DELETE FROM submissions; DELETE FROM submission_threads; DELETE FROM submission_files;`);
    setState(STATE.uid, '0'); setState(STATE.sentUid, '0'); setState(STATE.done, '');
  });
  let added = 0;
  // One batch: what `find` makes of each email, saved together.
  const reading = (find) => async (messages) => {
    const found = [];
    for (const m of byUid(messages)) { const row = await find(client, m, { mine, cc }); if (row) found.push(row); }
    return () => { for (const row of found) if (recordRtr(row) === 'new' && !row.noRtr) added++; };
  };
  // New RTRs first. Then your own sent mail: a vendor you sent anything beyond a resume to (DL, visa, passport number, …) is a
  // submission too, even if no RTR ever came. Read after the RTRs, so one that came with an RTR joins its row.
  const more = await readNewMail(client, { query: QUERY, uidKey: STATE.uid, fields: { threadId: true, headers: BULK_HEADERS }, takeTurns, read: reading(rtrIn) })
    || await readNewMail(client, { query: `from:me ${SENT_QUERY}`, uidKey: STATE.sentUid, fields: { threadId: true }, takeTurns, read: reading(documentsSent) });
  if (!more) setState(STATE.done, now());

  const pending = db.prepare(`SELECT * FROM submissions WHERE checked_at IS NULL OR (last_at >= ? AND checked_at <= ?)
                              ORDER BY last_at DESC LIMIT ?`).all(recentSince(), ago(RECHECK_MINUTES * MINUTE), LOOKUPS_PER_PASS);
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
