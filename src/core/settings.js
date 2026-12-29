// Settings saved in the database: loading them at startup (moving an older .env's over) and saving a change from the
// dashboard. .env used to hold about forty values; now it holds the email login (env-tidy.js takes the rest out).
import { applySettings, config } from './config.js';
import { db, getState, logEvent, setState, transaction } from './db.js';
import { resumeFolder } from './paths.js';
import { parseSetting, SETTINGS, settingsFromEnv, settingsFromState, STATE_PREFIX } from './setting-defs.js';

const stateKey = (key) => STATE_PREFIX + key;
const save = (key, value) => setState(stateKey(key), JSON.stringify(value));

/** Startup: save any setting that is still only in an older .env, then apply everything saved. */
export function loadSettings(env = process.env) {
  const found = settingsFromEnv(env);
  transaction(() => {
    for (const [key, value] of Object.entries(found)) if (getState(stateKey(key)) === null) save(key, value);
    // These four had a switch or a list in Settings already, with .env as the starting value. Its saved value wins.
    const start = (key, name, value) => { if (env[name] && getState(key) === null) setState(key, value(env[name])); };
    start('dry_run', 'DRY_RUN', (v) => (/^(1|true|yes|on)$/i.test(v) ? '1' : '0'));
    start('delivery_mode', 'DELIVERY_MODE', (v) => (/^drafts?$/i.test(v) ? 'drafts' : 'send'));
    start('cc_emails', 'CC_EMAILS', (v) => v.split(',').map((s) => s.trim()).filter(Boolean).join(','));
    if (env.MAX_LISTING_AGE_HOURS && Number(env.MAX_LISTING_AGE_HOURS) === 0) start('listing_window', 'MAX_LISTING_AGE_HOURS', () => '0');
  });
  applySettings(settingsFromState(db.prepare(`SELECT key, value FROM state WHERE key LIKE 'setting.%'`).all()));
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
