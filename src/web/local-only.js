// Who may talk to Runner's pages: this Mac only. Used by the dashboard (guard.js) and first-run setup, so no Runner
// config here. A Host header that isn't localhost is refused (DNS rebinding); every POST must carry X-Runner, a custom
// header other websites cannot send without a CORS preflight, which is never answered, and, if the browser sent one, a
// same-origin Origin.
export const localHosts = (port) => new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

/** Why a request is refused: 'host', 'header', 'origin', or '' when it is fine. */
export function refusal(req, hosts) {
  if (!hosts.has(String(req.headers.host ?? '').toLowerCase())) return 'host';
  if (req.method !== 'POST') return '';
  if (req.headers['x-runner'] !== '1') return 'header';
  const origin = String(req.headers.origin ?? '').toLowerCase().replace(/^https?:\/\//, '');
  return origin && !hosts.has(origin) ? 'origin' : '';
}
