// First-run setup: a page at http://127.0.0.1:PORT/setup that asks for your details, your email login (an app password),
// resume folder and email wording, then writes the login to .env, the rest to the database, and templates/email.txt.
// Shown when there is no email login or no name to sign with.
//
// Nothing here may import Runner's config or database up front: they read .env when they load (src/core/config.js), so
// Save imports them once it has written .env, and src/index.js starts Runner after that.
//
// Security: this page handles a password. It listens on 127.0.0.1 only, answers only to a localhost Host header,
// and every POST needs the X-Runner header and a same-origin Origin, as the dashboard does (src/web/local-only.js).
// Nothing it receives is logged.
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import nodemailer from 'nodemailer';
import { appPassword, LOGIN_NAMES, loginFrom, readEnv, setEnvLines } from '../core/env-file.js';
import { mailServers, PROVIDERS } from '../core/mail-providers.js';
import { ENV_PATH, EXAMPLE_TEMPLATE, expandHome, resumeFolder, ROOT, TEMPLATE } from '../core/paths.js';
import { SETTINGS, settingsFromEnv, settingsFromState } from '../core/setting-defs.js';
import { CSP } from '../web/document.js';
import { localHosts, refusal } from '../web/local-only.js';
import { setupPage } from './page.js';

const EXAMPLE_ENV = join(ROOT, 'env.example');
const SAMPLE_ADDRESS = /^you@(gmail|example)\.com$/;   // env.example's, now and before

// Settings already chosen: those in the database, then those in an older .env. The database is only read.
function chosenSettings(env) {
  const path = join(process.env.DATA_DIR || env.DATA_DIR || join(ROOT, 'data'), 'runner.db');
  let saved = {};
  if (existsSync(path)) {
    let db;
    try { db = new DatabaseSync(path, { readOnly: true }); saved = settingsFromState(db.prepare(`SELECT key, value FROM state`).all()); }
    catch { /* a database from before this table */ } finally { db?.close(); }
  }
  return { ...settingsFromEnv(env), ...saved };
}

export function needsSetup() {
  const env = { ...readEnv(ENV_PATH), ...pick(process.env, LOGIN_NAMES) };
  const { user, password } = loginFrom(env);
  if (!user || SAMPLE_ADDRESS.test(user) || !password) return true;
  return !chosenSettings({ ...env, ...process.env }).senderName;
}
function pick(obj, keys) { const o = {}; for (const k of keys) if (obj[k]) o[k] = obj[k]; return o; }

function resumeFiles(dir) {
  if (!expandHome(dir)) throw new Error('Enter the folder your resumes are in');
  return resumeFolder(dir).files.sort();
}

async function testLogin(req, res) {
  const user = String(req.body?.user ?? '').trim(), pass = appPassword(req.body?.pass);
  if (!user || !pass) return res.json({ ok: false, error: 'Enter your email address and app password' });
  const { smtp, name } = mailServers({ MAIL_PROVIDER: req.body?.provider, SMTP_HOST: req.body?.smtpHost, SMTP_PORT: req.body?.smtpPort });
  if (!smtp.host) return res.json({ ok: false, error: 'Enter your SMTP server' });
  try { await nodemailer.createTransport({ host: smtp.host, port: smtp.port, secure: smtp.secure, auth: { user, pass }, connectionTimeout: 15_000 }).verify(); res.json({ ok: true }); }
  catch (e) { res.json({ ok: false, error: /535|Username and Password not accepted|authentication failed|invalid credentials/i.test(e.message) ? `${name} refused that address and app password` : e.message }); }
}
function checkResumes(req, res) {
  try { res.json({ ok: true, files: resumeFiles(req.body?.dir) }); } catch (e) { res.json({ ok: false, error: e.message }); }
}
// What the form must hold before anything is written: { error } or { values, tpl }.
function check(b = {}) {
  const text = (k) => String(b[k] ?? '').trim();
  const address = text('MAIL_USER'), pass = appPassword(b.MAIL_APP_PASSWORD);
  const problems = [];
  if (!text('SENDER_NAME')) problems.push('your name');
  const provider = PROVIDERS[text('MAIL_PROVIDER')] ? text('MAIL_PROVIDER') : 'gmail';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) problems.push('your email address');
  if (pass.length < (provider === 'gmail' ? 16 : 8)) problems.push('the app password');
  if (provider === 'custom' && !text('SMTP_HOST')) problems.push('your SMTP server');
  let files = [];
  try { files = resumeFiles(b.RESUMES_DIR); } catch (e) { problems.push(e.message.toLowerCase()); }
  if (!files.length && !problems.some(p => /folder/.test(p))) problems.push('at least one .docx or .pdf resume in the folder');
  const tpl = String(b.template ?? '').replace(/\r/g, '');
  if (!/\n---\n/.test(tpl)) problems.push('an email with a subject line, then ---, then the body');
  if (problems.length) return { error: `Still needed: ${problems.join(', ')}.` };
  return {
    tpl,
    values: {
      SENDER_NAME: text('SENDER_NAME'), SENDER_PRONOUNS: text('SENDER_PRONOUNS'), SENDER_PHONE: text('SENDER_PHONE'), SENDER_EMAIL: text('SENDER_EMAIL') || address,
      SENDER_YEARS: text('SENDER_YEARS') || '10+', SENDER_SIGNATURE: text('SENDER_SIGNATURE'),
      MAIL_PROVIDER: provider, MAIL_USER: address, MAIL_APP_PASSWORD: pass, RESUMES_DIR: expandHome(b.RESUMES_DIR),
      DELIVERY_MODE: text('DELIVERY_MODE') === 'drafts' ? 'drafts' : 'send',
      ...(provider === 'custom' ? { SMTP_HOST: text('SMTP_HOST'), SMTP_PORT: text('SMTP_PORT') || '465', IMAP_HOST: text('IMAP_HOST') } : {}),
    },
  };
}

// The same page inside a running Runner, for seeing what a new user gets: /setup/preview. Blank fields, the generic
// template, working Test Login and Check Folder, and a Save that only checks. Mounted by src/web/server.js behind its guard.
export function mountSetupPreview(app) {
  const base = '/setup/preview';
  app.get(base, (_req, res) => res.set('Cache-Control', 'no-store')
    .send(setupPage({ SENDER_YEARS: '10+' }, readFileSync(EXAMPLE_TEMPLATE, 'utf8'), { base, preview: true })));
  app.post(`${base}/test-login`, testLogin);
  app.post(`${base}/check-resumes`, checkResumes);
  app.post(`${base}/save`, (req, res) => { const v = check(req.body); res.json(v.error ? { ok: false, error: v.error } : { ok: true, preview: true }); });
}

// Serve the setup page until it is saved; resolves once .env is written and the server has closed.
export function runSetup() {
  const port = Number(process.env.PORT || readEnv(ENV_PATH).PORT || 7892);
  const local = localHosts(port);
  const env = readEnv(ENV_PATH);
  const existing = { MAIL_USER: loginFrom(env).user, DELIVERY_MODE: env.DELIVERY_MODE };
  if (SAMPLE_ADDRESS.test(existing.MAIL_USER)) existing.MAIL_USER = '';
  for (const [key, value] of Object.entries(chosenSettings(env))) existing[SETTINGS[key].env] = value;
  const template = readFileSync(existsSync(TEMPLATE) ? TEMPLATE : EXAMPLE_TEMPLATE, 'utf8');

  return new Promise((done) => {
    const app = express();
    app.disable('x-powered-by');
    app.use((req, res, next) => {
      const refused = refusal(req, local);
      if (refused === 'host') return res.status(403).type('text/plain').send('Setup only works on this Mac');
      if (refused) return res.status(403).json({ ok: false, error: 'Refused' });
      res.setHeader('Content-Security-Policy', CSP);
      res.setHeader('Cache-Control', 'no-store');
      next();
    });
    app.use(express.json({ limit: '100kb' }));
    app.use('/static', express.static(join(ROOT, 'public'), { index: false }));
    app.get('/setup', (_req, res) => res.send(setupPage(existing, template)));
    app.post('/setup/test-login', testLogin);
    app.post('/setup/check-resumes', checkResumes);

    let server;
    app.post('/setup/save', async (req, res) => {
      const v = check(req.body);
      if (v.error) return res.json({ ok: false, error: v.error });
      const { values, tpl } = v;
      const { MAIL_USER, MAIL_APP_PASSWORD, ...settings } = values;
      try {
        const base = readFileSync(existsSync(ENV_PATH) ? ENV_PATH : EXAMPLE_ENV, 'utf8');
        writeFileSync(ENV_PATH, setEnvLines(base, { MAIL_USER, MAIL_APP_PASSWORD }), { mode: 0o600 });
        chmodSync(ENV_PATH, 0o600);
        writeFileSync(TEMPLATE, tpl.replace(/\n*$/, '\n'));
        const { saveSetup } = await import('../core/settings.js');
        saveSetup(settings, { user: MAIL_USER, password: MAIL_APP_PASSWORD });
      } catch (e) { return res.json({ ok: false, error: `Could not save: ${e.message}` }); }

      res.json({ ok: true });
      console.log('Setup saved. Starting Runner…');
      server.close(() => done());
      server.closeAllConnections?.();
    });
    app.use((_req, res) => res.redirect('/setup'));

    server = app.listen(port, '127.0.0.1', () => {
      console.log(`\n  Runner needs setting up. Open http://127.0.0.1:${port}/setup\n`);
    });
  });
}
