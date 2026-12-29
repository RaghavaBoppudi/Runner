// Request guard for the dashboard. This page can send email, so it listens on 127.0.0.1 only (server.js), answers only
// this Mac's own pages (local-only.js), and every response carries a Content-Security-Policy that allows no inline
// script except the theme line (document.js).
import { config } from '../core/config.js';
import { CSP } from './document.js';
import { localHosts, refusal } from './local-only.js';
import { invalidateCounts } from './queries.js';

const LOCAL = localHosts(config.port);

export function guard(req, res, next) {
  const refused = refusal(req, LOCAL);
  if (refused === 'host') return res.status(403).type('text/plain').send('Forbidden host');
  if (refused) return res.status(403).json({ ok: false, error: refused === 'header' ? 'Missing dashboard header' : 'Cross-site request refused' });
  if (req.method === 'POST') {
    // Anything a POST changes shows on the next page load: drop the cached counts before and after it.
    invalidateCounts();
    res.on('finish', invalidateCounts);
  }
  res.setHeader('Content-Security-Policy', CSP);
  next();
}
