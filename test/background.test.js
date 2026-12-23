import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ImapFlow } from 'imapflow';
import { load } from './helpers.js';

process.env.MAIL_USER = 'jordan.lee@gmail.com';
process.env.MAIL_APP_PASSWORD = 'app-password';
// A mailbox that opens at once, so nothing here touches the network.
Object.assign(ImapFlow.prototype, {
  connect: async () => {}, list: async () => [], logout: async () => {}, getMailboxLock: async () => ({ release() {} }),
});
Object.defineProperty(ImapFlow.prototype, 'usable', { get: () => true, set() {} });

const { db, getState, transaction } = await load('core/db.js');
const { backgroundReader } = await load('gmail/background.js');

const until = async (check) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(check()); };
const settings = { label: 'Test', event: 'test', errorKey: 'test_error', notConnected: 'Not connected.', firstAfterSeconds: 600, catchUpSeconds: 600, idleMinutes: 600 };

test('a Gmail reader: Rescan needs it on, runs a pass now, and refuses while one is running', async () => {
  let passes = 0, finish, prepared = 0;
  const reader = backgroundReader({ ...settings, pass: () => { passes++; return new Promise((resolve) => { finish = resolve; }); } });
  assert.throws(() => reader.rescan(() => prepared++), /Not connected/);
  const stop = reader.start();
  reader.rescan(() => prepared++);
  await until(() => passes === 1);
  assert.throws(() => reader.rescan(() => prepared++), /Already reading/);
  assert.equal(prepared, 1, 'nothing is prepared for a rescan that was refused');
  finish(false);
  await until(() => !reader.isRunning());
  stop();
  assert.throws(() => reader.rescan(), /Not connected/);
});

test('a Gmail reader keeps its last error for the page, and clears it when a pass works again', async () => {
  let fail = true;
  const reader = backgroundReader({ ...settings, pass: async () => { if (fail) throw new Error('Socket timeout'); return false; } });
  const stop = reader.start();
  reader.rescan();
  await until(() => !reader.isRunning());
  assert.equal(getState('test_error', ''), 'Socket timeout');
  fail = false;
  reader.rescan();
  await until(() => !reader.isRunning());
  assert.equal(getState('test_error', ''), '');
  stop();
});

test('a transaction keeps all of its writes, or none', () => {
  db.exec('CREATE TABLE t (n INTEGER)');
  transaction(() => db.exec('INSERT INTO t VALUES (1)'));
  assert.throws(() => transaction(() => { db.exec('INSERT INTO t VALUES (2)'); throw new Error('stop'); }), /stop/);
  assert.deepEqual(db.prepare('SELECT n FROM t').all().map((r) => r.n), [1]);
});
