// Remote access, set up from the first-run setup page with the user's own Cloudflare API token: the same steps that
// put Runner at runner.<your domain>, for any domain on Cloudflare.
//
//   1. find the Cloudflare zone (domain) the chosen address belongs to, and its account
//   2. turn on Cloudflare Access for the account if it's off (a free Zero Trust team, <name>.cloudflareaccess.com)
//   3. sign-in by emailed one-time code; an Access app for the address that lets in only the chosen email
//   4. a tunnel named after the address, sending it to this Mac's Runner port
//   5. the DNS record for the address, pointing at the tunnel. Last, so the address never answers without the lock.
//
// Safe to run again: everything it finds already set up for this address is reused, not duplicated. It never
// changes a DNS record that points somewhere else. The API token is used for these calls only and never stored.
//
// Token permissions: Account › Cloudflare Tunnel › Edit; Account › Access: Apps and Policies › Edit;
// Account › Access: Organizations, Identity Providers, and Groups › Edit; Zone › Zone › Read; Zone › DNS › Edit.
const API = 'https://api.cloudflare.com/client/v4';

export const TOKEN_PERMISSIONS = [
  'Account · Cloudflare Tunnel · Edit',
  'Account · Access: Apps and Policies · Edit',
  'Account · Access: Organizations, Identity Providers, and Groups · Edit',
  'Zone · Zone · Read',
  'Zone · DNS · Edit',
];

class CfError extends Error {}

function client(token, fetchImpl = fetch) {
  return async (method, path, body) => {
    let r;
    try {
      r = await fetchImpl(`${API}${path}`, {
        method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      });
    } catch (e) { throw new CfError(`Could not reach Cloudflare: ${e.message}`); }
    let j = null;
    try { j = await r.json(); } catch { /* not JSON */ }
    if (!r.ok || j?.success === false) {
      const msg = j?.errors?.map(e => e.message).join('; ') || `HTTP ${r.status}`;
      const err = new CfError(msg);
      err.status = r.status;
      throw err;
    }
    return j?.result;
  };
}

const validHost = (h) => /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(h);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'runner';

export async function setupRemote({ token, hostname, email, port }, { fetchImpl, log = () => {} } = {}) {
  const host = String(hostname ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const who = String(email ?? '').trim().toLowerCase();
  if (!validHost(host)) throw new CfError('Enter the address you want, like runner.yourdomain.com');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(who)) throw new CfError('Enter the email that may sign in');
  if (!String(token ?? '').trim()) throw new CfError('Paste a Cloudflare API token');
  const cf = client(String(token).trim(), fetchImpl);
  const denied = (e, what) => { if (e.status === 403 || e.status === 401) throw new CfError(`The token can't ${what}. It needs: ${TOKEN_PERMISSIONS.join('; ')}.`); throw e; };

  // 1. The zone: the longest suffix of the address that's a domain on this Cloudflare account.
  const labels = host.split('.');
  let zone = null;
  for (let i = 1; i < labels.length - 1 && !zone; i++) {
    const name = labels.slice(i).join('.');
    const found = await cf('GET', `/zones?name=${encodeURIComponent(name)}`).catch(e => denied(e, 'read your domains'));
    zone = found?.[0] ?? null;
  }
  if (!zone) throw new CfError(`None of the domains on this Cloudflare account contain ${host}. Add the domain to Cloudflare first, or pick an address under one that's there.`);
  const A = zone.account.id;
  log(`Domain ${zone.name}`);

  // 2. Access (Zero Trust). Off on a new account: create the team, named after the domain.
  let org = await cf('GET', `/accounts/${A}/access/organizations`).catch(e => (/not.?enabled|not found/i.test(e.message) || e.status === 404 ? null : denied(e, 'manage Cloudflare Access')));
  if (!org?.auth_domain) {
    for (const name of [slug(zone.name), `${slug(zone.name)}-${Math.random().toString(36).slice(2, 6)}`]) {
      try { org = await cf('POST', `/accounts/${A}/access/organizations`, { name: zone.name, auth_domain: `${name}.cloudflareaccess.com` }); break; }
      catch (e) { if (e.status === 403 || e.status === 401) denied(e, 'turn on Cloudflare Access'); if (!/taken|exists|already|in use/i.test(e.message)) throw e; }
    }
  }
  const team = String(org?.auth_domain ?? '').replace(/\.cloudflareaccess\.com$/, '');
  if (!team) throw new CfError('Cloudflare Access could not be turned on for this account');
  log(`Access team ${team}`);

  // 3. Sign-in by emailed code, and the app that guards the address.
  const idps = await cf('GET', `/accounts/${A}/access/identity_providers`);
  const otp = idps.find(i => i.type === 'onetimepin') ?? await cf('POST', `/accounts/${A}/access/identity_providers`, { name: 'One-time PIN', type: 'onetimepin', config: {} });
  const policy = { name: 'Allowed people', decision: 'allow', include: [{ email: { email: who } }], precedence: 1 };
  const appBody = {
    name: 'Runner', type: 'self_hosted', domain: host, session_duration: '720h', allowed_idps: [otp.id],
    auto_redirect_to_identity: true, app_launcher_visible: false, http_only_cookie_attribute: true, same_site_cookie_attribute: 'lax',
    policies: [policy],
  };
  const apps = await cf('GET', `/accounts/${A}/access/apps`);
  const existing = apps.find(a => String(a.domain).toLowerCase() === host);
  const app = existing
    ? await cf('PUT', `/accounts/${A}/access/apps/${existing.id}`, appBody)
    : await cf('POST', `/accounts/${A}/access/apps`, appBody);
  if (!/^[a-f0-9]{64}$/.test(app?.aud ?? '')) throw new CfError('Cloudflare did not return the Access app’s audience tag');
  log(`Access app for ${host}`);

  // 4. The tunnel, named after the address, to Runner on this Mac.
  const tunnelName = `runner-${slug(host)}`;
  const tunnels = await cf('GET', `/accounts/${A}/cfd_tunnel?is_deleted=false&name=${encodeURIComponent(tunnelName)}`).catch(e => denied(e, 'manage tunnels'));
  const tunnel = tunnels?.[0] ?? await cf('POST', `/accounts/${A}/cfd_tunnel`, { name: tunnelName, config_src: 'cloudflare' });
  await cf('PUT', `/accounts/${A}/cfd_tunnel/${tunnel.id}/configurations`, { config: { ingress: [
    { hostname: host, service: `http://localhost:${Number(port) || 7892}`, originRequest: {} },
    { service: 'http_status:404' },
  ] } });
  const tunnelToken = await cf('GET', `/accounts/${A}/cfd_tunnel/${tunnel.id}/token`);
  if (typeof tunnelToken !== 'string' || tunnelToken.length < 20) throw new CfError('Cloudflare did not return the tunnel’s key');
  log(`Tunnel ${tunnelName}`);

  // 5. DNS last: the address only starts answering once the lock is in place. Never overwrite someone else's record.
  const target = `${tunnel.id}.cfargotunnel.com`;
  const records = await cf('GET', `/zones/${zone.id}/dns_records?name=${encodeURIComponent(host)}`).catch(e => denied(e, 'edit DNS'));
  const same = records.find(r => r.type === 'CNAME' && r.content === target);
  if (!same) {
    if (records.length) throw new CfError(`${host} already has a DNS record pointing elsewhere (${records[0].type} ${records[0].content}). Pick another address, or remove that record in Cloudflare.`);
    await cf('POST', `/zones/${zone.id}/dns_records`, { type: 'CNAME', name: host, content: target, proxied: true, ttl: 1, comment: 'Runner via Cloudflare Tunnel' }).catch(e => denied(e, 'edit DNS'));
  }
  log(`DNS ${host}`);

  return { host, team, aud: app.aud, email: who, tunnelToken };
}
