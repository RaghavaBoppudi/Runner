// Reading the user's Gmail over IMAP, read-only. Shared by the location reader (told.js) and the recruiter audit
// (recruiter-audit.js), so both use one connection and never write to the mailbox.
import { ImapFlow } from 'imapflow';
import { config } from '../core/config.js';

// One IMAP connection, reused by every reader instead of a fresh TLS login each time one runs. Opening a new
// connection that often was unreliable in practice (frequent "Connection not available" / "Socket timeout" at the
// next tick): Gmail does not love a new IMAP login every couple of minutes. `usable` is ImapFlow's own flag for
// "still good"; after a drop or an error the next caller opens a fresh one.
let shared = null;
async function imapClient() {
  if (shared?.usable) return shared;
  if (shared) { try { await shared.logout(); } catch { /* already gone */ } }
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: config.gmailUser, pass: config.gmailAppPassword }, logger: false });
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
 * Runs fn(client) with All Mail open read-only. Callers queue on ImapFlow's mailbox lock, so two readers never
 * interleave on the one connection. Any error drops the connection, and the next caller reconnects.
 */
export async function withAllMail(fn) {
  const client = await imapClient();
  try {
    const lock = await client.getMailboxLock(await allMailPath(client), { readOnly: true });
    try { return await fn(client); } finally { lock.release(); }
  } catch (error) {
    if (shared === client) shared = null;
    throw error;
  }
}

/** Gmail's search syntax for "after this local time", a day early because after: is by day on some servers. */
export const gmailAfter = (localTime) => `after:${Math.floor(Date.parse(localTime.replace(' ', 'T')) / 1000) - 86_400}`;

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
  const { content } = await client.download(msg.uid, part, { uid: true });
  const chunks = [];
  for await (const c of content) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}
