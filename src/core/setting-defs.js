// Every setting you can change in the dashboard: its default, what counts as a valid value, and the .env name it had
// before settings moved out of .env. Saved values live in the database (state table, "setting.<name>").
// It imports nothing that reads .env, so first-run setup can use it before Runner's config and database load.
import { PRONOUNS, RUNNERS } from './runner-art.js';

export const STATE_PREFIX = 'setting.';

const text = (max, { required = '' } = {}) => (raw) => {
  const v = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (required && !v) throw new Error(required);
  if (v.length > max) throw new Error(`Keep it under ${max} characters.`);
  return v;
};
const lines = (max) => (raw) => {
  const v = String(raw ?? '').replace(/\r/g, '').split('\n').map((l) => l.trim()).join('\n').trim();
  if (v.length > max) throw new Error(`Keep it under ${max} characters.`);
  return v;
};
const whole = (min, max) => (raw) => {
  const s = String(raw ?? '').trim(), v = Number(s);
  if (!s || !Number.isInteger(v) || v < min || v > max) throw new Error(`Enter a whole number from ${min} to ${max}.`);
  return v;
};
const yesNo = (raw) => (typeof raw === 'boolean' ? raw : !/^(0|off|false|no)$/i.test(String(raw).trim()));
const oneOf = (choices) => (raw) => {
  const v = String(raw ?? '');
  if (!Object.hasOwn(choices, v)) throw new Error('Choose one from the menu.');
  return v;
};
const email = (raw) => {
  const v = String(raw ?? '').trim();
  if (v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw new Error('That doesn’t look like an email address.');
  return v;
};

export const SETTINGS = {
  // You: what signs every email
  senderName:             { env: 'SENDER_NAME', fallback: '', parse: text(100, { required: 'Enter your name.' }) },
  senderPhone:            { env: 'SENDER_PHONE', fallback: '', parse: text(40) },
  senderEmail:            { env: 'SENDER_EMAIL', fallback: '', parse: email },   // empty = the address you send from
  senderYears:            { env: 'SENDER_YEARS', fallback: '10+', parse: text(10, { required: 'Enter your years of experience, like 10+.' }) },
  senderSignature:        { env: 'SENDER_SIGNATURE', fallback: '', parse: lines(300) },

  // Your runner: only the logo, never in an email
  pronouns:               { env: 'SENDER_PRONOUNS', fallback: '', parse: oneOf(PRONOUNS) },
  runner:                 { env: 'RUNNER_LOGO', fallback: 'auto', parse: oneOf(RUNNERS) },

  // Resumes and matching
  resumesDir:             { env: 'RESUMES_DIR', fallback: '', parse: text(1000, { required: 'Enter the folder your resumes are in.' }) },
  minMatchScore:          { env: 'MIN_MATCH_SCORE', fallback: 40, parse: whole(0, 100) },

  // Limits
  dailySendCap:           { env: 'DAILY_SEND_CAP', fallback: 200, parse: whole(0, 2000) },
  maxPerRecipientPerDay:  { env: 'MAX_PER_RECIPIENT_PER_DAY', fallback: 1, parse: whole(1, 50) },
  maxPerRecipientPerWeek: { env: 'MAX_PER_RECIPIENT_PER_WEEK', fallback: 7, parse: whole(1, 100) },
  duplicateWindowDays:    { env: 'DUPLICATE_WINDOW_DAYS', fallback: 2, parse: whole(0, 365) },

  // Where postings come from
  listingWindowHours:     { env: 'MAX_LISTING_AGE_HOURS', fallback: 48, parse: whole(1, 720) },
  diceWatch:              { env: 'DICE_WATCH', fallback: true, parse: yesNo },
  submissionsAi:          { env: 'SUBMISSIONS_AI', fallback: true, parse: yesNo },   // only matters with ANTHROPIC_API_KEY

  // Mail servers: chosen on the setup page
  mailProvider:           { env: 'MAIL_PROVIDER', fallback: 'gmail', parse: text(20) },
  smtpHost:               { env: 'SMTP_HOST', fallback: '', parse: text(200) },
  smtpPort:               { env: 'SMTP_PORT', fallback: '', parse: text(5) },
  smtpSecure:             { env: 'SMTP_SECURE', fallback: '', parse: text(5) },
  imapHost:               { env: 'IMAP_HOST', fallback: '', parse: text(200) },
  imapPort:               { env: 'IMAP_PORT', fallback: '', parse: text(5) },
};

/** The checked value for a setting. Throws with a message for the person when it isn't valid. */
export function parseSetting(key, raw) {
  if (!Object.hasOwn(SETTINGS, key)) throw new Error('Unknown setting');
  return SETTINGS[key].parse(raw);
}

// The old env.example's sample values: never someone's real settings.
const SAMPLES = new Set(['Your Name', 'C:\\Resumes']);

/** The settings found under their old .env names: { key: value }. Empty, sample and invalid values are left out. */
export function settingsFromEnv(env) {
  const out = {};
  for (const [key, def] of Object.entries(SETTINGS)) {
    const raw = env[def.env];
    if (raw === undefined || raw === '' || SAMPLES.has(raw)) continue;
    try { out[key] = def.parse(raw); } catch { /* not usable: the default stands */ }
  }
  return out;
}

/** The settings saved in the database's state rows ([{ key, value }]). */
export function settingsFromState(rows) {
  const out = {};
  for (const { key, value } of rows) {
    const name = key.slice(STATE_PREFIX.length);
    if (!key.startsWith(STATE_PREFIX) || !Object.hasOwn(SETTINGS, name)) continue;
    try { out[name] = JSON.parse(value); } catch { /* unreadable: the default stands */ }
  }
  return out;
}
