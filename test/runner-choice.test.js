import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { load } from './helpers.js';

const { config } = await load('core/config.js');
const { runnerKind, runnerImage, RUNNERS } = await load('core/runner-art.js');
const { saveSetup, checkSetting } = await load('core/settings.js');
const { saveSettingsForm } = await load('web/settings-form.js');
const { sidebar } = await load('web/components/sidebar.js');

test('the runner follows your pronouns, and is neutral without them', () => {
  assert.equal(runnerKind({ pronouns: 'she', runner: 'auto' }), 'woman');
  assert.equal(runnerKind({ pronouns: 'he', runner: 'auto' }), 'man');
  assert.equal(runnerKind({ pronouns: 'they', runner: 'auto' }), 'neutral');
  assert.equal(runnerKind({ pronouns: '', runner: 'auto' }), 'neutral');
});

test('a runner you pick yourself wins over your pronouns', () => {
  assert.equal(runnerKind({ pronouns: 'he', runner: 'woman' }), 'woman');
  assert.equal(runnerKind({ pronouns: 'she', runner: 'neutral' }), 'neutral');
});

test('Save in Settings changes the logo at once; anything not on the menu is refused', () => {
  saveSettingsForm({ pronouns: 'she' });
  assert.match(sidebar('home'), /runners\/woman\/runner\.svg/);
  saveSettingsForm({ runner: 'man' });
  assert.match(sidebar('home'), /runners\/man\/runner\.svg/);
  assert.ok(saveSettingsForm({ runner: '../x' }).errors.runner);
  assert.throws(() => checkSetting('pronouns', 'toString'));
  assert.equal(config.runner, 'man');
});

test('first-run setup saves the pronouns', () => {
  saveSetup({ SENDER_NAME: 'Asha Rao', SENDER_PRONOUNS: 'she', DELIVERY_MODE: 'send' }, { user: 'asha@example.com', password: 'secret-pass' });
  assert.equal(config.pronouns, 'she');
});

test('every runner has every file', () => {
  for (const kind of Object.keys(RUNNERS).filter((k) => k !== 'auto'))
    for (const file of ['runner.svg', 'favicon-32.png', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'])
      assert.ok(existsSync(new URL(`..${runnerImage(kind, file).replace('/static', '/public')}`, import.meta.url)), `${kind}/${file}`);
});
