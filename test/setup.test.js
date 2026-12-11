import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEnv } from 'node:util';
import { load } from './helpers.js';

const { envValue, setEnvLines } = await load('setup/env-file.js');

test('.env values come back exactly as typed', () => {
  const values = { A: 'plain', B: 'Jane Doe', C: 'Data Engineer | "Cloud" #1', D: `O'Brien "x"`, E: 'line1\nline2', F: '+1 555 0100', G: 'C:\\Resumes' };
  const parsed = parseEnv(setEnvLines('', values));
  for (const [k, v] of Object.entries(values)) assert.equal(parsed[k], v, k);
});

test('setting keys replaces the old line, keeps the rest, and removes a multi-line old value', () => {
  const out = setEnvLines('X=1\n# comment\nB="old\nmulti"\nY=2\n', { B: 'new', Z: 'added' });
  const parsed = parseEnv(out);
  assert.equal(parsed.X, '1'); assert.equal(parsed.Y, '2'); assert.equal(parsed.B, 'new'); assert.equal(parsed.Z, 'added');
  assert.match(out, /# comment/);
  assert.doesNotMatch(out, /multi/);
});

test('a value with every kind of quote mark still parses', () => {
  const parsed = parseEnv(`K=${envValue('a`b\'c"d')}\n`);
  assert.equal(parsed.K, 'a`b’c"d');   // the apostrophe becomes ’, the only lossy case
});
