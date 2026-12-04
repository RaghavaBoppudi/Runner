import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';

process.env.PUBLIC_HOST = 'runner.example.com';
process.env.CF_ACCESS_TEAM = 'team';
process.env.CF_ACCESS_AUD = 'a'.repeat(64);
process.env.ALLOWED_EMAILS = 'me@x.com, Friend@Y.com';
const { load } = await import('./helpers.js');
const { verifyAccessToken } = await load('access.js');

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const make = (claims, header = { alg: 'RS256', kid: 'k1' }, key = privateKey) => { const u = `${b64(header)}.${b64(claims)}`; return `${u}.${sign('RSA-SHA256', Buffer.from(u), key).toString('base64url')}`; };
const t = Math.floor(Date.now() / 1000);
const good = { aud: ['a'.repeat(64)], iss: 'https://team.cloudflareaccess.com', exp: t + 600, nbf: t - 5, email: 'friend@y.com' };
const opts = { getKey: (kid) => (kid === 'k1' ? publicKey : null) };
const refuse = (token, why) => assert.rejects(verifyAccessToken(token, opts), why);

test('a valid token for an allowed email gets in', async () => assert.equal(await verifyAccessToken(make(good), opts), 'friend@y.com'));
test('an email not on the list is refused', () => refuse(make({ ...good, email: 'evil@z.com' }), /not allowed/));
test('a service token (no email) is refused', () => refuse(make({ ...good, email: undefined }), /not allowed/));
test('an expired token is refused', () => refuse(make({ ...good, exp: t - 3600 }), /expired/));
test('a token for another app is refused', () => refuse(make({ ...good, aud: ['b'.repeat(64)] }), /another application/));
test('a token from another team is refused', () => refuse(make({ ...good, iss: 'https://evil.cloudflareaccess.com' }), /another Cloudflare team/));
test('a token signed with another key is refused', () => refuse(make(good, undefined, other.privateKey), /Bad signature/));
test('alg "none" is refused', () => refuse(`${b64({ alg: 'none', kid: 'k1' })}.${b64(good)}.`, /algorithm/));
test('a tampered token is refused', () => { const [h, , s] = make(good).split('.'); return refuse(`${h}.${b64({ ...good, email: 'me@x.com' })}.${s}`, /Bad signature/); });
test('no token is refused', () => refuse(undefined, /No Cloudflare Access token/));
