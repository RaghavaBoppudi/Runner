import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

const { setupRemote } = await load('remote-setup.js');

// A pretend Cloudflare API with one account and one domain, example.com.
function fakeCloudflare(state) {
  const calls = [];
  const ok = (result) => ({ ok: true, status: 200, json: async () => ({ success: true, result }) });
  const err = (status, message) => ({ ok: false, status, json: async () => ({ success: false, errors: [{ message }] }) });
  const fetchImpl = async (url, o) => {
    const u = new URL(url), p = u.pathname.replace('/client/v4', ''), m = o.method, body = o.body ? JSON.parse(o.body) : null;
    calls.push(`${m} ${p}`);
    if (p === '/zones') return ok(u.searchParams.get('name') === 'example.com' ? [{ id: 'z1', name: 'example.com', account: { id: 'a1' } }] : []);
    if (p === '/accounts/a1/access/organizations') {
      if (m === 'GET') return state.org ? ok(state.org) : err(403, 'access.api.error.not_enabled: Access is not enabled');
      if (state.taken && body.auth_domain === 'example-com.cloudflareaccess.com') return err(400, 'auth_domain already taken');
      return ok(state.org = { auth_domain: body.auth_domain });
    }
    if (p === '/accounts/a1/access/identity_providers') return m === 'GET' ? ok(state.idps ?? []) : ok((state.idps = [{ id: 'otp', type: 'onetimepin' }])[0]);
    if (p === '/accounts/a1/access/apps' && m === 'GET') return ok(state.apps ?? []);
    if (p.startsWith('/accounts/a1/access/apps')) return ok((state.apps = [{ id: 'app', domain: body.domain, aud: 'f'.repeat(64), policies: body.policies }])[0]);
    if (p === '/accounts/a1/cfd_tunnel') return m === 'GET' ? ok(state.tunnels ?? []) : ok((state.tunnels = [{ id: 't1' }])[0]);
    if (p === '/accounts/a1/cfd_tunnel/t1/configurations') { state.ingress = body.config.ingress; return ok({}); }
    if (p === '/accounts/a1/cfd_tunnel/t1/token') return ok(`eyJ${'x'.repeat(60)}`);
    if (p === '/zones/z1/dns_records') return m === 'GET' ? ok(state.dns ?? []) : ok((state.dns = [{ type: 'CNAME', content: body.content }])[0]);
    return err(404, `unexpected ${m} ${p}`);
  };
  return { fetchImpl, calls };
}
const args = { token: 'tok', hostname: 'https://Runner.Example.com/', email: 'Me@X.com', port: 7892 };

test('sets up a fresh account: Access, sign-in, app, tunnel, then DNS last', async () => {
  const state = { taken: true }, cf = fakeCloudflare(state);
  const r = await setupRemote(args, { fetchImpl: cf.fetchImpl });
  assert.equal(r.host, 'runner.example.com');
  assert.match(r.team, /^example-com-[a-z0-9]+$/);   // the plain name was taken
  assert.equal(r.aud.length, 64);
  assert.equal(r.email, 'me@x.com');
  assert.equal(state.ingress[0].service, 'http://localhost:7892');
  assert.equal(state.dns[0].content, 't1.cfargotunnel.com');
  assert.equal(cf.calls.at(-1), 'POST /zones/z1/dns_records');
  assert.deepEqual(state.apps[0].policies[0].include, [{ email: { email: 'me@x.com' } }]);
});

test('running it again creates nothing new', async () => {
  const state = {};
  await setupRemote(args, { fetchImpl: fakeCloudflare(state).fetchImpl });
  const again = fakeCloudflare(state);
  await setupRemote(args, { fetchImpl: again.fetchImpl });
  assert.deepEqual(again.calls.filter(c => c.startsWith('POST')), []);
});

test('refuses an address on a domain the account does not have', () =>
  assert.rejects(setupRemote({ ...args, hostname: 'runner.other.org' }, { fetchImpl: fakeCloudflare({}).fetchImpl }), /None of the domains/));

test('never overwrites a DNS record that points elsewhere', () =>
  assert.rejects(setupRemote(args, { fetchImpl: fakeCloudflare({ dns: [{ type: 'A', content: '1.2.3.4' }] }).fetchImpl }), /already has a DNS record/));

test('checks its inputs before calling Cloudflare', async () => {
  await assert.rejects(setupRemote({ ...args, hostname: 'bad' }), /Enter the address/);
  await assert.rejects(setupRemote({ ...args, email: 'nope' }), /Enter the email/);
  await assert.rejects(setupRemote({ ...args, token: ' ' }), /API token/);
});
