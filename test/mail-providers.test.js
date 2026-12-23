import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

const { mailServers } = await load('core/mail-providers.js');

test('Gmail is the default', () => assert.deepEqual(mailServers({}).smtp, { host: 'smtp.gmail.com', port: 465, secure: true }));
test('a known provider fills in its servers', () => {
  const s = mailServers({ MAIL_PROVIDER: 'iCloud' });
  assert.equal(s.smtp.host, 'smtp.mail.me.com'); assert.equal(s.smtp.secure, false); assert.equal(s.imap.host, 'imap.mail.me.com');
});
test('custom uses SMTP_* and IMAP_*, with SSL on port 465', () => {
  const s = mailServers({ MAIL_PROVIDER: 'custom', SMTP_HOST: 'smtp.x.com', SMTP_PORT: '465', IMAP_HOST: 'imap.x.com' });
  assert.deepEqual(s.smtp, { host: 'smtp.x.com', port: 465, secure: true }); assert.equal(s.imap.host, 'imap.x.com');
});
test('an unknown provider falls back to Gmail', () => assert.equal(mailServers({ MAIL_PROVIDER: 'hotmail' }).id, 'gmail'));
