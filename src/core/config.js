// Loads .env (if present, with Node's built-in loader) and exposes typed settings.
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mailServers } from '../mail/providers.js';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const envPath = join(ROOT, '.env');
if (existsSync(envPath)) process.loadEnvFile(envPath);

const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));

export const config = {
  // Your mailbox. MAIL_USER / MAIL_APP_PASSWORD (any provider); GMAIL_USER / GMAIL_APP_PASSWORD still work.
  gmailUser:        process.env.MAIL_USER || process.env.GMAIL_USER || '',
  gmailAppPassword: (process.env.MAIL_APP_PASSWORD || process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, ''),
  mail:             mailServers(process.env),   // { id, name, smtp: {host, port, secure}, imap: {host, port} }
  // send: emails go out. drafts: they're saved to your mailbox's Drafts for you to send yourself. The switch in
  // Settings overrides this once used.
  senderName:       process.env.SENDER_NAME ?? '',
  senderSignature:  process.env.SENDER_SIGNATURE ?? '',
  senderPhone:      process.env.SENDER_PHONE ?? '',
  senderEmail:      process.env.SENDER_EMAIL || process.env.MAIL_USER || process.env.GMAIL_USER || '',
  deliveryMode:     /^drafts?$/i.test(process.env.DELIVERY_MODE ?? '') ? 'drafts' : 'send',
  senderYears:      process.env.SENDER_YEARS ?? '10+',
  // CC'd on every recruiter email (comma-separated). Not on "Test email to me".
  ccEmails:         (process.env.CC_EMAILS ?? '').split(',').map(s => s.trim()).filter(Boolean),

  resumesDir: process.env.RESUMES_DIR ?? join(ROOT, 'resumes'),   // every .docx directly in it is one resume

  pollSeconds:     Math.max(60, num(process.env.POLL_SECONDS, 60)),
  // Hard ceiling on how many listing pages one check will walk back after a gap (e.g. the Mac was asleep).
  // The normal case stops itself well before this (see fetchNewListings); this just bounds the worst case.
  // Matches the documented/shipped default in env.example — previously drifted (code said 25, example said 3).
  maxCatchupPages: num(process.env.MAX_CATCHUP_PAGES, 3),
  // Dice: read today's Third Party AI/ML searches every DICE_POLL_MINUTES (logged out). DICE_WATCH=0 turns it off.
  diceWatch:       bool(process.env.DICE_WATCH, true),
  dicePollMinutes: Math.max(10, num(process.env.DICE_POLL_MINUTES, 20)),
  // nvoids stamps posting times in India time (IST, UTC+5:30) with no zone in the string.
  nvoidsUtcOffsetMinutes: num(process.env.NVOIDS_UTC_OFFSET_MINUTES, 330),

  // Matching gates
  minMatchScore: num(process.env.MIN_MATCH_SCORE, 40),   // best resume below this → no draft (logged as low_match)
  minAiJdTerms:  Math.max(1, num(process.env.MIN_AI_JD_TERMS, 4)),   // distinct AI/ML technologies a generic title's JD needs
  aiJdOnly:      bool(process.env.AI_JD_ONLY, false),   // let a generic title ("Senior Engineer") in on MIN_AI_JD_TERMS JD terms; off = AI must be in the title
  minJdSkills:   num(process.env.MIN_JD_SKILLS, 4),      // fewer known skills in the JD → draft marked "thin"

  // Sending: queue + pacing
  dryRun:                 bool(process.env.DRY_RUN, false),
  // Daily cap ramps up: DAILY_SEND_CAP on DAILY_CAP_RAMP_START, then +DAILY_CAP_RAMP_STEP every
  // DAILY_CAP_RAMP_EVERY_DAYS days, never above DAILY_CAP_MAX. Set the step to 0 for a fixed cap.
  dailySendCap:           num(process.env.DAILY_SEND_CAP, 200),
  dailyCapRampStart:      process.env.DAILY_CAP_RAMP_START ?? '',
  dailyCapRampStep:       num(process.env.DAILY_CAP_RAMP_STEP, 0),
  dailyCapRampEveryDays:  Math.max(1, num(process.env.DAILY_CAP_RAMP_EVERY_DAYS, 2)),
  dailyCapMax:            num(process.env.DAILY_CAP_MAX, 200),
  paceMinSeconds:         num(process.env.PACE_MIN_SECONDS, 60),
  paceMaxSeconds:         num(process.env.PACE_MAX_SECONDS, 120),
  priorityWindowMinutes:  num(process.env.PRIORITY_WINDOW_MINUTES, 10),
  freshBufferMin:         num(process.env.FRESH_BUFFER_MIN, 20),
  freshBufferMax:         num(process.env.FRESH_BUFFER_MAX, 30),
  // Matches the documented/shipped default in env.example — previously drifted (code said 10-20s, example said 50-70s).
  priorityPaceMinSeconds: num(process.env.PRIORITY_PACE_MIN_SECONDS, 50),
  priorityPaceMaxSeconds: num(process.env.PRIORITY_PACE_MAX_SECONDS, 70),

  // Vendor rules
  maxPerRecipientPerDay: num(process.env.MAX_PER_RECIPIENT_PER_DAY, 1),
  maxPerRecipientPerWeek: num(process.env.MAX_PER_RECIPIENT_PER_WEEK, 7),
  duplicateWindowDays:    num(process.env.DUPLICATE_WINDOW_DAYS, 30),
  repostCooldownHours:    num(process.env.REPOST_COOLDOWN_HOURS, 3),
  repostSimilarity:       num(process.env.REPOST_SIMILARITY, 0.70),
  // Same title is only the same job when this much of the shorter JD is also in the other one. On your sends, same-title
  // pairs that were really one job scored 0.85–1.00; different jobs under one title scored 0.41 or less.
  sameJobContainment:     num(process.env.SAME_JOB_CONTAINMENT, 0.60),
  companyConflictDays:    num(process.env.COMPANY_CONFLICT_DAYS, 30),
  // RECRUITER_COOLDOWN_DAYS was removed here — it was loaded but never read anywhere (the actual per-recruiter
  // rate limiting is maxPerRecipientPerDay/Week and repostCooldownHours, above). If you want a blanket
  // "don't email this recruiter again about anything for N days" rule, it still needs to be built — this
  // config key alone never did that.

  port: num(process.env.PORT, 7892),

  dataDir: process.env.DATA_DIR || join(ROOT, 'data'),
  baseUrl: 'https://nvoids.com',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Runner/0.2 (single user, 1 req/min)',
};

mkdirSync(config.dataDir, { recursive: true });

// Sanity checks against values that are set but internally inconsistent -- e.g. a .env that sets a
// "priority" pace slower than the normal pace defeats the point of the priority lane. These warn at
// startup rather than failing silently; they never change behavior.
export function validateConfig() {
  const warn = (msg) => console.warn(`[config] ${msg}`);
  if (config.priorityPaceMinSeconds > config.paceMinSeconds || config.priorityPaceMaxSeconds > config.paceMaxSeconds) {
    warn(`PRIORITY_PACE_*_SECONDS (${config.priorityPaceMinSeconds}-${config.priorityPaceMaxSeconds}s) is slower than ` +
         `PACE_*_SECONDS (${config.paceMinSeconds}-${config.paceMaxSeconds}s) -- priority postings will send no faster ` +
         `than normal ones. Check these were set deliberately.`);
  }
  if (config.priorityPaceMinSeconds > config.priorityPaceMaxSeconds) {
    warn(`PRIORITY_PACE_MIN_SECONDS (${config.priorityPaceMinSeconds}) is greater than PRIORITY_PACE_MAX_SECONDS ` +
         `(${config.priorityPaceMaxSeconds}).`);
  }
  if (config.paceMinSeconds > config.paceMaxSeconds) {
    warn(`PACE_MIN_SECONDS (${config.paceMinSeconds}) is greater than PACE_MAX_SECONDS (${config.paceMaxSeconds}).`);
  }
  if (config.dailyCapRampStep && config.dailySendCap > config.dailyCapMax) {
    warn(`DAILY_SEND_CAP (${config.dailySendCap}) is already above DAILY_CAP_MAX (${config.dailyCapMax}); the ramp will never apply.`);
  }
}

// Today's send cap, following the ramp (local calendar days since the ramp start).
export function dailyCap(onDate = new Date()) {
  const base = config.dailySendCap;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(config.dailyCapRampStart);
  if (!config.dailyCapRampStep || !m) return base;
  const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const day = new Date(onDate.getFullYear(), onDate.getMonth(), onDate.getDate());
  const days = Math.max(0, Math.round((day - start) / 86_400_000));
  return Math.min(config.dailyCapMax, base + config.dailyCapRampStep * Math.floor(days / config.dailyCapRampEveryDays));
}

export const emailConfigured = () => Boolean(config.gmailUser && config.gmailAppPassword);
