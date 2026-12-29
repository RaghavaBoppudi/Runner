import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

const { greeting } = await load('web/components/greeting.js');

test('Home greets you by first name and the time of day', () => {
  assert.equal(greeting('Asha Rao', 5), 'Good morning, Asha');
  assert.equal(greeting('Asha Rao', 11), 'Good morning, Asha');
  assert.equal(greeting('Asha', 12), 'Good afternoon, Asha');
  assert.equal(greeting('  Asha  ', 17), 'Good evening, Asha');
  assert.equal(greeting('Asha', 2), 'Good evening, Asha');
});

test('Home says "Hello, Runner" when no name is set', () => {
  assert.equal(greeting('', 9), 'Hello, Runner');
  assert.equal(greeting('   ', 20), 'Hello, Runner');
});
