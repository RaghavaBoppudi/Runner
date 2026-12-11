// Request guard for the dashboard. This page can send email, so:
//   - it listens on 127.0.0.1 only (server.js) and refuses any Host header that isn't localhost (DNS rebinding);
//   - every POST must carry the X-Runner header, a custom header other websites cannot send without a CORS preflight,
//     which is never answered, and, if the browser sent one, a same-origin Origin;
//   - every response carries a Content-Security-Policy that allows no inline script except the theme line (document.js).
import { config } from '../core/config.js';
import { CSP } from './document.js';
import { invalidateCounts } from './queries.js';

export const localHosts = (port) => new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
const LOCAL = localHosts(config.port);

export function guard(req, res, next) {
  if (!LOCAL.has(String(req.headers.host ?? '').toLowerCase())) return res.status(403).type('text/plain').send('Forbidden host');
  if (req.method === 'POST') {
    if (req.headers['x-runner'] !== '1') return res.status(403).json({ ok: false, error: 'Missing dashboard header' });
    const origin = String(req.headers.origin ?? '').toLowerCase().replace(/^https?:\/\//, '');
    if (origin && !LOCAL.has(origin)) return res.status(403).json({ ok: false, error: 'Cross-site request refused' });
    // Anything a POST changes shows on the next page load: drop the cached counts before and after it.
    invalidateCounts();
    res.on('finish', invalidateCounts);
  }
  res.setHeader('Content-Security-Policy', CSP);
  next();
}
