// Runner's configuration, from three places:
//   .env            your email login, and nothing else you need to set (loaded here with Node's built-in loader)
//   Settings page   everything a person would change (setting-defs.js); saved in the database, applied by settings.js
//   this file       fixed values, chosen once: pacing, repost checks, how often to look for postings
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mailServers } from './mail-providers.js';
import { SETTINGS, settingsFromEnv } from './setting-defs.js';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ENV_PATH = join(ROOT, '.env');
if (existsSync(ENV_PATH)) process.loadEnvFile(ENV_PATH);

export const config = {
  // .env. GMAIL_USER / GMAIL_APP_PASSWORD are the names older installs used.
  mailUser:     process.env.MAIL_USER || process.env.GMAIL_USER || '',
  mailPassword: (process.env.MAIL_APP_PASSWORD || process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, ''),
  // Needed before the database opens, so these can't be in Settings. Set them only to run a second copy of Runner.
  port:         Number(process.env.PORT) || 7892,
  dataDir:      process.env.DATA_DIR || join(ROOT, 'data'),

  // Reading nvoids. The page ceiling bounds one check after a gap (the Mac was asleep) while Recent listings only is
  // off; while it's on, fetching walks back as far as the window instead.
  pollSeconds: 60,
  maxCatchupPages: 3,
  nvoidsUtcOffsetMinutes: 330,   // nvoids stamps posting times in India time (UTC+5:30) with no zone in the string
  dicePollMinutes: 20,

  // Matching
  minJdSkills: 4,                // fewer known skills in the JD → draft marked "thin"

  // Pacing: a random wait in this range after each send; the shorter one for postings younger than the priority window.
  paceMinSeconds: 60,
  paceMaxSeconds: 120,
  priorityWindowMinutes: 10,
  priorityPaceMinSeconds: 50,
  priorityPaceMaxSeconds: 70,
  // Past the daily cap, this many more sends (one number per day) for priority postings only.
  freshBufferMin: 20,
  freshBufferMax: 30,

  // Repost checks
  repostCooldownHours: 3,
  repostSimilarity: 0.70,
  // Same title is only the same job when this much of the shorter JD is also in the other one. On real sends, same-title
  // pairs that were really one job scored 0.85–1.00; different jobs under one title scored 0.41 or less.
  sameJobContainment: 0.60,
  companyConflictDays: 30,
  sameJobDays: 30,               // how far back "you already sent or applied to this job" looks across vendors, and how long a
                                 // Dice job you applied to or skipped stays out of Apply on Dice when it's reposted

  baseUrl: 'https://nvoids.com',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Runner/0.2 (single user, 1 req/min)',
};

mkdirSync(config.dataDir, { recursive: true });

// The settings as chosen, before anything is filled in for an empty one.
const chosen = Object.fromEntries(Object.entries(SETTINGS).map(([key, def]) => [key, def.fallback]));
export const settingValue = (key) => chosen[key];

/** Put these settings into effect now, for everything that reads config. */
export function applySettings(values) {
  Object.assign(chosen, values);
  Object.assign(config, chosen, {
    senderEmail: chosen.senderEmail || config.mailUser,
    resumesDir: chosen.resumesDir || join(ROOT, 'resumes'),   // every .docx or .pdf directly in it is one resume
    // { id, name, smtp: {host, port, secure}, imap: {host, port} }
    mail: mailServers(Object.fromEntries(['mailProvider', 'smtpHost', 'smtpPort', 'smtpSecure', 'imapHost', 'imapPort'].map((key) => [SETTINGS[key].env, chosen[key]]))),
  });
}
// Until settings.js applies what's saved in the database, an older .env's values stand.
applySettings(settingsFromEnv(process.env));

export const emailConfigured = () => Boolean(config.mailUser && config.mailPassword);
