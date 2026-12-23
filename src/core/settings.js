// Settings saved in the database: loading them at startup, saving a change from the dashboard, and moving an older
// .env's settings over. .env used to hold about forty values; now it holds the email login.
import { existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { envValue, readEnv } from '../setup/env-file.js';
import { ENV_PATH, applySettings, config } from './config.js';
import { db, getState, logEvent, setState } from './db.js';
import { SETTINGS, STATE_PREFIX, parseSetting, settingsFromEnv, settingsFromState } from './setting-defs.js';

const stateKey = (key) => STATE_PREFIX + key;
const save = (key, value) => setState(stateKey(key), JSON.stringify(value));

/** Startup: save any setting that is still only in an older .env, then apply everything saved. */
export function loadSettings(env = process.env) {
  const found = settingsFromEnv(env);
  db.exec('BEGIN');
  try {
    for (const [key, value] of Object.entries(found)) if (getState(stateKey(key)) === null) save(key, value);
    // These four had a switch or a list in Settings already, with .env as the starting value. Its saved value wins.
    const start = (key, name, value) => { if (env[name] && getState(key) === null) setState(key, value(env[name])); };
    start('dry_run', 'DRY_RUN', (v) => (/^(1|true|yes|on)$/i.test(v) ? '1' : '0'));
    start('delivery_mode', 'DELIVERY_MODE', (v) => (/^drafts?$/i.test(v) ? 'drafts' : 'send'));
    start('cc_emails', 'CC_EMAILS', (v) => v.split(',').map((s) => s.trim()).filter(Boolean).join(','));
    if (env.MAX_LISTING_AGE_HOURS && Number(env.MAX_LISTING_AGE_HOURS) === 0) start('listing_window', 'MAX_LISTING_AGE_HOURS', () => '0');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  applySettings(settingsFromState(db.prepare(`SELECT key, value FROM state WHERE key LIKE 'setting.%'`).all()));
}

/** The .docx and .pdf files in a folder (~ allowed). Throws when the folder doesn't exist. */
export function resumeFolder(raw) {
  const dir = String(raw ?? '').trim().replace(/^~(?=$|\/)/, homedir());
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`No folder at ${dir}`);
  const files = readdirSync(dir).filter((f) => /\.(docx|pdf)$/i.test(f) && !f.startsWith('~$'));
  return { dir, files };
}

/** A setting's value as it will be saved; throws with what to fix. */
export function checkSetting(key, raw) {
  const value = parseSetting(key, raw);
  if (key !== 'resumesDir') return value;
  const { dir, files } = resumeFolder(value);
  if (!files.length) throw new Error('No .docx or .pdf resumes in that folder.');
  return dir;
}

/** Save checked settings ({ key: value }) and put them into effect. */
export function storeSettings(values) {
  for (const [key, value] of Object.entries(values)) save(key, value);
  applySettings(values);
  if (Object.keys(values).length) logEvent('info', 'setting_saved', null, `Settings changed: ${Object.keys(values).join(', ')}`);
}

/** First-run setup: everything the form asked for, under the .env names the form uses. */
export function saveSetup(values, { user, password }) {
  Object.assign(config, { mailUser: user, mailPassword: password });
  loadSettings();
  const chosen = Object.fromEntries(Object.entries(SETTINGS).filter(([, def]) => def.env in values).map(([key, def]) => [key, def.parse(values[def.env])]));
  for (const [key, value] of Object.entries(chosen)) save(key, value);
  applySettings(chosen);
  setState('delivery_mode', values.DELIVERY_MODE === 'drafts' ? 'drafts' : 'send');
  if (getState('dry_run') === null) setState('dry_run', '1');
}

// ── Tidying an older .env ───────────────────────────────────────────────────

// Settings Runner no longer has, with the fixed value it now uses. null: it did nothing any more.
const RETIRED = {
  POLL_SECONDS: 60, MAX_CATCHUP_PAGES: 3, DICE_POLL_MINUTES: 20, NVOIDS_UTC_OFFSET_MINUTES: 330,
  MIN_JD_SKILLS: 4, MIN_AI_JD_TERMS: 4, AI_JD_ONLY: 'false',
  PACE_MIN_SECONDS: 60, PACE_MAX_SECONDS: 120, PRIORITY_WINDOW_MINUTES: 10, PRIORITY_PACE_MIN_SECONDS: 50,
  PRIORITY_PACE_MAX_SECONDS: 70, FRESH_BUFFER_MIN: 20, FRESH_BUFFER_MAX: 30,
  DAILY_CAP_RAMP_START: '', DAILY_CAP_RAMP_STEP: 0, DAILY_CAP_RAMP_EVERY_DAYS: 2, DAILY_CAP_MAX: 200,
  REPOST_SIMILARITY: 0.7, REPOST_COOLDOWN_HOURS: 3, SAME_JOB_CONTAINMENT: 0.6, COMPANY_CONFLICT_DAYS: 30,
  TOLD_SWEEP_HOURS: '8,19', SUBMISSIONS_AI_MODEL: 'claude-haiku-5-5',
  RECRUITER_COOLDOWN_DAYS: null, RESUME_FILE_NAME: null,
  PUBLIC_HOST: null, CF_ACCESS_TEAM: null, CF_ACCESS_AUD: null, ALLOWED_EMAILS: null,
};
const MOVED = new Set([...Object.values(SETTINGS).map((def) => def.env), 'DRY_RUN', 'DELIVERY_MODE', 'CC_EMAILS']);
const LOGIN = ['MAIL_USER', 'MAIL_APP_PASSWORD', 'GMAIL_USER', 'GMAIL_APP_PASSWORD'];
const same = (a, b) => String(a) === String(b) || (a !== '' && b !== '' && Number(a) === Number(b));

/** What an .env should hold now: { text, removed, changed } (changed: retired settings that had a value of their own). */
export function tidyEnv(env) {
  const removed = Object.keys(env).filter((k) => MOVED.has(k) || k in RETIRED);
  const changed = removed.filter((k) => k in RETIRED && RETIRED[k] !== null && env[k] !== '' && !same(env[k], RETIRED[k]));
  const keep = Object.entries(env).filter(([k]) => !removed.includes(k) && !LOGIN.includes(k) && !(k === 'PORT' && env[k] === '7892'));
  const lines = [
    '# Your email login. Never share or commit this file. Everything else is on the Settings page.',
    `MAIL_USER=${envValue(env.MAIL_USER || env.GMAIL_USER || '')}`,
    `MAIL_APP_PASSWORD=${envValue(env.MAIL_APP_PASSWORD || env.GMAIL_APP_PASSWORD || '')}`,
    ...keep.map(([k, v]) => `${k}=${envValue(v)}`),
  ];
  return { text: `${lines.join('\n')}\n`, removed, changed };
}

/**
 * Once loadSettings() has saved them, take the old settings out of .env. The old file is kept in data/, without the app
 * password. Does nothing for a second copy of Runner (DATA_DIR given on the command line): its database isn't the one
 * this .env's settings belong in.
 */
export function tidyEnvFile(path = ENV_PATH) {
  if (!existsSync(path)) return;
  const env = readEnv(path);
  if ((env.DATA_DIR ?? '') !== (process.env.DATA_DIR ?? '')) return;
  const { text, removed, changed } = tidyEnv(env);
  if (!removed.length) return;
  const backup = join(config.dataDir, `env-old-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`);
  const check = parseEnv(text);
  if (check.MAIL_USER !== (env.MAIL_USER || env.GMAIL_USER || '') || check.MAIL_APP_PASSWORD !== (env.MAIL_APP_PASSWORD || env.GMAIL_APP_PASSWORD || '')) {
    logEvent('warn', 'env_tidy', null, 'Your settings moved to the Settings page, but .env could not be tidied; it was left as it is.');
    return;
  }
  writeFileSync(backup, readFileSync(path, 'utf8').replace(/^(\s*(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|KEY|TOKEN|SECRET)[A-Z0-9_]*\s*=).*$/gm, '$1(removed: see .env)'), { mode: 0o600 });
  writeFileSync(`${path}.tmp`, text, { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
  logEvent('info', 'env_tidy', null, `Settings now live on the Settings page. Took ${removed.length} old line(s) out of .env; the old file, without your password, is ${backup}`);
  if (changed.length) logEvent('warn', 'env_retired', null, `No longer settings, so your values stopped applying: ${changed.map((k) => `${k} (was ${env[k]}, now ${RETIRED[k] === '' ? 'off' : RETIRED[k]})`).join(', ')}`);
}
