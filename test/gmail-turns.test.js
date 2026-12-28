import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ImapFlow } from 'imapflow';
import { load } from './helpers.js';

process.env.MAIL_USER = 'jordan.lee@gmail.com';
process.env.MAIL_APP_PASSWORD = 'app-password';
// No network, but ImapFlow's own mailbox lock: the order readers get it in is what is tested here.
Object.assign(ImapFlow.prototype, {
  connect: async function connect() { this.socket = { destroyed: false }; this.mailbox = { path: '[Gmail]/All Mail', readOnly: true }; },
  list: async () => [], logout: async () => {}, autoidle() {},
});
Object.defineProperty(ImapFlow.prototype, 'usable', { get: () => true, set() {} });

const { withAllMail } = await load('gmail/client.js');
const pause = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test('a short read gets its turn between the steps of a long one, never during a step', async () => {
  const order = [];
  let reading = 0;
  const step = async (name) => { assert.equal(++reading, 1, 'one reader at a time'); await pause(); order.push(name); reading--; };
  const long = withAllMail(async (client, takeTurns) => {
    for (let i = 1; i <= 4; i++) { await step(`long ${i}`); await takeTurns(); }
  });
  await pause(2);
  const short = withAllMail(() => step('short'));
  await Promise.all([long, short]);
  assert.equal(order.length, 5);
  assert.ok(order.indexOf('short') <= 2, `the short read waited for the long one: ${order.join(', ')}`);
});

test('a long read that fails after taking turns lets the next reader in', async () => {
  await assert.rejects(withAllMail(async (client, takeTurns) => { await takeTurns(); throw new Error('stop'); }), /stop/);
  assert.equal(await withAllMail(async () => 'read'), 'read');
});
