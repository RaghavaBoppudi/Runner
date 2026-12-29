// Reads everything that belongs to one RTR: its thread, and separate emails between you and that sender's company from
// 3 days before to 2 weeks after. Your emails with attachments (other than a lone resume) are "docs sent". Theirs give
// the Status: whether they asked for your I-94 or said they couldn't pull it, and whether you then sent a copy.
import { db } from '../../core/db.js';
import { DAY, fmtLocal, now, parseLocal } from '../../core/time.js';
import { domainPart, FREE_MAIL } from '../../recruiters/address.js';
import { bareId, bodyOf, fetchMail, gmailAfter, oldestFirst, searchMail } from '../client.js';
import { fromMe, headerMap, localTime, ownWords, plainOf } from '../messages.js';
import { findStatement } from '../told/statement.js';
import { aiRead } from './ai.js';
import { attachmentsOf, documentKind, formFirst, readCached, sendsDocs } from './attachments.js';
import {
  hasDetails, I94_UNABLE, i94Ask, isEmbeddedPicture, isSignatureImage, kindByName, PP_ASK, sendsI94, statusLine, typedIds, typedKinds,
} from './documents.js';
import { ROLE_NOT_NAMED, roleLocationIn, rtrRole } from './rtr.js';

const DOCS_BEFORE_DAYS = 3;        // separate emails count from this long before the RTR (documents sometimes go first)…
const DOCS_WITHIN_DAYS = 14;       // …to this long after it

/** When the RTR came, as Runner writes times. */
const cameAt = (sub) => sub.thread_at ?? sub.last_at;
const inThread = (sub, m) => Boolean(sub.thread_id) && String(m.threadId ?? '') === String(sub.thread_id);
/** Gmail's search syntax for "before this moment" (ms). */
const gmailBefore = (ms) => `before:${Math.floor(ms / 1000)}`;

/**
 * Every email that belongs to one RTR: its whole thread, plus separate emails between you and that sender (anyone at
 * their company, unless it's a free-mail address) from 3 days before the RTR to 2 weeks after: yours with attachments,
 * theirs that mention the I-94. Documents often go in a later email, or a new one with its own subject.
 */
async function emailsFor(client, sub) {
  const t0 = parseLocal(cameAt(sub)).getTime();
  const from = fmtLocal(new Date(t0 - DOCS_BEFORE_DAYS * DAY)), until = fmtLocal(new Date(t0 + DOCS_WITHIN_DAYS * DAY));
  const found = new Map();
  const add = async (uids, keep) => {
    for (const m of await fetchMail(client, uids || [], { threadId: true })) if (keep(m)) found.set(m.uid, m);
  };
  if (sub.thread_id) await add(await client.search({ threadId: sub.thread_id }, { uid: true }), (m) => localTime(m) >= from);
  // The sender; for an RTR your recruiter passed on, the vendor it came from (your documents go to them directly, and
  // your recruiter's own company gets every one of your emails, so it says nothing).
  const address = sub.origin || sub.sender;
  const domain = domainPart(address);
  const who = FREE_MAIL.has(domain) ? address : domain;
  const range = `${gmailAfter(from)} ${gmailBefore(t0 + (DOCS_WITHIN_DAYS + 1) * DAY)}`;
  const within = (m) => localTime(m) >= from && localTime(m) <= until;
  await add(await searchMail(client, `from:me to:${who} has:attachment ${range}`), within);
  await add(await searchMail(client, `from:${who} {i94 "i-94" "i 94"} ${range}`), within);
  return oldestFirst([...found.values()]);
}

// The email an RTR answered: Gmail starts a new thread when the subject changes ("RTR" after "Re: Senior AI Engineer"),
// so it's found by the RTR's In-Reply-To / References, then earlier in its own thread. Nearest first, up to three.
async function parentsOf(client, sub, emails) {
  const fields = { threadId: true, headers: ['in-reply-to', 'references'] };
  const byId = async (id) => (id ? (await fetchMail(client, (await searchMail(client, `rfc822msgid:${bareId(id)}`)).slice(0, 1), fields))[0] ?? null : null);
  const out = [], seen = new Set([bareId(sub.message_id)]);
  const keep = (m) => { const id = bareId(m?.envelope?.messageId); if (m && !seen.has(id)) { seen.add(id); out.push(m); } };
  const rtr = await byId(sub.message_id);
  if (rtr) {
    const h = headerMap(rtr.headers);
    const idsIn = (header) => String(header ?? '').match(/<[^<>]+>/g) ?? [];
    const refs = [...idsIn(h['in-reply-to']), ...idsIn(h.references).reverse()];
    for (const id of [...new Set(refs.map(bareId))].slice(0, 3)) { if (!seen.has(id)) keep(await byId(id)); }
  }
  const at = cameAt(sub);
  for (const m of emails.filter((e) => inThread(sub, e) && localTime(e) < at).reverse()) keep(m);
  // Neither: a fresh "RTR" email after a call. The nearest earlier email between you and that sender, up to two weeks
  // before, is most likely about the same job.
  if (!out.length) {
    const t0 = parseLocal(at).getTime();
    const uids = await searchMail(client, `{from:${sub.sender} to:${sub.sender}} ${gmailAfter(fmtLocal(new Date(t0 - DOCS_WITHIN_DAYS * DAY)))} ${gmailBefore(t0)}`);
    const near = (await fetchMail(client, uids.slice(-10), fields)).filter((m) => localTime(m) < at)
      .sort((x, y) => new Date(y.internalDate) - new Date(x.internalDate));
    for (const m of near.slice(0, 2)) keep(m);
  }
  return out.slice(0, 3);
}

/** What the emails of one RTR have shown so far; the readers below fill it in. */
const nothingYet = () => ({
  ask: '', passportAsked: false,           // what they asked for: the I-94 ('asked' | 'unable'), the passport number
  first: null, replies: [],                // your first email that answered it, and your own words in each
  kinds: new Set(), unnamed: new Set(),    // what you sent (documents.js), and files Runner couldn't place
  told: null, toldSource: '', dl: null, dlFile: '', rtrText: '',
});
const raiseAsk = (seen, ask) => { if (ask === 'unable' || (ask === 'asked' && !seen.ask)) seen.ask = ask; };
const noteTold = (seen, told, source) => { if (!seen.told && told) Object.assign(seen, { told, toldSource: source }); };

/** What the files on one of your emails are. */
async function readFiles(client, m, files, words, seen) {
  for (const file of files.filter((f) => !isSignatureImage(f)).sort((x, y) => formFirst(x) - formFirst(y))) {   // logos: not worth reading
    const got = await readCached(client, m, file);
    noteTold(seen, got.told, file.name);
    if (got.dl && !seen.dl) Object.assign(seen, { dl: got.dl, dlFile: file.name });
    const kind = documentKind(got) || (got.told ? 'matrix' : kindByName(file.name) || 'other');
    if (kind === 'other' && isEmbeddedPicture(file)) continue;   // a picture in the text that isn't a document
    seen.kinds.add(kind);
    if (kind !== 'other') continue;
    if (sendsI94(words)) seen.kinds.add('i94');   // "attached is my I-94": the file is it
    else seen.unnamed.add(file.name);
  }
}

/** One email of yours: does it answer the RTR, and with what? */
async function readYours(client, m, body, words, sub, seen) {
  if (I94_UNABLE.test(words)) raiseAsk(seen, 'unable');   // "there seems to be an issue with my travel history"
  const files = attachmentsOf(m.bodyStructure);
  const details = hasDetails(words), typed = typedIds(words);
  const answers = inThread(sub, m) ? files.length > 0 || details || typed : typed || await sendsDocs(client, m, files);
  if (!answers) return;
  seen.first ??= m;
  seen.replies.push(words);
  const ids = typedKinds(words);
  for (const k of ids) seen.kinds.add(k);
  if (details || (typed && !ids.length)) seen.kinds.add('details');
  noteTold(seen, findStatement(body), 'email');
  if (files.length && sendsI94(words)) seen.kinds.add('i94');
  await readFiles(client, m, files, words, seen);
}

/** The emails the RTR replied to, as { subject, text }; and where you live, as you put it in one of them ("I'm based out of Florida…"). */
async function readParents(client, sub, emails, mine, seen) {
  const parents = [];
  for (const m of await parentsOf(client, sub, emails)) {
    const body = await bodyOf(client, m);
    parents.push({ subject: m.envelope?.subject ?? '', text: plainOf(body) });
    if (fromMe(m, mine)) noteTold(seen, findStatement(body), 'your email before the RTR');
  }
  return parents;
}

/**
 * Reads everything that belongs to one RTR and saves what you sent, where you told them you live, the licence state,
 * the job's role and location (from the RTR, else the email it replied to) and Status. In the RTR's own thread any
 * reply of yours from the RTR on, with attachments or your details typed out, counts; a separate email needs
 * attachments beyond a lone resume (carriesDocs). With Claude on (ai.js) its reading fills what the rules miss.
 */
export async function lookUp(client, sub, mine) {
  const emails = await emailsFor(client, sub);
  const seen = nothingYet();
  for (const m of emails) {
    const body = await bodyOf(client, m);
    const words = ownWords(body);
    if (bareId(m.envelope?.messageId) === bareId(sub.message_id)) seen.rtrText = plainOf(body);
    if (inThread(sub, m) && localTime(m) < cameAt(sub)) continue;   // before the RTR: what it replied to, read below
    if (fromMe(m, mine)) await readYours(client, m, body, words, sub, seen);
    else {
      raiseAsk(seen, i94Ask(words));
      if (PP_ASK.test(words)) seen.passportAsked = true;
    }
  }
  // The role and where the job is: the RTR's own words, then the email it replied to.
  const parents = await readParents(client, sub, emails, mine, seen);
  const roleFound = sub.role === ROLE_NOT_NAMED ? parents.map((p) => rtrRole(p.subject, p.text)).find((r) => r !== ROLE_NOT_NAMED) : null;
  const roleLocation = [seen.rtrText, ...parents.map((p) => p.text)].map(roleLocationIn).find(Boolean) || sub.job_location;
  const ai = await aiRead({ rtr: { subject: sub.subject, text: seen.rtrText }, parent: parents[0] ?? null, replies: seen.replies });
  if (ai?.i94 && !seen.ask) raiseAsk(seen, ai.i94);
  if (ai?.passport_number_asked) seen.passportAsked = true;

  const { first, told, dl } = seen;
  const status = statusLine(seen.ask, [...seen.kinds], { pp: seen.passportAsked, noRtr: Boolean(sub.no_rtr), files: [...seen.unnamed] });
  db.prepare(`UPDATE submissions SET docs_at = ?, docs_message_id = ?, told = ?, told_source = ?, dl_state = ?, dl_city = ?, dl_file = ?, dl_quote = ?,
              role_found = ?, role_location = ?, ai = ?, status = ?, checked_at = ?, updated_at = ? WHERE id = ?`)
    .run(first ? localTime(first) : null, first?.envelope?.messageId ?? null, told?.place ?? null, seen.toldSource || null,
      dl?.state ?? null, dl?.city || null, seen.dlFile || null, dl?.quote || null, roleFound || null, roleLocation || null, ai ? JSON.stringify(ai) : null,
      status, now(), now(), sub.id);
}
