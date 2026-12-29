import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { load } from './helpers.js';

const { config } = await load('core/config.js');
const { SETTINGS } = await load('core/setting-defs.js');
const { db, getState } = await load('core/db.js');
const { deliveryChoice, deliveryMode, isDryRun } = await load('core/delivery.js');
const { loadSettings, checkSetting, saveSetup, storeSettings } = await load('core/settings.js');
const { tidyEnv, tidyEnvFile } = await load('core/env-tidy.js');
const { resumeFolder } = await load('core/paths.js');
const { saveSettingsForm } = await load('web/settings-form.js');
const { getCcEmails } = await load('mail/cc.js');
const { windowOn } = await load('core/listing-window.js');

for (const name of ['DRY_RUN', 'DELIVERY_MODE', 'CC_EMAILS']) delete process.env[name];   // from a real .env, if this copy has one
const forget = () => db.exec(`DELETE FROM state`);
const OLD = {
  GMAIL_USER: 'jane@example.com', GMAIL_APP_PASSWORD: 'abcd efgh ijkl mnop', SENDER_NAME: 'Jane Doe', SENDER_SIGNATURE: 'Line one\nLine two',
  DRY_RUN: 'true', DELIVERY_MODE: 'drafts', CC_EMAILS: 'a@example.com, b@example.com', MIN_MATCH_SCORE: '60', DAILY_SEND_CAP: '100',
  DUPLICATE_WINDOW_DAYS: '1', PORT: '7892', PACE_MIN_SECONDS: '300', REPOST_SIMILARITY: '0.70', PUBLIC_HOST: 'x.example.com', MY_OWN: 'kept',
};

test('an older .env carries over: settings, dry run, drafts mode and the Cc list', () => {
  forget();
  loadSettings(OLD);
  assert.equal(config.senderName, 'Jane Doe');
  assert.equal(config.senderSignature, 'Line one\nLine two');
  assert.deepEqual([config.minMatchScore, config.dailySendCap, config.duplicateWindowDays, config.maxPerRecipientPerWeek], [60, 100, 1, 7]);
  assert.equal(isDryRun(), true);
  assert.equal(deliveryMode(), 'drafts');
  assert.deepEqual(getCcEmails(), ['a@example.com', 'b@example.com']);
  loadSettings({});   // the next start, with a tidied .env
  assert.equal(config.minMatchScore, 60);
  assert.equal(isDryRun(), true);
});

test('what you saved in Settings beats .env', () => {
  forget();
  storeSettings({ dailySendCap: checkSetting('dailySendCap', '50') });
  loadSettings({ DAILY_SEND_CAP: '900' });
  assert.equal(config.dailySendCap, 50);
});

test('MAX_LISTING_AGE_HOURS=0 carries over as the switch being off', () => {
  forget();
  loadSettings({ MAX_LISTING_AGE_HOURS: '0' });
  assert.equal(windowOn(), false);
  assert.equal(config.listingWindowHours, 48);
});

test('a setting that isn’t valid is refused and nothing changes', () => {
  forget(); loadSettings({});
  const before = config.dailySendCap;
  for (const [key, value] of [['dailySendCap', '-1'], ['dailySendCap', ''], ['minMatchScore', '101'], ['senderName', ' '], ['senderEmail', 'nope'], ['resumesDir', '/no/such/folder'], ['toString', 'x'], ['port', '1']])
    assert.throws(() => checkSetting(key, value), Error, key);
  assert.equal(config.dailySendCap, before);
  assert.equal(getState('setting.dailySendCap'), null);
});

test('Save on the Settings page saves every change at once', () => {
  forget(); loadSettings({});
  assert.deepEqual(saveSettingsForm({ dailySendCap: '80', senderName: 'Sam Lee', delivery: 'dry', sending: false, cc: 'a@example.com' }), { note: 'Settings saved' });
  assert.deepEqual([config.dailySendCap, config.senderName, isDryRun(), getState('send_paused')], [80, 'Sam Lee', true, '1']);
  assert.deepEqual(getCcEmails(), ['a@example.com']);
});

test('Save with one thing to fix saves nothing and says what to fix', () => {
  forget(); loadSettings({});
  const cap = config.dailySendCap;
  const { errors } = saveSettingsForm({ dailySendCap: String(cap + 1), minMatchScore: '101', cc: 'nope', delivery: 'dry', bogus: '1' });
  assert.deepEqual(Object.keys(errors), ['minMatchScore', 'cc', 'bogus']);
  assert.equal(config.dailySendCap, cap);
  assert.equal(isDryRun(), false);
  assert.equal(getState('setting.dailySendCap'), null);
});

test('one menu says what happens to an approved email', () => {
  forget(); loadSettings({});
  const now = () => [isDryRun(), deliveryMode()];
  saveSettingsForm({ delivery: 'drafts' });
  assert.deepEqual(now(), [false, 'drafts']);
  saveSettingsForm({ delivery: 'dry' });
  assert.equal(isDryRun(), true);
  assert.equal(deliveryChoice(), 'dry');
  saveSettingsForm({ delivery: 'send' });
  assert.deepEqual(now(), [false, 'send']);
  assert.ok(saveSettingsForm({ delivery: 'everything' }).errors.delivery);
  assert.deepEqual(now(), [false, 'send']);
});

test('a new install holds the same job to the same recruiter for 2 days', () => assert.equal(SETTINGS.duplicateWindowDays.fallback, 2));

test('first-run setup saves its answers and starts in Dry run', () => {
  forget();
  saveSetup({ SENDER_NAME: 'Sam Lee', SENDER_EMAIL: '', MAIL_PROVIDER: 'icloud', DELIVERY_MODE: 'send' }, { user: 'sam@icloud.com', password: 'secret-pass' });
  assert.equal(config.senderName, 'Sam Lee');
  assert.equal(config.senderEmail, 'sam@icloud.com');
  assert.equal(config.mail.smtp.host, 'smtp.mail.me.com');
  assert.equal(isDryRun(), true);
});

test('tidying .env keeps the login and anything unknown, and names retired values that differed', () => {
  const { text, changed } = tidyEnv(OLD);
  assert.deepEqual({ ...parseEnv(text) }, { MAIL_USER: OLD.GMAIL_USER, MAIL_APP_PASSWORD: OLD.GMAIL_APP_PASSWORD, MY_OWN: 'kept' });
  assert.deepEqual(changed, ['PACE_MIN_SECONDS']);
});

test('tidying the file: only for this copy’s own database, and the backup has no password', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'runner-env-')), '.env');
  const old = 'GMAIL_USER=jane@example.com\nGMAIL_APP_PASSWORD=abcd efgh\nDAILY_SEND_CAP=100\n';
  writeFileSync(path, old);
  tidyEnvFile(path);                       // DATA_DIR was given from outside (test/helpers.js): hands off
  assert.equal(readFileSync(path, 'utf8'), old);
  writeFileSync(path, `${old}DATA_DIR=${process.env.DATA_DIR}\n`);
  tidyEnvFile(path);
  const now = parseEnv(readFileSync(path, 'utf8'));
  assert.equal(now.MAIL_APP_PASSWORD, 'abcd efgh');
  assert.equal(now.DAILY_SEND_CAP, undefined);
  assert.ok(!existsSync(`${path}.tmp`));
  const backup = readFileSync(join(process.env.DATA_DIR, readdirSync(process.env.DATA_DIR).find((f) => f.startsWith('env-old-'))), 'utf8');
  assert.match(backup, /DAILY_SEND_CAP=100/);
  assert.doesNotMatch(backup, /abcd/);
});

test('a resume folder that isn’t there says so', () => assert.throws(() => resumeFolder('/no/such/folder'), /No folder/));
