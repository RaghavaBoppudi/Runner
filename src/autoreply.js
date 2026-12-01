// After-hours acknowledgement replies.
//
// On weekday evenings, from AUTOREPLY_START_HOUR (19:00) on this Mac's clock until the next AUTOREPLY_END_HOUR
// (9:00) in AUTOREPLY_END_TZ (New York, so EST or EDT as the date requires), each new email in Gmail's Primary inbox
// gets one short "got it, I'll reply by 9 AM ET" reply in the same thread (templates/autoreply.txt).
// The window follows this Mac's time zone for its start and New York for its end, wherever you travel.
//
// One reply per sender per evening. Never replied to: you, your CC list, the Blocked list, no-reply and system
// senders, mailing lists and bulk mail, calendar invites, other auto-replies (RFC 3834), and anyone you already
// wrote to yourself after their email arrived. Every reply is marked Auto-Submitted: auto-replied so other
// auto-responders don't answer it back. Mail is read with BODY.PEEK, so nothing is marked as read.
// Only runs while RuNvoids is running and the Mac is awake. Dry run (the dashboard switch) or AUTOREPLY_DRY_RUN=true logs what it would send.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ImapFlow } from 'imapflow';
import { config, emailConfigured, ROOT } from './config.js';
import { db, now, fmtLocal, getState, setState, logEvent, isDryRun } from './db.js';
import { getTransport, getCcEmails, firstName } from './email.js';
import { blockedAddress } from './filters.js';

// ── The window ───────────────────────────────────────────────────────────────

// Wall-clock parts of an instant in a time zone.
function partsIn(t, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return Object.fromEntries(f.formatToParts(new Date(t)).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
}

// The instant (epoch ms) when the clock in `tz` reads y-m-d h:00. Two passes settle a DST change between guess and answer.
function zonedTime(y, m, d, h, tz) {
  const want = Date.UTC(y, m - 1, d, h);
  let t = want;
  for (let i = 0; i < 2; i++) {
    const p = partsIn(t, tz);
    t += want - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  }
  return t;
}

// The first END_HOUR in END_TZ strictly after `start`.
export function afterHoursEnd(start) {
  const tz = config.autoreplyEndTz, p = partsIn(start, tz);
  let end = zonedTime(p.year, p.month, p.day, config.autoreplyEndHour, tz);
  if (end <= start) {
    const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
    end = zonedTime(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), config.autoreplyEndHour, tz);
  }
  return end;
}

// The window that contains `at`, or the last one before it. Windows are shorter than a day, so they never overlap.
// { start, end, active, next } — epoch ms; `next` is when the following window opens.
function afterHoursWindow(at = new Date()) {
  const t = at.getTime();
  let start = null;
  for (let back = 0; back <= 7 && start === null; back++) {
    const d = new Date(at.getFullYear(), at.getMonth(), at.getDate() - back, config.autoreplyStartHour);
    if (d.getTime() <= t && config.autoreplyDays.has(d.getDay())) start = d.getTime();
  }
  let next = null;
  for (let ahead = 0; ahead <= 7 && next === null; ahead++) {
    const d = new Date(at.getFullYear(), at.getMonth(), at.getDate() + ahead, config.autoreplyStartHour);
    if (d.getTime() > t && config.autoreplyDays.has(d.getDay())) next = d.getTime();
  }
  if (start === null) return { start: null, end: null, active: false, next };
  const end = afterHoursEnd(start);
  return { start, end, active: t < end, next };
}

// ── Switches and text ────────────────────────────────────────────────────────

const autoReplyOn = () => getState('autoreply_on', '1') === '1';
export function setAutoReply(on) {
  setState('autoreply_on', on ? '1' : '0');
  logEvent('info', on ? 'autoreply_on' : 'autoreply_off', null, on ? 'After-hours replies turned on' : 'After-hours replies turned off');
}

const TEMPLATE = join(ROOT, 'templates', 'autoreply.txt');
function replyText(name, email) {
  // A display name that is just the mailbox ("jdoe24" for jdoe24@…) is a handle, not a name.
  const handle = String(name ?? '').replace(/\s+/g, '').toLowerCase() === String(email ?? '').split('@')[0].toLowerCase();
  const first = firstName(handle ? '' : name, email);
  return readFileSync(TEMPLATE, 'utf8').replace(/\r/g, '')
    .replace(/\{greeting\}/g, first ? `Hi ${first},` : 'Hi,')
    .replace(/\{first_name\}/g, first)
    .trim() + '\n';
}

// ── Who never gets a reply ───────────────────────────────────────────────────

const SYSTEM_SENDER = /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer[-_.]?daemon|postmaster|bounces?|notifications?|notify|alerts?|newsletters?|digest|automated|auto[-_.]?confirm|calendar[-_.]?notification|drive[-_.]?shares[-_.]?noreply)(?:[-+_.][^@]*)?@/i;
const SYSTEM_SUBJECT = /^\s*(?:auto(?:matic)?[\s-]*(?:reply|response)|out of (?:the )?office|ooo\b|undeliverable|undelivered|delivery status|returned mail|mail delivery|(?:updated )?invitation:|accepted:|declined:|tentative(?:ly accepted)?:)/i;

// Raw header block → { name(lowercase): value }, with folded lines unfolded.
function parseHeaders(buf) {
  const out = {};
  for (const line of String(buf ?? '').replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

const hasCalendar = (node) => Boolean(node) && (/^text\/calendar$|^application\/ics$/i.test(node.type ?? '') || (node.childNodes ?? []).some(hasCalendar));
const addr = (a) => String(a?.address ?? '').trim().toLowerCase();

// Why this email gets no reply, or '' if it should get one. `m` = { from, replyTo, subject, headers, bodyStructure }.
function skipReason(m) {
  const from = addr(m.from);
  if (!from || !from.includes('@')) return 'no sender address';
  const mine = new Set([config.gmailUser, config.senderEmail, ...getCcEmails()].map(s => String(s ?? '').trim().toLowerCase()).filter(Boolean));
  if (mine.has(from)) return 'from you or your CC list';
  const h = m.headers ?? {};
  if (h['auto-submitted'] && !/^no\b/i.test(h['auto-submitted'])) return 'automated email (Auto-Submitted)';
  if (/^(?:bulk|junk|list|auto_reply)$/i.test(h.precedence ?? '')) return `bulk mail (Precedence: ${h.precedence})`;
  if (h['list-id'] || h['list-unsubscribe']) return 'mailing list or mass mail (unsubscribe header)';
  if (h['x-autoreply'] || h['x-autorespond'] || h['x-autogenerated']) return 'automated email (auto-reply header)';
  if (/\b(?:all|oof|autoreply)\b/i.test(h['x-auto-response-suppress'] ?? '')) return 'sender asked for no auto-replies';
  if (/^<\s*>$/.test(h['return-path'] ?? '')) return 'bounce or system message';
  if (SYSTEM_SENDER.test(from)) return 'no-reply or system sender';
  if (SYSTEM_SUBJECT.test(m.subject ?? '')) return 'auto-reply, bounce or calendar response';
  if (hasCalendar(m.bodyStructure)) return 'calendar invite';
  const to = addr(m.replyTo) || from;
  if (mine.has(to)) return 'reply address is yours';
  const blocked = blockedAddress(from) || blockedAddress(to);
  if (blocked) return `on your Blocked list (“${blocked}”)`;
  return '';
}

// ── One pass over the inbox ──────────────────────────────────────────────────

const unix = (ms) => Math.floor(ms / 1000);
const record = db.prepare(`INSERT OR IGNORE INTO autoreplies (msg_key, sender, sender_name, subject, received_at, window_start, status, reason, replied_at, reply_message_id)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const seen = db.prepare(`SELECT 1 FROM autoreplies WHERE msg_key = ?`);
const repliedThisWindow = db.prepare(`SELECT 1 FROM autoreplies WHERE sender = ? AND window_start = ? AND status IN ('sent','dry_run') LIMIT 1`);
const countThisWindow = db.prepare(`SELECT COUNT(*) n FROM autoreplies WHERE window_start = ? AND status IN ('sent','dry_run')`);

async function allMailPath(client) {
  const boxes = await client.list();
  return boxes.find(b => b.specialUse === '\\All')?.path ?? '[Gmail]/All Mail';
}

async function checkInbox(at = new Date()) {
  const w = afterHoursWindow(at);
  if (!w.active || !autoReplyOn() || !emailConfigured()) return { skipped: true };
  const windowStart = fmtLocal(new Date(w.start));
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: config.gmailUser, pass: config.gmailAppPassword }, logger: false });
  client.on('error', () => { /* a dropped socket surfaces as a rejected command below */ });
  let sent = 0, skipped = 0;
  await client.connect();
  try {
    // 1. New mail since the window opened. Gmail's `after:` takes epoch seconds.
    const candidates = [];
    let lock = await client.getMailboxLock('INBOX', { readOnly: true });
    try {
      const query = `in:inbox after:${unix(w.start)}${config.autoreplyPrimaryOnly ? ' category:primary' : ''}`;
      const uids = await client.search({ gmraw: query }, { uid: true });
      if (uids && uids.length) {
        const msgs = await client.fetchAll(uids, {
          uid: true, envelope: true, internalDate: true, bodyStructure: true,
          headers: ['message-id', 'references', 'reply-to', 'auto-submitted', 'precedence', 'list-id', 'list-unsubscribe', 'x-autoreply', 'x-autorespond', 'x-autogenerated', 'x-auto-response-suppress', 'return-path'],
        }, { uid: true });
        for (const msg of msgs) {
          const key = msg.emailId ?? msg.envelope?.messageId ?? `uid:${msg.uid}`;
          if (seen.get(key)) continue;
          const received = new Date(msg.internalDate ?? 0).getTime();
          if (!(received >= w.start)) continue;       // Gmail's after: is by day on some servers; the window is to the second
          candidates.push({ key, received, envelope: msg.envelope ?? {}, headers: parseHeaders(msg.headers), bodyStructure: msg.bodyStructure });
        }
      }
    } finally { lock.release(); }
    if (!candidates.length) return { sent, skipped };

    // 2. Decide, then send. "Already replied yourself" is a search in All Mail, so it covers Sent too.
    const allMail = await allMailPath(client);
    lock = await client.getMailboxLock(allMail, { readOnly: true });
    try {
      for (const c of candidates.sort((a, b) => a.received - b.received)) {
        const from = c.envelope.from?.[0] ?? {}, replyTo = c.envelope.replyTo?.[0];
        const to = addr(replyTo) && addr(replyTo) !== addr(from) ? addr(replyTo) : addr(from);
        const subject = c.envelope.subject ?? '';
        const base = [c.key, to || addr(from) || '(none)', from.name ?? '', subject, fmtLocal(new Date(c.received)), windowStart];
        const skip = (reason) => { record.run(...base, 'skipped', reason, null, null); skipped++; };

        let reason = skipReason({ from, replyTo, subject, headers: c.headers, bodyStructure: c.bodyStructure });
        if (!reason && repliedThisWindow.get(to, windowStart)) reason = 'already got an after-hours reply this evening';
        if (!reason && countThisWindow.get(windowStart).n >= config.autoreplyMaxPerWindow) reason = `evening limit of ${config.autoreplyMaxPerWindow} replies reached`;
        if (!reason) {
          const mineAfter = await client.search({ gmraw: `from:me to:${to} after:${unix(c.received)}` }, { uid: true });
          if (mineAfter && mineAfter.length) reason = 'you already wrote to them after this email';
        }
        if (reason) { skip(reason); continue; }

        const body = replyText(from.name, addr(from));
        if (isDryRun() || config.autoreplyDryRun) {
          record.run(...base, 'dry_run', 'DRY RUN: not sent', now(), null);
          logEvent('info', 'autoreply_dry_run', null, `DRY RUN: would send an after-hours reply to ${to} (“${subject}”)`);
          sent++;
          continue;
        }
        const msgId = c.headers['message-id'] || c.envelope.messageId;
        const refs = [...String(c.headers.references ?? '').split(/\s+/).filter(Boolean), msgId].filter(Boolean);
        try {
          const info = await getTransport().sendMail({
            from: config.senderName ? `"${config.senderName}" <${config.gmailUser}>` : config.gmailUser,
            to,
            subject: /^\s*re:/i.test(subject) ? subject : `Re: ${subject || 'your email'}`,
            text: body,
            ...(msgId ? { inReplyTo: msgId, references: refs.join(' ') } : {}),
            headers: { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All' },
          });
          record.run(...base, 'sent', null, now(), info.messageId ?? null);
          logEvent('info', 'autoreply_sent', null, `After-hours reply sent to ${to} (“${subject}”)`);
          sent++;
        } catch (e) {
          record.run(...base, 'failed', e.message, null, null);
          logEvent('error', 'autoreply_failed', null, `After-hours reply to ${to} failed: ${e.message}`);
        }
      }
    } finally { lock.release(); }
  } finally {
    await client.logout().catch(() => client.close());
  }
  return { sent, skipped };
}

// ── Loop ─────────────────────────────────────────────────────────────────────

export function autoReplyStatus() {
  const w = afterHoursWindow();
  const recent = db.prepare(`SELECT * FROM autoreplies ORDER BY id DESC LIMIT 15`).all();
  const tonight = w.start ? db.prepare(`SELECT status, COUNT(*) n FROM autoreplies WHERE window_start = ? GROUP BY status`).all(fmtLocal(new Date(w.start))) : [];
  return { on: autoReplyOn(), window: w, recent, tonight: Object.fromEntries(tonight.map(r => [r.status, r.n])),
    lastCheck: getState('autoreply_last_check', ''), lastError: getState('autoreply_last_error', '') };
}

export function startAutoReplier() {
  let timer, busy = false, stopped = false;
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const r = await checkInbox();
      if (!r.skipped) {
        setState('autoreply_last_check', now());
        if (getState('autoreply_last_error', '')) { setState('autoreply_last_error', ''); logEvent('info', 'autoreply_ok', null, 'After-hours replies: reading Gmail works again'); }
      }
    } catch (e) {
      const msg = /auth|credentials|login/i.test(e.message) || e.authenticationFailed
        ? `Gmail refused the IMAP login (${e.responseText || e.message}). Check that IMAP is on in Gmail settings and the app password is current.`
        : e.message;
      if (getState('autoreply_last_error', '') !== msg) logEvent('error', 'autoreply_error', null, `After-hours replies: ${msg}`);   // once per distinct error, not every poll
      setState('autoreply_last_error', msg);
    } finally {
      busy = false;
      if (!stopped) timer = setTimeout(tick, (afterHoursWindow().active ? config.autoreplyPollSeconds : 60) * 1000);
    }
  };
  tick();
  logEvent('info', 'autoreply', null, `After-hours replies ${autoReplyOn() ? 'on' : 'off'}: weekdays from ${config.autoreplyStartHour}:00 here until ${config.autoreplyEndHour}:00 ${config.autoreplyEndTz}${isDryRun() || config.autoreplyDryRun ? ' (DRY RUN)' : ''}`);
  return () => { stopped = true; clearTimeout(timer); };
}
