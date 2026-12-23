import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

// Every module prepares its queries as it loads, so on a brand-new database each table must exist by then.
test('the dashboard loads on a brand-new database', async () => {
  const { startServer } = await load('web/server.js');
  assert.equal(typeof startServer, 'function');
});
