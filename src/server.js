// Local dashboard (http://127.0.0.1:PORT). Pages are drawn by ui.js; this file routes requests and holds
// the JSON API the pages call.
//
// Security (this page can send email): listens on 127.0.0.1 only; rejects any Host header that isn't
// localhost or PUBLIC_HOST (DNS rebinding); every POST must carry the X-Runner header (a custom header other websites
// cannot send without a CORS preflight, which we never answer) and, if present, a same-origin Origin.
// Anything that came through Cloudflare (the tunnel) must also carry a valid Cloudflare Access token for an allowed
// email (src/access.js), checked on every request, pages and API alike. No token, no page.
// Job text comes from the internet and is always HTML-escaped.
import express from 'express';
import { basename, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import mammoth from 'mammoth';
import { config, ROOT } from './config.js';
import { db, getState, setState, logEvent, getApp, getJob, setDryRun, today, setDeliveryMode } from './db.js';
import { sendTestToSelf, verifyEmail, setCcEmails, HISTORY_PATH } from './email.js';
import { listResumeFiles, saveLane } from './resumes.js';
import { pollOnce, rematchLowMatch, applyAnyway } from './pipeline.js';
import { markDice, openDiceJob, revealDiceResume, pollDice, resyncDiceMatches } from './dice.js';
import { queueStatus, setSendingPaused, setRunner, runnerRunning } from './mailer.js';
import { approve, setResume, stopQueued, skip, unskip, resolveHold, setLock, removeLock, rematch, rematchAll, rematchSome, rematchStatus, stopRematch, setVendorStatus, addBlacklist, removeBlacklist } from './actions.js';
import { addManualJob, previewManualJob } from './manual.js';
import { viaCloudflare, verifyAccessToken, remoteProblems } from './access.js';
import { mountSetupPreview } from './setup.js';
import { checkForUpdate, applyUpdate } from './updates.js';
import { setToldManually, sweepNow } from './told.js';
import {
  esc, layout, counts, pendingCount, invalidateCounts, notFound, queuePage, draftView, queuedView, emailView, attachmentOf, resumePreview,
  sentPage, settingsPage, startPage, recruiterList, CSP, boardsPage, boardLink, backBar, recruiterPage, recruiterHref, logsPage, historyPage, scrapedPage, searchPage, freshItems, APP_JS, SCRIPTS,
} from './ui.js';

// cols: the query's column names, so an empty export still has its header row.
function toCsv(rows, cols = rows.length ? Object.keys(rows[0]) : []) {
  if (!cols.length) return '';
  const cell = (v) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(','))].join('\r\n');
}

// ── Request guards ───────────────────────────────────────────────────────────

const LOCAL_HOSTS = new Set([`127.0.0.1:${config.port}`, `localhost:${config.port}`]);
const forbidden = (req, res, why) => (req.path.startsWith('/api/') ? res.status(403).json({ ok: false, error: why }) : res.status(403).type('text/plain').send(why));
let lastDenial = '';
function guard(req, res, next) {
  const host = String(req.headers.host ?? '').toLowerCase();
  // Through the tunnel: Cloudflare's headers are present (a client can't strip them), or the Host is the public name.
  const remote = viaCloudflare(req.headers) || (config.publicHost && host === config.publicHost);
  if (!remote && !LOCAL_HOSTS.has(host)) return res.status(403).send('Forbidden host');
  if (remote && host !== config.publicHost) return forbidden(req, res, 'Forbidden host');

  const rest = () => {
    if (req.method === 'POST') {
      if (req.headers['x-runner'] !== '1') return res.status(403).json({ ok: false, error: 'Missing dashboard header' });
      const origin = String(req.headers.origin ?? '').toLowerCase();
      const sameOrigin = remote ? origin === `https://${config.publicHost}` : LOCAL_HOSTS.has(origin.replace(/^https?:\/\//, ''));
      if (origin && !sameOrigin) return res.status(403).json({ ok: false, error: 'Cross-site request refused' });
      invalidateCounts(); res.on('finish', invalidateCounts);
    }
    // No inline script runs except the page head's three fixed scripts, allowed by hash (CSP in ui.js). Buttons carry
    // their action as data (data-do), so text from a posting can never become code.
    res.setHeader('Content-Security-Policy', CSP);
    next();
  };
  if (!remote) return rest();

  req.remote = true;
  // private, no-store: nothing from the dashboard is kept in shared caches. no-transform: Cloudflare must deliver the page
  // byte for byte. Without it, zone features (Rocket Loader, Email Obfuscation, the Web Analytics beacon) rewrite the HTML:
  // Rocket Loader defers the head script that sets the theme before the first paint, so every load flashed Dark then
  // Light, and Email Obfuscation swaps recruiter addresses for placeholders whose decoder the CSP (rightly) blocks.
  res.setHeader('Cache-Control', 'private, no-store, no-transform');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  verifyAccessToken(req.headers['cf-access-jwt-assertion']).then((email) => { req.user = email; rest(); }, (e) => {
    if (e.message !== lastDenial) { lastDenial = e.message; logEvent('warn', 'remote_denied', null, `Remote request refused: ${e.message}`); }
    forbidden(req, res, 'Not allowed');
  });
}

const ok = (fn) => async (req, res) => {
  try { const r = await fn(req); res.json({ ok: true, ...(r && typeof r === 'object' ? r : {}) }); }
  catch (e) { res.json({ ok: false, error: e.message }); }
};


export function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(guard);
  app.use(express.json({ limit: '300kb' }));
  // The page scripts, bundled in memory at startup (see APP_JS in src/ui.js). The URL carries the bundle's hash,
  // so it can be cached for good.
  app.get('/static/app.js', (_req, res) => res.type('text/javascript').set('Cache-Control', 'public, max-age=31536000, immutable').send(APP_JS));
  app.use('/static', express.static(join(ROOT, 'public'), { maxAge: '7d', index: false }));
  app.get('/favicon.ico', (_req, res) => res.sendFile(join(ROOT, 'public', 'favicon-32.png')));
  app.get('/manifest.webmanifest', (_req, res) => res.type('application/manifest+json').sendFile(join(ROOT, 'public', 'manifest.webmanifest')));
  // Stopped: every page is the Start screen (same address, so Start reloads into it). Files and the API still answer;
  // the Start button needs the API.
  mountSetupPreview(app);   // /setup/preview: the first-run setup page as a new user sees it; saves nothing
  app.get(/^(?!\/(?:api|static|export|setup)\/|\/manifest\.webmanifest$)/, (req, res, next) => {
    if (runnerRunning()) return next();
    res.set('Cache-Control', 'private, no-store, no-transform').send(startPage());
  });

  // Pages
  const OPEN = ['draft', 'held', 'failed', 'queued'];   // these live in the Queue; the rest in Sent
  app.get('/', (req, res) => res.send(layout('queue', queuePage({ open: Number(req.query.open) || 0 }), { full: true, script: SCRIPTS.queue })));
  app.get('/sent', (req, res) => res.send(layout('sent', sentPage({ q: String(req.query.q ?? ''), open: Number(req.query.open) || 0 }), { full: true, script: SCRIPTS.sent })));
  app.get('/sent/rows', (req, res) => res.type('application/json').send(sentPage({ q: String(req.query.q ?? ''), rowsOnly: true })));
  app.get('/boards', (_req, res) => res.send(layout('boards', boardsPage())));
  app.get('/dice', (_req, res) => res.redirect('/boards'));
  app.get('/settings', (_req, res) => res.send(layout('settings', settingsPage(), { script: SCRIPTS.settings })));
  app.get('/settings/recruiters', (_req, res) => res.send(recruiterList()));   // loaded when Recruiters is opened
  // Pages below a tab carry a Back button (backBar in ui.js): to the page you came from, else the natural parent.
  const back = (req, parent) => backBar(req.get('referer'), req.originalUrl, parent);
  app.get('/recruiter/:addr', (req, res) => {
    const addr = String(req.params.addr ?? '').toLowerCase();
    res.send(layout('settings', back(req, ['/settings', 'Settings']) + recruiterPage(addr), { script: SCRIPTS.settings }));
  });
  app.get('/scraped', (req, res) => res.send(layout('scraped', back(req, ['/settings', 'Settings']) + scrapedPage({ show: String(req.query.show ?? ''), day: String(req.query.day ?? 'today'), q: String(req.query.q ?? '').slice(0, 200), limit: Number(req.query.limit) || 0 }))));
  app.get('/logs', (req, res) => res.send(layout('logs', back(req, ['/settings', 'Settings']) + logsPage({ limit: Number(req.query.limit) || 0, level: String(req.query.level ?? '') }), { script: SCRIPTS.logs })));
  app.get('/logs/rows', (req, res) => res.type('application/json').send(logsPage({ limit: Number(req.query.limit) || 0, level: String(req.query.level ?? ''), rowsOnly: true })));
  app.get('/history', (req, res) => res.send(layout('history', back(req, ['/settings', 'Settings']) + historyPage({ limit: Number(req.query.limit) || 0 }))));
  app.get('/history/raw', (_req, res) => (existsSync(HISTORY_PATH) ? res.type('text/markdown').download(HISTORY_PATH, 'Sent_History.md') : res.status(404).end()));
  app.get('/search', (req, res) => res.send(layout('search', back(req, ['/', 'Queue']) + searchPage(req.query.q), { searchText: String(req.query.q ?? '') })));
  // Earlier addresses: Review and Manual are the Queue now (Manual opens the paste screen); Vendors and Status are Settings.
  app.get(['/review', '/manual'], (req, res) => res.redirect(req.query.open ? `/?open=${Number(req.query.open)}` : req.path === '/manual' ? '/?paste' : '/'));
  app.get(['/vendors', '/health'], (_req, res) => res.redirect('/settings'));
  app.get('/app/:id', (req, res) => {
    const a = getApp(req.params.id);
    if (!a) return res.status(404).send(layout('', notFound(`There is no email #${esc(req.params.id)}.`)));
    if (OPEN.includes(a.status)) return res.redirect(`/?open=${a.id}`);
    const q = String(req.query.q ?? '').slice(0, 200);
    res.send(layout('sent', back(req, [`/sent${q ? `?q=${encodeURIComponent(q)}` : ''}`, q ? 'Results' : 'Sent']) + emailView(a, getJob(a.job_id), { q, standalone: true })));
  });
  // The resume an email carried: the saved copy when there is one (see attachmentOf in ui.js).
  const attachment = (req, res) => {
    const a = getApp(req.params.id), att = a && attachmentOf(a);
    if (!att || att.state === 'missing') { res.status(404).send(layout('sent', notFound('That resume file is no longer on disk.'))); return null; }
    return { a, att };
  };
  app.get('/app/:id/attachment/file', (req, res) => { const r = attachment(req, res); if (r) res.download(r.att.path, basename(r.att.path)); });
  // Read it in the dashboard: .docx through mammoth (already used for matching), PDF straight in the browser.
  app.get('/app/:id/attachment', async (req, res) => {
    const r = attachment(req, res); if (!r) return;
    const { a, att } = r;
    if (/\.pdf$/i.test(att.path)) return res.type('application/pdf').set('Content-Disposition', `inline; filename="${basename(att.path).replace(/"/g, '')}"`).sendFile(att.path);
    if (!/\.docx$/i.test(att.path)) return res.redirect(`/app/${a.id}/attachment/file`);
    let html;
    try { html = (await mammoth.convertToHtml({ path: att.path })).value; }
    catch (e) { return res.send(layout('sent', notFound(`Could not read ${esc(basename(att.path))}: ${esc(e.message)}`))); }
    res.send(layout('sent', back(req, [`/app/${a.id}`, 'Email']) + resumePreview(a, att, html)));
  });

  // An email loaded beside a list: a draft or queued email in the Queue, a sent one in Sent (view=sent).
  app.get('/api/card/:id', (req, res) => {
    const a = getApp(req.params.id);
    if (!a) return res.json({ ok: false, html: notFound('This email no longer exists.') });
    const j = getJob(a.job_id);
    const html = ['draft', 'held', 'failed'].includes(a.status) ? draftView(a, j) : a.status === 'queued' && req.query.view !== 'sent' ? queuedView(a, j) : emailView(a, j);
    res.json({ ok: true, html });
  });
  // Where an email stands now: the Queue checks an email you just approved, so a hold or failure is shown, not missed.
  app.get('/api/status/:id', (req, res) => {
    const a = getApp(req.params.id);
    if (!a) return res.json({ ok: false, error: 'Not found' });
    const j = getJob(a.job_id);
    res.json({ ok: true, id: a.id, status: a.status, hold_kind: a.hold_kind, hold_reason: a.hold_reason, error: a.error, title: j?.title ?? '', to_email: a.to_email });
  });
  app.get('/api/resumes', (_req, res) => res.json({ resumes: listResumeFiles().map(r => ({ folder: r.folder, name: r.name })) }));

  const exportsSql = {
    'jobs.csv': `SELECT id, source, ref_id, title, location_listed, location_jd, posted_raw, recruiter_name, recruiter_email, company, status, status_reason, scraped_at, url FROM jobs ORDER BY id DESC`,
    'applications.csv': `SELECT a.id, a.job_id, j.source, j.title, a.location, a.to_email, j.recruiter_name, j.company, a.resume_folder, a.resume_path, a.match_score, a.match_method,
                                a.locked, a.status, a.hold_kind, a.hold_reason, a.created_at AS drafted_at, a.approved_at, a.queued_at, a.sent_at, a.error, a.subject, j.url
                         FROM applications a JOIN jobs j ON j.id = a.job_id ORDER BY a.id DESC`,
    'events.csv': `SELECT id, ts, level, type, job_id, message, data FROM events ORDER BY id DESC`,
    'locks.csv': `SELECT domain, local, resume_folder, reason, created_at, updated_at FROM vendor_locks ORDER BY domain, local`,
    'vendors.csv': `SELECT address, status, on_date, note, updated_at FROM vendor_status ORDER BY updated_at DESC`,
  };
  app.get('/export/:name', (req, res) => {
    const sql = exportsSql[req.params.name];
    if (!sql) return res.status(404).send('Not found');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="runner-${req.params.name}"`);
    const stmt = db.prepare(sql);
    const rows = stmt.all();
    res.send('﻿' + toCsv(rows, rows.length ? Object.keys(rows[0]) : typeof stmt.columns === 'function' ? stmt.columns().map(c => c.name) : []));
  });

  app.get('/api/fresh', (req, res) => res.json({ ok: true, items: freshItems(Number(req.query.after) || 0) }));
  app.get('/api/summary', (_req, res) => res.json({ pending: pendingCount(counts()), last_poll_at: getState('last_poll_at'), queue: queueStatus() }));

  // Actions
  // Boards links open in Firefox, not the default browser. Only a fixed board search can be opened (by its index).
  app.post('/api/open-board', ok(async req => {
    if (req.remote) throw new Error('Opens Firefox on the Mac only');
    const url = boardLink(Number(req.body?.i));
    if (!url) throw new Error('Unknown board search');
    if (process.platform !== 'darwin') throw new Error('Opening in Firefox needs macOS');
    try { await promisify(execFile)('open', ['-a', 'Firefox', url], { timeout: 10_000 }); }
    catch { throw new Error('Could not open Firefox. Is it installed in Applications?'); }
  }));
  // Refresh listings: checks nvoids and Dice together, so one button covers every source.
  app.post('/api/poll', ok(async () => {
    const [nvoids, dice] = await Promise.all([
      pollOnce({ force: true }),
      config.diceWatch ? pollDice({ force: true }) : Promise.resolve({ off: true }),
    ]);
    return { nvoids, dice };
  }));
  // Apply on Dice (Boards): open the job in Firefox, show the picked resume in Finder, mark applied / skip / undo.
  app.post('/api/dice/:id/:what', ok(async req => {
    const what = req.params.what;
    if (what === 'open' || what === 'resume') {
      if (req.remote) throw new Error(what === 'open' ? 'Opens Firefox on the Mac only' : 'Shows the file in Finder on the Mac only');
      return what === 'open' ? openDiceJob(req.params.id) : revealDiceResume(req.params.id);
    }
    if (!['applied', 'skip', 'undo'].includes(what)) throw new Error('Unknown action');
    markDice(req.params.id, what);
  }));
  app.post('/api/rematch-low/:id', ok(req => rematchLowMatch(req.params.id)));
  app.post('/api/apply-anyway/:id', ok(req => applyAnyway(req.params.id)));
  app.post('/api/manual', ok(req => addManualJob(req.body ?? {})));
  app.post('/api/manual/preview', ok(req => previewManualJob(req.body ?? {})));
  app.post('/api/approve/:id', ok(req => { approve(req.params.id, req.body ?? {}); }));
  app.post('/api/skip/:id', ok(req => { skip(req.params.id); }));
  app.post('/api/unskip/:id', ok(req => { unskip(req.params.id); }));
  app.post('/api/rematch/:id', ok(req => rematch(req.params.id)));
  app.post('/api/resume/:id', ok(req => { setResume(req.params.id, String(req.body?.resume_folder ?? '')); }));
  app.post('/api/rematch-all', ok(req => rematchAll(String(req.body?.source ?? ''))));
  // The top bar's Sync Resumes: what's in the resume folder now, then re-match every draft against it, plus
  // every Apply on Dice / Low resume fit posting (those never go through the Queue, so rematchAll alone never
  // reaches them — see resyncDiceMatches in dice.js).
  app.post('/api/sync-resumes', ok(async () => {
    const n = listResumeFiles().length;
    if (!n) return { resumes: 0 };
    return { resumes: n, ...rematchAll(), dice: await resyncDiceMatches() };
  }));
  app.post('/api/rematch-stop', ok(() => { stopRematch(); }));
  app.get('/api/rematch-progress', (_req, res) => res.json(rematchStatus()));
  app.post('/api/bulk', ok(async req => {
    const ids = (req.body?.ids ?? []).map(Number).filter(Boolean).slice(0, 500);
    const action = String(req.body?.action ?? '');
    if (action === 'rematch') return rematchSome(ids);   // runs in the background, so Stop works and the page stays usable
    let done = 0; const errors = [];
    for (const id of ids) {
      try { if (action === 'skip') skip(id); else throw new Error('Unknown action'); done++; }
      catch (e) { errors.push(`${id}: ${e.message}`); }
    }
    logEvent('info', 'bulk', null, `Bulk ${action}: ${done} of ${ids.length} done${errors.length ? `, ${errors.length} failed` : ''}`);
    return { done, errors };
  }));
  app.post('/api/stop/:id', ok(req => { stopQueued(req.params.id); }));
  app.post('/api/hold/:id', ok(req => { resolveHold(req.params.id, String(req.body?.decision ?? ''), req.body?.resume_folder ? String(req.body.resume_folder) : undefined); }));
  app.post('/api/locks', ok(req => { setLock(req.body ?? {}); }));
  app.post('/api/locks/:id/delete', ok(req => { removeLock(req.params.id); }));
  app.post('/api/vendor-status', ok(req => { setVendorStatus(req.body ?? {}); }));
  app.post('/api/told-location', ok(req => { setToldManually(req.body?.address, req.body?.place); }));
  app.post('/api/told-sweep', ok(() => { sweepNow(); }));
  app.post('/api/blacklist', ok(req => addBlacklist(req.body ?? {})));
  app.post('/api/blacklist/:id/delete', ok(req => { removeBlacklist(req.params.id); }));
  app.post('/api/dry-run', ok(req => { setDryRun(Boolean(req.body?.on)); }));
  app.post('/api/delivery-mode', ok(req => { setDeliveryMode(req.body?.on ? 'drafts' : 'send'); }));
  app.post('/api/pause-sending', ok(req => { setSendingPaused(Boolean(req.body?.on)); }));
  app.post('/api/runner', ok(req => { setRunner(Boolean(req.body?.on)); }));
  app.post('/api/pause-watcher', ok(req => {
    setState('watcher_paused', req.body?.on ? '1' : '0');
    if (!req.body?.on) setState('runner_started_day', today());
    logEvent('info', req.body?.on ? 'watcher_paused' : 'watcher_resumed', null, req.body?.on ? 'Watcher paused by you' : 'Watcher resumed');
  }));
  app.post('/api/cc', ok(req => setCcEmails(String(req.body?.emails ?? ''))));
  app.post('/api/update-check', ok(() => checkForUpdate()));
  app.post('/api/update', ok(() => applyUpdate()));
  app.post('/api/lanes', ok(req => saveLane(req.body?.id, req.body?.phrases)));
  app.post('/api/verify-email', ok(async () => { const r = await verifyEmail(); if (!r.ok) throw new Error(r.error); }));
  app.post('/api/test-send', ok(async req => {
    const resumes = listResumeFiles();
    const requested = String(req.body?.folder ?? resumes[0]?.folder ?? '');
    const file = resumes.find(f => f.folder === requested || f.name === requested);
    if (!file) throw new Error(`Resume “${requested}” not found`);
    await sendTestToSelf(file.path);
    logEvent('info', 'test_send', null, `Test email sent to ${config.gmailUser} with resume ${file.name}`);
  }));

  // Anything else: the themed "not found" page; plain 404s for API calls and static files.
  app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ ok: false, error: 'Not found' });
    if (req.path.startsWith('/static/')) return res.status(404).end();
    res.status(404).send(layout('', notFound(`There is no page at ${esc(req.path)}.`)));
  });

  return new Promise(resolve => {
    const server = app.listen(config.port, '127.0.0.1', () => {
      logEvent('info', 'dashboard', null, `Dashboard on http://127.0.0.1:${config.port}`);
      if (config.publicHost) {
        const missing = remoteProblems();
        logEvent(missing.length ? 'error' : 'info', 'remote', null, missing.length ? `Remote access stays shut until .env has: ${missing.join(', ')}` : `Remote access at https://${config.publicHost} for ${config.allowedEmails.join(', ')}`);
      }
      resolve(server);
    });
  });
}
