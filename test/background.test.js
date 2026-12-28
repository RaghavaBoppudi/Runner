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

test('a Gmail reader: a scan needs it on, runs a pass now, and one asked for mid-pass runs another before it is done', async () => {
  let passes = 0, finish, prepared = 0;
  const reader = backgroundReader({ ...settings, pass: () => { passes++; return new Promise((resolve) => { finish = resolve; }); } });
  assert.throws(() => reader.scan(() => prepared++), /Not connected/);
  assert.equal(prepared, 0, 'nothing is prepared for a scan that was refused');
  const stop = reader.start();
  const first = reader.scan(() => prepared++);
  await until(() => passes === 1);
  let done = false;
  const second = reader.scan(() => prepared++).then(() => { done = true; });
  finish(false);
  await until(() => passes === 2);
  assert.equal(done, false, 'not done until the pass after it was asked for is');
  finish(false);
  await Promise.all([first, second]);
  assert.equal(passes, 2);
  assert.equal(prepared, 2);
  stop();
  assert.throws(() => reader.scan(), /Not connected/);
});

test('a scan waits until there is nothing left to read, and does not hang when Runner stops', async () => {
  let left = 3;
  const reader = backgroundReader({ ...settings, catchUpSeconds: 0.001, pass: async () => --left > 0 });
  let stop = reader.start();
  await reader.scan();
  assert.equal(left, 0);
  stop();
  const stuck = backgroundReader({ ...settings, pass: () => new Promise(() => {}) });
  stop = stuck.start();
  const scan = stuck.scan();
  stop();
  await scan;
});

test('a Gmail reader keeps its last error for the page, and clears it when a pass works again', async () => {
  let fail = true;
  const reader = backgroundReader({ ...settings, pass: async () => { if (fail) throw new Error('Socket timeout'); return false; } });
  const stop = reader.start();
  await reader.scan();
  assert.equal(getState('test_error', ''), 'Socket timeout');
  fail = false;
  await reader.scan();
  assert.equal(getState('test_error', ''), '');
  stop();
});

test('a transaction keeps all of its writes, or none', () => {
  db.exec('CREATE TABLE t (n INTEGER)');
  transaction(() => db.exec('INSERT INTO t VALUES (1)'));
  assert.throws(() => transaction(() => { db.exec('INSERT INTO t VALUES (2)'); throw new Error('stop'); }), /stop/);
  assert.deepEqual(db.prepare('SELECT n FROM t').all().map((r) => r.n), [1]);
});
