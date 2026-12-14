// Page routes: each draws a whole page through layout(). Pages below a section carry a Back link.
import { Router } from 'express';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import mammoth from 'mammoth';
import { getApp, getJob } from '../../core/db.js';
import { HISTORY_PATH } from '../../mail/email.js';
import { backLink } from '../components/back-link.js';
import { attachmentOf, emailView, resumePreview } from '../components/email.js';
import { esc } from '../html.js';
import { layout, notFound } from '../layout.js';
import { boardsPage } from '../pages/boards.js';
import { historyPage } from '../pages/history.js';
import { homePage } from '../pages/home.js';
import { logEntries, logsPage } from '../pages/logs.js';
import { postingsPage } from '../pages/postings.js';
import { queuePage } from '../pages/queue.js';
import { recruiterPage, recruitersPage } from '../pages/recruiters.js';
import { searchPage } from '../pages/search.js';
import { sentList, sentPage } from '../pages/sent.js';
import { settingsPage } from '../pages/settings.js';

const IN_QUEUE = new Set(['draft', 'held', 'failed', 'queued']);
const text = (v, max = 200) => String(v ?? '').slice(0, max);
const int = (v) => Number(v) || 0;

export const pageRoutes = Router();
const back = (req, parent) => backLink(req.get('referer'), req.originalUrl, parent);

pageRoutes.get('/', (_req, res) => res.send(layout('home', homePage())));
pageRoutes.get('/queue', (req, res) => res.send(layout('queue', queuePage({ open: int(req.query.open) }), { script: 'queue' })));
pageRoutes.get('/sent', (req, res) => res.send(layout('sent', sentPage({ q: text(req.query.q), open: int(req.query.open) }), { script: 'sent' })));
pageRoutes.get('/sent/rows', (req, res) => {
  const { list, count, stats, stamp, unchanged } = sentList({ q: text(req.query.q), stamp: text(req.query.stamp) });
  res.json({ list, count, stats, stamp, unchanged });
});
pageRoutes.get('/boards', (_req, res) => res.send(layout('boards', boardsPage())));
pageRoutes.get('/settings', (_req, res) => res.send(layout('settings', settingsPage(), { script: 'settings' })));
pageRoutes.get('/recruiters', (_req, res) => res.send(layout('recruiters', recruitersPage())));
pageRoutes.get('/recruiter/:address', (req, res) =>
  res.send(layout('recruiters', back(req, ['/recruiters', 'Recruiters']) + recruiterPage(req.params.address), { script: 'recruiter' })));
pageRoutes.get('/scraped', (req, res) => res.send(layout('scraped', back(req, ['/settings', 'Settings'])
  + postingsPage({ show: text(req.query.show), day: text(req.query.day) || 'today', q: text(req.query.q), limit: int(req.query.limit) }))));
pageRoutes.get('/logs', (req, res) => res.send(layout('logs', back(req, ['/settings', 'Settings'])
  + logsPage({ limit: int(req.query.limit), level: text(req.query.level) }), { script: 'logs' })));
pageRoutes.get('/logs/rows', (req, res) => res.json({ body: logEntries({ limit: int(req.query.limit), level: text(req.query.level) }) }));
pageRoutes.get('/history', (req, res) => res.send(layout('history', back(req, ['/settings', 'Settings']) + historyPage({ limit: int(req.query.limit) }))));
pageRoutes.get('/history/raw', (_req, res) => (existsSync(HISTORY_PATH) ? res.type('text/markdown').download(HISTORY_PATH, 'Sent_History.md') : res.status(404).end()));
pageRoutes.get('/search', (req, res) => res.send(layout('search', back(req, ['/queue', 'Queue']) + searchPage(req.query.q))));

// Earlier addresses: Review and Manual are the Queue now (Manual opens the paste screen); Vendors and Status are Settings.
pageRoutes.get(['/review', '/manual'], (req, res) =>
  res.redirect(req.query.open ? `/queue?open=${int(req.query.open)}` : req.path === '/manual' ? '/queue?paste' : '/queue'));
pageRoutes.get(['/vendors', '/health'], (_req, res) => res.redirect('/settings'));
pageRoutes.get('/dice', (_req, res) => res.redirect('/boards'));

// One email on its own page. Emails still in the Queue open there instead.
pageRoutes.get('/app/:id', (req, res) => {
  const app = getApp(req.params.id);
  if (!app) return res.status(404).send(layout('', notFound(`There is no email #${esc(req.params.id)}.`)));
  if (IN_QUEUE.has(app.status)) return res.redirect(`/queue?open=${app.id}`);
  const q = text(req.query.q);
  const parent = [`/sent${q ? `?q=${encodeURIComponent(q)}` : ''}`, q ? 'Results' : 'Sent'];
  res.send(layout('sent', back(req, parent) + emailView(app, getJob(app.job_id))));
});

// The resume an email carried: the copy saved at send time when there is one (attachmentOf).
function findAttachment(req, res) {
  const app = getApp(req.params.id);
  const att = app && attachmentOf(app);
  if (!att || att.state === 'missing') {
    res.status(404).send(layout('sent', notFound('That resume file is no longer on disk.')));
    return null;
  }
  return { app, att };
}
pageRoutes.get('/app/:id/attachment/file', (req, res) => {
  const found = findAttachment(req, res);
  if (found) res.download(found.att.path, basename(found.att.path));
});
// Read it in the dashboard: .docx converted by mammoth, a PDF straight in the browser.
pageRoutes.get('/app/:id/attachment', async (req, res) => {
  const found = findAttachment(req, res);
  if (!found) return;
  const { app, att } = found;
  if (/\.pdf$/i.test(att.path)) {
    return res.type('application/pdf').set('Content-Disposition', `inline; filename="${basename(att.path).replace(/"/g, '')}"`).sendFile(att.path);
  }
  if (!/\.docx$/i.test(att.path)) return res.redirect(`/app/${app.id}/attachment/file`);
  let html;
  try { html = (await mammoth.convertToHtml({ path: att.path })).value; } catch (e) {
    return res.send(layout('sent', notFound(`Could not read ${esc(basename(att.path))}: ${esc(e.message)}`)));
  }
  res.send(layout('sent', back(req, [`/app/${app.id}`, 'Email']) + resumePreview(app, att, html)));
});
