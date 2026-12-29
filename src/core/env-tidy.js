// Tidying an older .env: it used to hold about forty settings, now only the email login. settings.js has saved them in
// the database by the time this takes them out of the file.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { config } from './config.js';
import { logEvent } from './db.js';
import { envValue, LOGIN_NAMES, loginFrom, readEnv } from './env-file.js';
import { ENV_PATH } from './paths.js';
import { SETTINGS } from './setting-defs.js';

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
const same = (a, b) => String(a) === String(b) || (a !== '' && b !== '' && Number(a) === Number(b));

/** What an .env should hold now: { text, removed, changed } (changed: retired settings that had a value of their own). */
export function tidyEnv(env) {
  const removed = Object.keys(env).filter((k) => MOVED.has(k) || k in RETIRED);
  const changed = removed.filter((k) => k in RETIRED && RETIRED[k] !== null && env[k] !== '' && !same(env[k], RETIRED[k]));
  const keep = Object.entries(env).filter(([k]) => !removed.includes(k) && !LOGIN_NAMES.includes(k) && !(k === 'PORT' && env[k] === '7892'));
  const login = loginFrom(env);
  const lines = [
    '# Your email login. Never share or commit this file. Everything else is on the Settings page.',
    `MAIL_USER=${envValue(login.user)}`,
    `MAIL_APP_PASSWORD=${envValue(login.password)}`,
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
  const login = loginFrom(env), written = parseEnv(text);
  if (written.MAIL_USER !== login.user || written.MAIL_APP_PASSWORD !== login.password) {
    logEvent('warn', 'env_tidy', null, 'Your settings moved to the Settings page, but .env could not be tidied; it was left as it is.');
    return;
  }
  writeFileSync(backup, readFileSync(path, 'utf8').replace(/^(\s*(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|KEY|TOKEN|SECRET)[A-Z0-9_]*\s*=).*$/gm, '$1(removed: see .env)'), { mode: 0o600 });
  writeFileSync(`${path}.tmp`, text, { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
  logEvent('info', 'env_tidy', null, `Settings now live on the Settings page. Took ${removed.length} old line(s) out of .env; the old file, without your password, is ${backup}`);
  if (changed.length) logEvent('warn', 'env_retired', null, `No longer settings, so your values stopped applying: ${changed.map((k) => `${k} (was ${env[k]}, now ${RETIRED[k] === '' ? 'off' : RETIRED[k]})`).join(', ')}`);
}
