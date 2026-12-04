// Remote access: runner.<your domain> → Cloudflare Tunnel → this Mac. Cloudflare Access asks for a sign-in first and
// signs every request it lets through with a short-lived token (the Cf-Access-Jwt-Assertion header). Runner checks that
// token itself, so the dashboard stays shut even if the Access policy is misconfigured or switched off: a request that
// came through Cloudflare without a valid token, for this app, from an allowed email, gets nothing.
//
// Settings (.env): PUBLIC_HOST, CF_ACCESS_TEAM, CF_ACCESS_AUD, ALLOWED_EMAILS. Leave PUBLIC_HOST empty for local only.
import { createPublicKey, verify } from 'node:crypto';
import { config } from './config.js';

// Cloudflare adds these to every request it proxies, and a client can't remove them.
const CF_HEADERS = ['cf-ray', 'cf-connecting-ip', 'cf-access-jwt-assertion', 'cf-visitor'];
export const viaCloudflare = (headers) => CF_HEADERS.some(h => headers[h] !== undefined);

// What's missing before remote access can work; empty when it's ready.
export function remoteProblems() {
  const p = [];
  if (!config.publicHost) p.push('PUBLIC_HOST');
  if (!/^[a-z0-9-]+$/.test(config.cfAccessTeam)) p.push('CF_ACCESS_TEAM');
  if (!/^[a-f0-9]{64}$/.test(config.cfAccessAud)) p.push('CF_ACCESS_AUD');
  if (!config.allowedEmails.length) p.push('ALLOWED_EMAILS');
  return p;
}

const issuer = () => `https://${config.cfAccessTeam}.cloudflareaccess.com`;

// Cloudflare's signing keys, cached for an hour; fetched again early when a token names a key we don't have (rotation),
// at most once a minute.
let keys = new Map(), fetchedAt = 0, inflight = null;
async function loadKeys(force = false) {
  const age = Date.now() - fetchedAt;
  if (keys.size && (force ? age < 60_000 : age < 3_600_000)) return;
  inflight ??= (async () => {
    const r = await fetch(`${issuer()}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`Cloudflare Access keys: HTTP ${r.status}`);
    const next = new Map();
    for (const k of (await r.json()).keys ?? []) {
      if (k.kty === 'RSA' && typeof k.kid === 'string') next.set(k.kid, createPublicKey({ key: k, format: 'jwk' }));
    }
    if (!next.size) throw new Error('Cloudflare Access keys: none returned');
    keys = next; fetchedAt = Date.now();
  })().finally(() => { inflight = null; });
  await inflight;
}

const part = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

// Returns the signed-in email, or throws. `getKey(kid)` is for tests.
export async function verifyAccessToken(token, { now = Date.now(), getKey } = {}) {
  if (remoteProblems().length) throw new Error('Remote access is not set up');
  if (typeof token !== 'string' || token.length > 8192) throw new Error('No Cloudflare Access token');
  const segs = token.split('.');
  if (segs.length !== 3) throw new Error('Malformed token');
  let header, claims;
  try { header = part(segs[0]); claims = part(segs[1]); } catch { throw new Error('Malformed token'); }
  if (header.alg !== 'RS256') throw new Error('Unexpected token algorithm');

  let key;
  if (getKey) key = getKey(header.kid);
  else {
    await loadKeys();
    key = keys.get(header.kid);
    if (!key) { await loadKeys(true); key = keys.get(header.kid); }
  }
  if (!key) throw new Error('Unknown signing key');
  if (!verify('RSA-SHA256', Buffer.from(`${segs[0]}.${segs[1]}`), key, Buffer.from(segs[2], 'base64url'))) throw new Error('Bad signature');

  const t = now / 1000, skew = 60;
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(config.cfAccessAud)) throw new Error('Token is for another application');
  if (claims.iss !== issuer()) throw new Error('Token from another Cloudflare team');
  if (typeof claims.exp !== 'number' || claims.exp < t - skew) throw new Error('Token expired');
  if (typeof claims.nbf === 'number' && claims.nbf > t + skew) throw new Error('Token not valid yet');
  const email = String(claims.email ?? '').toLowerCase();   // service tokens carry no email, so they're refused too
  if (!email || !config.allowedEmails.includes(email)) throw new Error('This email is not allowed');
  return email;
}
