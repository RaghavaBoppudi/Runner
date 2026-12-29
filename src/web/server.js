// The local dashboard at http://127.0.0.1:PORT: static files, pages, the JSON API, and CSV exports.
// Pages are drawn on the server (src/web/pages); public/js adds behaviour as native ES modules, no build step.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { config } from '../core/config.js';
import { logEvent } from '../core/db.js';
import { ROOT } from '../core/paths.js';
import { runnerKind } from '../core/runner-art.js';
import { mountSetupPreview } from '../setup/index.js';
import { guard } from './guard.js';
import { esc } from './html.js';
import { layout, notFound } from './layout.js';
import { apiRoutes } from './routes/api.js';
import { exportRoutes } from './routes/exports.js';
import { pageRoutes } from './routes/pages.js';

const PUBLIC = join(ROOT, 'public');
/** The web app manifest, with the app icons of the runner you chose; the file names the neutral one's. */
const manifest = () => readFileSync(join(PUBLIC, 'manifest.webmanifest'), 'utf8').replaceAll('/runners/neutral/', `/runners/${runnerKind(config)}/`);

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(guard);
  app.use(express.json({ limit: '300kb' }));

  // Static files are revalidated on every load (ETag), so an update is picked up at once. On localhost that costs
  // nothing, and it keeps ES module imports, which can't carry a content hash, from going stale.
  app.use('/static', express.static(PUBLIC, { index: false, cacheControl: true, maxAge: 0 }));
  app.get('/favicon.ico', (_req, res) => res.sendFile(join(PUBLIC, 'images', 'runners', runnerKind(config), 'favicon-32.png')));
  app.get('/manifest.webmanifest', (_req, res) => res.set('Cache-Control', 'no-cache').type('application/manifest+json').send(manifest()));
  mountSetupPreview(app);   // /setup/preview: the first-run setup page as a new user sees it; saves nothing

  app.use(pageRoutes);
  app.use(apiRoutes);
  app.use(exportRoutes);

  // Anything else: the themed "not found" page; plain 404s for API calls and static files.
  app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ ok: false, error: 'Not found' });
    if (req.path.startsWith('/static/')) return res.status(404).end();
    res.status(404).send(layout('', notFound(`There is no page at ${esc(req.path)}.`)));
  });
  return app;
}

export function startServer() {
  return new Promise((resolve) => {
    const server = createApp().listen(config.port, '127.0.0.1', () => {
      logEvent('info', 'dashboard', null, `Dashboard on http://127.0.0.1:${config.port}`);
      resolve(server);
    });
  });
}
