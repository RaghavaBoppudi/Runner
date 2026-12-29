// Reading the user's Gmail over IMAP, read-only. Shared by the location reader (told/), the recruiter audit
// (recruiter-audit.js) and Submissions (submissions/), so all use one connection and never write to the mailbox.
import { ImapFlow } from 'imapflow';
import { config } from '../core/config.js';
import { DAY, parseLocal } from '../core/time.js';

// One IMAP connection, reused by every reader instead of a fresh TLS login each time one runs. Opening a new
// connection that often was unreliable in practice (frequent "Connection not available" / "Socket timeout" at the
// next tick): Gmail does not love a new IMAP login every couple of minutes. `usable` is ImapFlow's own flag for
// "still good"; after a drop or an error the next caller opens a fresh one.
let shared = null;
async function imapClient() {
  if (shared?.usable) return shared;
  if (shared) { try { await shared.logout(); } catch { /* already gone */ } }
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: config.mailUser, pass: config.mailPassword }, logger: false });
  client.on('error', () => { if (shared === client) shared = null; });
  client.on('close', () => { if (shared === client) shared = null; });
  await client.connect();
  shared = client;
  return client;
}

async function allMailPath(client) {
  const boxes = await client.list();
  return boxes.find((b) => b.specialUse === '\\All')?.path ?? '[Gmail]/All Mail';
}

/**
 * Runs fn(client, takeTurns) with All Mail open read-only. Callers queue on ImapFlow's mailbox lock, so two readers
 * never interleave on the one connection. A long read awaits takeTurns() between its steps: whoever is waiting goes
 * first, then it carries on. Without that, one long read keeps the others waiting for minutes. Any error drops the
 * connection, and the next caller reconnects.
 */
export async function withAllMail(fn) {
  const client = await imapClient();
  try {
    const path = await allMailPath(client);
    const open = () => client.getMailboxLock(path, { readOnly: true });
    let lock = await open();
    const takeTurns = async () => { lock.release(); lock = await open(); };   // releasing a lock twice does nothing
    try { return await fn(client, takeTurns); } finally { lock.release(); }
  } catch (error) {
    if (shared === client) shared = null;
    throw error;
  }
}

/** Gmail's search syntax for "after this local time", a day early because after: is by day on some servers. */
export const gmailAfter = (localTime) => `after:${Math.floor(parseLocal(localTime).getTime() / 1000) - DAY / 1000}`;

/** The UIDs that match a Gmail search. */
export const searchMail = async (client, gmraw) => (await client.search({ gmraw }, { uid: true })) || [];

/** These emails: who, when and what they are made of (bodyOf reads their text), plus any `extra` fields. */
export const fetchMail = async (client, uids, extra = {}) => (uids.length
  ? client.fetchAll(uids, { uid: true, envelope: true, internalDate: true, bodyStructure: true, ...extra }, { uid: true }) : []);

export const oldestFirst = (messages) => messages.sort((a, b) => new Date(a.internalDate ?? 0) - new Date(b.internalDate ?? 0));

/** The UIDs past `after` that match a Gmail search, oldest first. */
export async function newUids(client, gmraw, after) {
  // "N:*" always matches the newest message, even when it is older than N, so filter to what is really new.
  const uids = await client.search({ uid: `${after + 1}:*`, gmraw }, { uid: true });
  return (uids || []).filter((uid) => uid > after).sort((a, b) => a - b);
}

export const htmlToText = (h) => String(h).replace(/<\/t[dh]>\s*<t[dh][^>]*>/gi, ': ').replace(/<(?:br|\/p|\/div|\/li|\/tr)[^>]*>/gi, '\n').replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '\n> quoted\n')
  .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

function textPart(node, want) {
  if (!node) return null;
  if (node.type === want && node.disposition !== 'attachment') return node.part ?? '1';
  for (const c of node.childNodes ?? []) { const p = textPart(c, want); if (p) return p; }
  return null;
}

/** Both text parts of a message fetched with bodyStructure: the HTML keeps table cells apart, the plain part is cleanest for sentences. */
export async function bodyOf(client, msg) {
  return { plain: await partText(client, msg, 'text/plain'), html: await partText(client, msg, 'text/html') };
}

/** A message's text in one download: its plain part, or its HTML part as text when it has no plain one. */
export async function textOf(client, msg) {
  return await partText(client, msg, 'text/plain') || htmlToText(await partText(client, msg, 'text/html'));
}

async function partText(client, msg, type) {
  const part = textPart(msg.bodyStructure, type);
  if (!part) return '';
  return (await downloadPart(client, msg.uid, part)).toString('utf8');
}

/** One part of an email (its text, an attachment) as bytes. */
export async function downloadPart(client, uid, part) {
  const { content } = await client.download(uid, part, { uid: true });
  const chunks = [];
  for await (const c of content) chunks.push(c);
  return Buffer.concat(chunks);
}

/** A Message-ID without its angle brackets, as Gmail's rfc822msgid: search takes it. */
export const bareId = (id) => String(id ?? '').trim().replace(/^<|>$/g, '');

// Opens that exact email in Gmail (in the account Runner sends from).
export function gmailLink(messageId) {
  if (!messageId) return '';
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(config.mailUser ?? '')}#search/${encodeURIComponent(`rfc822msgid:${bareId(messageId)}`)}`;
}
