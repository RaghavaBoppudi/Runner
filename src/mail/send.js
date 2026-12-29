// The connection to your mailbox: sending (SMTP), saving to Drafts (IMAP), and the copy of each resume sent.
// Nothing here decides WHEN to send — that's the paced queue in mailer.js.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer';
import { config, emailConfigured } from '../core/config.js';
import { logEvent } from '../core/db.js';
import { blockedAddress } from '../recruiters/blocklist.js';
import { ccFor } from './cc.js';
import { buildDraft } from './compose.js';
import { assertNoJobDetails, assertNoSourceMention } from './email-checks.js';
import { plainText, toHtml } from './email-format.js';

let transporter = null;
function getTransport() {
  const { smtp } = config.mail;
  transporter ??= nodemailer.createTransport({ host: smtp.host, port: smtp.port, secure: smtp.secure, auth: { user: config.mailUser, pass: config.mailPassword } });
  return transporter;
}

export async function verifyEmail() {
  if (!emailConfigured()) return { ok: false, error: 'MAIL_USER / MAIL_APP_PASSWORD not set in .env' };
  try { await getTransport().verify(); return { ok: true }; }
  catch (e) { return { ok: false, error: e.message }; }
}

// Drafts mode: the same message, built exactly as it would be sent, saved to the mailbox's Drafts folder over IMAP
// for you to read and send yourself. Finds Drafts by its standard flag, so it works in any language and provider.
async function saveDraft(message) {
  const raw = await new MailComposer(message).compile().build();
  const client = new ImapFlow({ host: config.mail.imap.host, port: config.mail.imap.port, secure: true, auth: { user: config.mailUser, pass: config.mailPassword }, logger: false });
  await client.connect();
  try {
    const boxes = await client.list();
    const drafts = boxes.find(b => b.specialUse === '\\Drafts') ?? boxes.find(b => /^(\[gmail\]\/)?drafts$/i.test(b.path));
    if (!drafts) throw new Error('Could not find your Drafts folder');
    await client.append(drafts.path, raw, ['\\Draft', '\\Seen']);
    return message.messageId;
  } finally { await client.logout().catch(() => {}); }
}

// The single place an email leaves the machine (or, in Drafts mode, lands in your Drafts). Returns the message id.
// `cc` defaults to your Cc list; the test email passes [] so it only goes to you.
// `job` is required (not optional/defaulted) specifically so the no-job-ID/no-location-leak check below can't
// be skipped by a future call site that forgets to pass it — mailer.js and sendTestToSelf already check this
// earlier too, for a friendlier "held" message, but this is the backstop every send path must pass through.
export async function deliver({ to, subject, body, resumePath, job, cc = ccFor(to), asDraft = false }) {
  if (!emailConfigured()) throw new Error('Email is not set up: open /setup, or set MAIL_USER and MAIL_APP_PASSWORD in .env');
  if (!job) throw new Error('deliver() was called without a job — the job-ID/location leak check needs it. Pass { job } even for a synthetic/test posting.');
  // Last line of defence for the Blocked list (Recruiters): every email goes through here, so nothing — a held
  // email's Send Anyway, an edited To, a test, a path added later — can reach a blocked address.
  const blockedTo = blockedAddress(to);
  if (blockedTo) throw new Error(`Not sent: ${to} is on your Blocked list (“${blockedTo}”).`);
  const droppedCc = cc.filter(c => blockedAddress(c));
  if (droppedCc.length) { cc = cc.filter(c => !blockedAddress(c)); logEvent('warn', 'blocked_cc', null, `Left blocked address(es) out of CC: ${droppedCc.join(', ')}`); }
  if (!existsSync(resumePath)) throw new Error(`Resume file is missing: ${resumePath}`);
  assertNoSourceMention(subject, body);
  assertNoJobDetails(job, subject, body);
  const message = {
    from: config.senderName ? `"${config.senderName}" <${config.mailUser}>` : config.mailUser,
    to,
    ...(cc.length ? { cc } : {}),
    subject: plainText(subject),
    text: plainText(body),
    html: toHtml(body),
    attachments: [{ filename: basename(resumePath), path: resumePath }],
  };
  if (asDraft) {
    message.messageId = `<runner.${Date.now()}.${Math.random().toString(36).slice(2)}@${String(config.mailUser).split('@')[1] || 'localhost'}>`;
    return { messageId: await saveDraft(message), cc };
  }
  const info = await getTransport().sendMail(message);
  return { messageId: info.messageId ?? null, cc };
}

// Keep the exact resume that is about to be attached: data/sent-resumes/<first 16 of sha256>/<file name>.
// Content-addressed, so the same version is stored once however many times it is sent, and editing the
// original on the Desktop later never changes what an old email shows.
const SENT_RESUMES_DIR = join(config.dataDir, 'sent-resumes');
export function snapshotResume(resumePath) {
  const buf = readFileSync(resumePath);
  const dir = join(SENT_RESUMES_DIR, createHash('sha256').update(buf).digest('hex').slice(0, 16));
  const out = join(dir, basename(resumePath));
  if (!existsSync(out)) { mkdirSync(dir, { recursive: true }); writeFileSync(out, buf); }
  return out;
}

// A complete sample email with a real resume attached, sent only to your own Gmail address.
export async function sendTestToSelf(resumePath) {
  const job = { id: 0, title: 'Senior GenAI Engineer (sample)', location_jd: 'Remote', recruiter_name: config.senderName, company: '' };
  const d = buildDraft(job, { matched: ['Python', 'LLM', 'RAG', 'LangChain'] });
  return (await deliver({ to: config.mailUser, subject: `[TEST] ${d.subject}`, body: d.body, resumePath, job, cc: [] })).messageId;
}
