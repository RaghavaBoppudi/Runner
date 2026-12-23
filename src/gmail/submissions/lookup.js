// Reads everything that belongs to one RTR: its thread, and separate emails between you and that sender's company from
// 3 days before to 2 weeks after. Your emails with attachments (other than a lone resume) are "docs sent". Theirs give
// the Status: whether they asked for your I-94 or said they couldn't pull it, and whether you then sent a copy.
import { db, fmtLocal, now } from '../../core/db.js';
import { FREE_MAIL } from '../../recruiters/address.js';
import { bodyOf, gmailAfter } from '../client.js';
import { fromMe, headerMap, localTime, ownWords, plainOf } from '../messages.js';
import { findStatement } from '../told/statement.js';
import { aiRead } from './ai.js';
import { attachmentsOf, formFirst, readCached, sendsDocs } from './attachments.js';
import {
  hasDetails, I94_UNABLE, i94Ask, isEmbeddedPicture, isSignatureImage, kindByName, PP_ASK, sendsI94, statusLine, typedIds, typedKinds,
} from './documents.js';
import { roleLocationIn, rtrRole } from './rtr.js';

const DOCS_BEFORE_DAYS = 3;        // separate emails count from this long before the RTR (documents sometimes go first)…
const DOCS_WITHIN_DAYS = 14;       // …to this long after it

/**
 * Every email that belongs to one RTR: its whole thread, plus separate emails between you and that sender (anyone at
 * their company, unless it's a free-mail address) from 3 days before the RTR to 2 weeks after: yours with attachments,
 * theirs that mention the I-94. Documents often go in a later email, or a new one with its own subject.
 */
async function emailsFor(client, sub) {
  const at = sub.thread_at ?? sub.last_at;
  const t0 = Date.parse(at.replace(' ', 'T'));
  const from = fmtLocal(new Date(t0 - DOCS_BEFORE_DAYS * 86_400_000)), until = fmtLocal(new Date(t0 + DOCS_WITHIN_DAYS * 86_400_000));
  const fields = { uid: true, envelope: true, internalDate: true, bodyStructure: true, threadId: true };
  const found = new Map();
  const add = async (uids, keep) => {
    if (!uids?.length) return;
    for (const m of await client.fetchAll(uids, fields, { uid: true })) if (keep(m)) found.set(m.uid, m);
  };
  if (sub.thread_id) await add(await client.search({ threadId: sub.thread_id }, { uid: true }), (m) => localTime(m) >= from);
  const range = `${gmailAfter(from)} before:${Math.floor((t0 + (DOCS_WITHIN_DAYS + 1) * 86_400_000) / 1000)}`;
  const within = (m) => localTime(m) >= from && localTime(m) <= until;
  // The sender; for an RTR your recruiter passed on, the vendor it came from (your documents go to them directly, and
  // your recruiter's own company gets every one of your emails, so it says nothing).
  for (const address of [sub.origin || sub.sender]) {
    const domain = address.split('@')[1] ?? '';
    const who = FREE_MAIL.has(domain) ? address : domain;
    await add(await client.search({ gmraw: `from:me to:${who} has:attachment ${range}` }, { uid: true }), within);
    await add(await client.search({ gmraw: `from:${who} {i94 "i-94" "i 94"} ${range}` }, { uid: true }), within);
  }
  return [...found.values()].sort((a, b) => new Date(a.internalDate) - new Date(b.internalDate));
}

// The email an RTR answered: Gmail starts a new thread when the subject changes ("RTR" after "Re: Senior AI Engineer"),
// so it's found by the RTR's In-Reply-To / References, then earlier in its own thread. Nearest first, up to three.
const bareId = (id) => String(id ?? '').trim().replace(/^<|>$/g, '');
async function parentsOf(client, sub, emails) {
  const fields = { uid: true, envelope: true, internalDate: true, bodyStructure: true, threadId: true, headers: ['in-reply-to', 'references'] };
  const byId = async (id) => {
    if (!id) return null;
    const uids = await client.search({ gmraw: `rfc822msgid:${bareId(id)}` }, { uid: true });
    return uids?.length ? (await client.fetchAll(uids.slice(0, 1), fields, { uid: true }))[0] ?? null : null;
  };
  const out = [], seen = new Set([bareId(sub.message_id)]);
  const keep = (m) => { const id = bareId(m?.envelope?.messageId); if (m && !seen.has(id)) { seen.add(id); out.push(m); } };
  const rtr = await byId(sub.message_id);
  if (rtr) {
    const h = headerMap(rtr.headers);
    const refs = [...String(h['in-reply-to'] ?? '').match(/<[^<>]+>/g) ?? [], ...(String(h.references ?? '').match(/<[^<>]+>/g) ?? []).reverse()];
    for (const id of [...new Set(refs.map(bareId))].slice(0, 3)) { if (!seen.has(id)) keep(await byId(id)); }
  }
  const at = sub.thread_at ?? sub.last_at;
  for (const m of emails.filter((e) => sub.thread_id && String(e.threadId ?? '') === String(sub.thread_id) && localTime(e) < at).reverse()) keep(m);
  // Neither: a fresh "RTR" email after a call. The nearest earlier email between you and that sender, up to two weeks
  // before, is most likely about the same job.
  if (!out.length) {
    const t0 = Date.parse(at.replace(' ', 'T'));
    const range = `${gmailAfter(fmtLocal(new Date(t0 - DOCS_WITHIN_DAYS * 86_400_000)))} before:${Math.floor(t0 / 1000)}`;
    const uids = (await client.search({ gmraw: `{from:${sub.sender} to:${sub.sender}} ${range}` }, { uid: true })) ?? [];
    const near = uids.length ? (await client.fetchAll(uids.slice(-10), fields, { uid: true })).filter((m) => localTime(m) < at)
      .sort((x, y) => new Date(y.internalDate) - new Date(x.internalDate)) : [];
    for (const m of near.slice(0, 2)) keep(m);
  }
  return out.slice(0, 3);
}

/**
 * Reads everything that belongs to one RTR and saves what you sent, where you told them you live, the licence state,
 * the job's role and location (from the RTR, else the email it replied to) and Status. In the RTR's own thread any
 * reply of yours from the RTR on, with attachments or your details typed out, counts; a separate email needs
 * attachments beyond a lone resume (carriesDocs). With Claude on (ai.js) its reading fills what the rules miss.
 */
export async function lookUp(client, sub, mine) {
  const emails = await emailsFor(client, sub);
  const rtrAt = sub.thread_at ?? sub.last_at;
  let ask = '';
  const raise = (a) => { if (a === 'unable' || (a === 'asked' && !ask)) ask = a; };
  let told = null, toldSource = '', dl = null, dlFile = '', first = null, pp = false;
  const kinds = new Set(), unnamed = new Set(), replies = [];
  let rtrText = '';
  for (const m of emails) {
    const body = await bodyOf(client, m);
    const words = ownWords(body);
    if (bareId(m.envelope?.messageId) === bareId(sub.message_id)) rtrText = plainOf(body);
    const inThread = sub.thread_id && String(m.threadId ?? '') === String(sub.thread_id);
    if (inThread && localTime(m) < rtrAt) continue;   // before the RTR: what it replied to, read below
    if (!fromMe(m, mine)) { raise(i94Ask(words)); if (PP_ASK.test(words)) pp = true; continue; }
    if (I94_UNABLE.test(words)) raise('unable');   // "there seems to be an issue with my travel history"
    const list = attachmentsOf(m.bodyStructure);
    const details = hasDetails(words);
    const typed = typedIds(words);
    if (!(inThread ? list.length > 0 || details || typed : typed || await sendsDocs(client, m, list))) continue;
    first ??= m;
    replies.push(words);
    if (details) kinds.add('details');
    const ids = typedKinds(words);
    for (const k of ids) kinds.add(k);
    if (typed && !details && !ids.length) kinds.add('details');
    if (!told) { told = findStatement(body); if (told) toldSource = 'email'; }
    if (list.length && sendsI94(words)) kinds.add('i94');
    for (const a of [...list].filter((f) => !isSignatureImage(f)).sort((x, y) => formFirst(x) - formFirst(y))) {   // logos: not worth reading
      const got = await readCached(client, m, a);
      if (got.told && !told) { told = got.told; toldSource = a.name; }
      if (got.dl && !dl) { dl = got.dl; dlFile = a.name; }
      const kind = got.dl ? 'dl' : got.i94 ? 'i94' : got.visa ? 'visa' : got.passport ? 'passport' : got.diploma ? 'diploma' : got.told ? 'matrix' : kindByName(a.name) || 'other';
      if (kind === 'other' && isEmbeddedPicture(a)) continue;   // a picture in the text that isn't a document
      if (kind !== 'other' || !isSignatureImage(a)) kinds.add(kind);
      if (kind === 'other' && sendsI94(words)) kinds.add('i94');   // "attached is my I-94": the file is it
      else if (kind === 'other' && !isSignatureImage(a)) unnamed.add(a.name);
    }
  }
  // The role and where the job is: the RTR's own words, then the email it replied to.
  const parents = [];
  for (const m of await parentsOf(client, sub, emails)) {
    const body = await bodyOf(client, m);
    parents.push({ subject: m.envelope?.subject ?? '', text: plainOf(body) });
    // Where you live, as you put it in the email they answered with the RTR ("I'm based out of Florida…").
    if (!told && fromMe(m, mine)) { told = findStatement(body); if (told) toldSource = 'your email before the RTR'; }
  }
  let roleFound = '', roleLocation = roleLocationIn(rtrText);
  for (const p of parents) {
    if (!roleFound && sub.role === 'Role not named') { const r = rtrRole(p.subject, p.text); if (r !== 'Role not named') roleFound = r; }
    roleLocation ||= roleLocationIn(p.text);
  }
  roleLocation ||= sub.job_location || '';
  const ai = await aiRead({ rtr: { subject: sub.subject, text: rtrText }, parent: parents[0] ?? null, replies });
  if (ai) {
    if (ai.i94 && !ask) raise(ai.i94);
    if (ai.passport_number_asked) pp = true;
  }
  const status = statusLine(ask, [...kinds], { pp, noRtr: Boolean(sub.no_rtr), files: [...unnamed] });
  db.prepare(`UPDATE submissions SET docs_at = ?, docs_message_id = ?, told = ?, told_source = ?, dl_state = ?, dl_city = ?, dl_file = ?, dl_quote = ?,
              role_found = ?, role_location = ?, ai = ?, status = ?, checked_at = ?, updated_at = ? WHERE id = ?`)
    .run(first ? localTime(first) : null, first?.envelope?.messageId ?? null, told?.place ?? null, toldSource || null,
      dl?.state ?? null, dl?.city || null, dlFile || null, dl?.quote || null, roleFound || null, roleLocation || null, ai ? JSON.stringify(ai) : null,
      status, now(), now(), sub.id);
}
