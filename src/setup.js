// First-run setup: a page at http://127.0.0.1:PORT/setup that asks for your details, your email login (an app password),
// resume folder and email wording, then writes .env and templates/email.txt. Shown when .env has no email login.
//
// This file must not import Runner's own modules: they read .env when they load (src/config.js), so src/index.js
// imports them only after setup has written it.
//
// Security: this page handles a password. It listens on 127.0.0.1 only, answers only to a localhost Host header,
// refuses anything that came through Cloudflare (the tunnel), and every POST needs the X-Runner header and a
// same-origin Origin, as the dashboard does (src/server.js). Nothing it receives is logged.
import express from 'express';
import nodemailer from 'nodemailer';
import { existsSync, readFileSync, writeFileSync, readdirSync, statSync, chmodSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { setupRemote, TOKEN_PERMISSIONS } from './remote-setup.js';
import { PROVIDERS, mailServers } from './mailproviders.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_PATH = join(ROOT, '.env');
const EXAMPLE_ENV = join(ROOT, 'env.example');
const TEMPLATE = join(ROOT, 'templates', 'email.txt');
const TUNNEL_TOKEN = join(ROOT, '.tunnel-token');
const EXAMPLE_TEMPLATE = join(ROOT, 'templates', 'email.example.txt');

const readEnv = (path) => { try { return parseEnv(readFileSync(path, 'utf8')); } catch { return {}; } };

export function needsSetup() {
  const env = { ...readEnv(ENV_PATH), ...pick(process.env, ['MAIL_USER', 'MAIL_APP_PASSWORD', 'GMAIL_USER', 'GMAIL_APP_PASSWORD']) };
  const user = env.MAIL_USER || (env.GMAIL_USER !== 'you@gmail.com' && env.GMAIL_USER);   // GMAIL_*: older installs
  return !(user && (env.MAIL_APP_PASSWORD || env.GMAIL_APP_PASSWORD));
}
function pick(obj, keys) { const o = {}; for (const k of keys) if (obj[k]) o[k] = obj[k]; return o; }

const expandHome = (p) => String(p ?? '').trim().replace(/^~(?=$|\/)/, homedir());
const appPassword = (p) => String(p ?? '').replace(/\s+/g, '');   // Google shows it as four groups of four

// .env values: plain when safe, otherwise quoted. Node's .env reader has no escapes except \n inside double quotes, so
// pick a quote the value doesn't contain: '…', then "…", then `…`. Line breaks need double quotes (written as \n).
export function envValue(v) {
  const s = String(v ?? '').replace(/\r/g, '');
  if (/^[^\s"'#\\`]*$/.test(s)) return s;
  if (s.includes('\n')) return `"${s.replace(/"/g, '\u201d').replace(/\n/g, '\\n')}"`;
  for (const q of ["'", '"', '`']) if (!s.includes(q)) return `${q}${s}${q}`;
  return `'${s.replace(/'/g, '\u2019')}'`;   // all three quote marks in one value: the apostrophe becomes ’
}
// Set KEY=value lines in an .env text: replace the first active line for each key, or append the ones it lacks.
export function setEnvLines(text, values) {
  const lines = text.split('\n');
  const missing = new Set(Object.keys(values));
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Z0-9_]+)=/.exec(lines[i]);
    if (m && missing.has(m[1])) {
      const old = lines[i].slice(m[0].length);
      lines[i] = `${m[1]}=${envValue(values[m[1]])}`;
      // The old value was a quoted value spread over several lines: drop its continuation lines too.
      if (/^"/.test(old) && !/^"(?:[^"\\]|\\.)*"/.test(old)) {
        let j = i + 1;
        while (j < lines.length && !/(^|[^\\])"\s*$/.test(lines[j])) j++;
        lines.splice(i + 1, Math.min(j, lines.length - 1) - i);
      }
      missing.delete(m[1]);
    }
  }
  for (const k of missing) lines.push(`${k}=${envValue(values[k])}`);
  return lines.join('\n').replace(/\n*$/, '\n');
}

function resumeFiles(dir) {
  const d = expandHome(dir);
  if (!d) throw new Error('Enter the folder your resumes are in');
  if (!existsSync(d) || !statSync(d).isDirectory()) throw new Error(`No folder at ${d}`);
  return readdirSync(d).filter(f => /\.(docx|pdf)$/i.test(f) && !f.startsWith('~$')).sort();
}

const LOCAL = (port) => new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function page(env, template, { base = '/setup', preview = false } = {}) {
  const v = (k, d = '') => esc(env[k] ?? d);
  const field = (id, label, input, hint = '') => `<label class="sf" for="${id}"><span>${label}</span>${input}${hint ? `<small>${hint}</small>` : ''}</label>`;
  return `<!doctype html>
<html lang="en" data-theme="dunes">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>Set up Runner</title>
<link rel="stylesheet" href="/static/runner.css">
<link rel="icon" type="image/svg+xml" href="/static/favicon.svg">
</head>
<body data-page="setup">
<main class="setup">
 ${preview ? '<p class="spreview" role="note">Preview: this is what a new user sees. Test Login and Check Folder work; nothing you enter is saved.</p>' : ''}
 <header class="setup-head">
  <h1 class="ptitle">Set up Runner</h1>
  <p class="lede">Runner finds AI/ML roles and emails the recruiters with your best-matching resume. A few details, once; everything stays in <code>.env</code> on this Mac.</p>
 </header>
 <form id="setup" novalidate data-base="${base}"${preview ? ' data-preview' : ''}>
  <section class="card sc">
   <h2>You</h2>
   ${field('SENDER_NAME', 'Full name', `<input id="SENDER_NAME" name="SENDER_NAME" type="text" autocomplete="name" required value="${v('SENDER_NAME')}">`, 'Signs every email.')}
   ${field('SENDER_PHONE', 'Phone', `<input id="SENDER_PHONE" name="SENDER_PHONE" type="text" autocomplete="tel" value="${v('SENDER_PHONE')}">`)}
   ${field('SENDER_EMAIL', 'Email in your signature', `<input id="SENDER_EMAIL" name="SENDER_EMAIL" type="email" autocomplete="email" value="${v('SENDER_EMAIL')}">`, 'Leave empty to use the address you send from.')}
   ${field('SENDER_YEARS', 'Years of experience', `<input id="SENDER_YEARS" name="SENDER_YEARS" type="text" value="${v('SENDER_YEARS', '10+')}">`, 'Fills “I bring 10+ years of…”.')}
   ${field('SENDER_SIGNATURE', 'Extra signature line', `<input id="SENDER_SIGNATURE" name="SENDER_SIGNATURE" type="text" value="${v('SENDER_SIGNATURE')}">`, 'Optional, for example your title.')}
  </section>
  <section class="card sc">
   <h2>Email</h2>
   ${field('MAIL_PROVIDER', 'Provider', `<select id="MAIL_PROVIDER" name="MAIL_PROVIDER">${Object.entries(PROVIDERS).map(([id, p]) => `<option value="${id}" data-help="${esc(p.appPasswords)}"${(env.MAIL_PROVIDER || 'gmail') === id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`, 'Outlook.com and Hotmail can’t be used: Microsoft no longer lets apps sign in with a password.')}
   <div class="scustom" id="custom-smtp"${(env.MAIL_PROVIDER || 'gmail') === 'custom' ? '' : ' hidden'}>
    ${field('SMTP_HOST', 'SMTP server', `<input id="SMTP_HOST" name="SMTP_HOST" type="text" placeholder="smtp.example.com" value="${v('SMTP_HOST')}">`)}
    ${field('SMTP_PORT', 'SMTP port', `<input id="SMTP_PORT" name="SMTP_PORT" type="number" placeholder="465" value="${v('SMTP_PORT')}">`, '465 (SSL) or 587 (STARTTLS).')}
    ${field('IMAP_HOST', 'IMAP server', `<input id="IMAP_HOST" name="IMAP_HOST" type="text" placeholder="imap.example.com" value="${v('IMAP_HOST')}">`, 'Only needed for Drafts mode.')}
   </div>
   ${field('MAIL_USER', 'Email address', `<input id="MAIL_USER" name="MAIL_USER" type="email" autocomplete="username" required value="${v('MAIL_USER')}">`)}
   ${field('MAIL_APP_PASSWORD', 'App password', `<input id="MAIL_APP_PASSWORD" name="MAIL_APP_PASSWORD" type="password" autocomplete="off" spellcheck="false" required>`,
     'Not your normal password: a password made for one app. Turn on two-step sign-in, then create one <a id="app-pw-link" href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer">in your account’s security settings</a> and paste it here.')}
   ${field('DELIVERY_MODE', 'When you approve an email', `<select id="DELIVERY_MODE" name="DELIVERY_MODE"><option value="send">Send it</option><option value="drafts"${env.DELIVERY_MODE === 'drafts' ? ' selected' : ''}>Save it to my Drafts; I’ll send it</option></select>`, 'You can change this any time in Settings.')}
   <div class="sact"><button type="button" class="small" id="test-gmail">Test Login</button><span id="gmail-msg" class="smsg" role="status"></span></div>
  </section>
  <section class="card sc">
   <h2>Resumes</h2>
   ${field('RESUMES_DIR', 'Resume folder', `<input id="RESUMES_DIR" name="RESUMES_DIR" type="text" required placeholder="~/Desktop/Resumes" value="${v('RESUMES_DIR')}">`, 'Every .docx or .pdf directly in it is one resume. Runner picks the best one for each job.')}
   <div class="sact"><button type="button" class="small" id="check-resumes">Check Folder</button><span id="resume-msg" class="smsg" role="status"></span></div>
  </section>
  <section class="card sc">
   <h2>Your email</h2>
   <p class="shint">What recruiters receive. The first line is the subject, then <code>---</code>, then the body. Words in braces are filled in for each job: <code>{greeting}</code>, <code>{a_title}</code>, <code>{experience_line}</code>, <code>{signature_block}</code>…</p>
   <textarea id="template" name="template" rows="14" spellcheck="true">${esc(template)}</textarea>
  </section>
  <section class="card sc">
   <h2>Remote access <span class="sopt">Optional</span></h2>
   <p class="shint">Open Runner from your phone or anywhere, at an address on your own domain, locked to your email. Needs a domain on Cloudflare (free plan) and an API token from <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener noreferrer">dash.cloudflare.com/profile/api-tokens</a> with these permissions. It’s used once and not saved.</p>
   <ul class="sperm">${TOKEN_PERMISSIONS.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
   ${field('REMOTE_HOST', 'Address', `<input id="REMOTE_HOST" type="text" placeholder="runner.yourdomain.com" autocapitalize="off" spellcheck="false">`)}
   ${field('REMOTE_EMAIL', 'Who may sign in', `<input id="REMOTE_EMAIL" type="email" placeholder="Your email address unless you change it">`, 'They get a one-time code by email. No one else can open it.')}
   ${field('CF_TOKEN', 'Cloudflare API token', `<input id="CF_TOKEN" type="password" autocomplete="off" spellcheck="false">`)}
   <div class="sact"><button type="button" class="small" id="setup-remote"${preview ? ' disabled title="Preview: creates nothing"' : ''}>Set Up Remote Access</button><span id="remote-msg" class="smsg" role="status">${preview ? 'Preview: this button creates real Cloudflare settings, so it’s off here.' : ''}</span></div>
  </section>
  <div class="sfoot">
   <p class="shint">Runner starts in <b>Dry run</b>: it does everything except send, until you turn Dry run off.</p>
   <span id="save-msg" class="smsg bad" role="alert"></span>
   <button type="submit" class="primary" id="save">Save and Start</button>
  </div>
 </form>
</main>
<script src="${base}/page.js"></script>
</body>
</html>`;
}

// The page's script. Plain functions; sent as a file so the CSP allows no inline script at all.
function pageScript() {
  try { if (localStorage.getItem('rv-theme') === 'light') delete document.documentElement.dataset.theme; } catch { /* storage blocked */ }
  const $ = (id) => document.getElementById(id);
  const base = $('setup').dataset.base, preview = 'preview' in $('setup').dataset;
  const post = async (url, data) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Runner': '1' }, body: JSON.stringify(data) });
    return r.json();
  };
  const say = (el, text, bad) => { el.textContent = text; el.classList.toggle('bad', Boolean(bad)); el.classList.toggle('ok', !bad && Boolean(text)); };
  // Inline checks: a field says what's wrong as soon as you leave it, and clears as soon as it's right.
  const rules = {
    SENDER_NAME: (v) => v.trim() ? '' : 'Enter your name.',
    MAIL_USER: (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim()) ? '' : 'Enter a full email address, like you@gmail.com.',
    MAIL_APP_PASSWORD: (v) => { const n = v.replace(/\s+/g, '').length; return $('MAIL_PROVIDER').value === 'gmail' ? (n === 16 ? '' : 'Gmail app passwords are 16 letters (spaces don’t matter).') : (n >= 8 ? '' : 'Paste the app password your provider made.'); },
    SENDER_EMAIL: (v) => !v.trim() || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim()) ? '' : 'That doesn’t look like an email address.',
    template: (v) => /\n---\n/.test(v.replace(/\r/g, '')) ? '' : 'Put the subject on the first line, then a line with just ---, then the body.',
  };
  const shown = new Set();
  const errFor = (el) => {
    let m = el.parentElement.querySelector('.ferr');
    if (!m) { m = document.createElement('small'); m.className = 'ferr'; m.id = `err-${el.id}`; m.setAttribute('aria-live', 'polite'); el.insertAdjacentElement('afterend', m); el.setAttribute('aria-describedby', m.id); }
    return m;
  };
  const mark = (el, msg) => { errFor(el).textContent = msg; el.toggleAttribute('aria-invalid', Boolean(msg)); if (!msg) el.removeAttribute('aria-invalid'); };
  const validate = (el) => { const rule = rules[el.id]; if (rule) { mark(el, rule(el.value)); return !rule(el.value); } return true; };
  for (const id of Object.keys(rules)) {
    const el = $(id);
    el.addEventListener('blur', () => { if (el.value || shown.has(id)) { shown.add(id); validate(el); } });
    el.addEventListener('input', () => { if (shown.has(id)) validate(el); });
  }
  // The folder is checked for real (does it exist, are there resumes) when you leave the field.
  $('RESUMES_DIR').addEventListener('blur', () => { if ($('RESUMES_DIR').value.trim()) $('check-resumes').click(); });

  const providerChanged = () => {
    const opt = $('MAIL_PROVIDER').selectedOptions[0];
    $('custom-smtp').hidden = opt.value !== 'custom';
    $('app-pw-link').hidden = !opt.dataset.help;
    if (opt.dataset.help) $('app-pw-link').href = opt.dataset.help;
  };
  $('MAIL_PROVIDER').addEventListener('change', providerChanged); providerChanged();
  $('test-gmail').addEventListener('click', async (e) => {
    e.target.disabled = true; say($('gmail-msg'), 'Signing in…');
    const j = await post(`${base}/test-gmail`, { user: $('MAIL_USER').value, pass: $('MAIL_APP_PASSWORD').value, provider: $('MAIL_PROVIDER').value, smtpHost: $('SMTP_HOST').value, smtpPort: $('SMTP_PORT').value })
      .catch(() => ({ ok: false, error: 'Runner is not answering' }));
    say($('gmail-msg'), j.ok ? 'Signed in. Sending works.' : j.error, !j.ok); e.target.disabled = false;
  });
  $('check-resumes').addEventListener('click', async (e) => {
    e.target.disabled = true;
    const j = await post(`${base}/check-resumes`, { dir: $('RESUMES_DIR').value }).catch(() => ({ ok: false, error: 'Runner is not answering' }));
    say($('resume-msg'), j.ok ? (j.files.length ? `${j.files.length} found: ${j.files.join(', ')}` : 'No .docx or .pdf files in that folder') : j.error, !j.ok || !j.files.length); e.target.disabled = false;
  });
  $('setup-remote').addEventListener('click', async (e) => {
    e.target.disabled = true; say($('remote-msg'), 'Setting up on Cloudflare…');
    const j = await post(`${base}/remote`, { hostname: $('REMOTE_HOST').value, email: $('REMOTE_EMAIL').value || $('MAIL_USER').value, token: $('CF_TOKEN').value })
      .catch(() => ({ ok: false, error: 'Runner is not answering' }));
    $('CF_TOKEN').value = '';
    say($('remote-msg'), j.ok ? `Done: https://${j.host}, signed in by ${j.email}. It goes live when you save and then run tools/runner-service.sh install (after brew install cloudflared).` : j.error, !j.ok);
    e.target.disabled = false;
  });

  $('setup').addEventListener('submit', async (e) => {
    e.preventDefault();
    const bad = Object.keys(rules).map($).filter(el => { shown.add(el.id); return !validate(el); });
    if (bad.length) { bad[0].focus(); return; }
    const form = Object.fromEntries(new FormData($('setup')));
    $('save').disabled = true; say($('save-msg'), '');
    const j = await post(`${base}/save`, form).catch(() => ({ ok: false, error: 'Runner is not answering' }));
    if (!j.ok) { say($('save-msg'), j.error, true); $('save').disabled = false; return; }
    if (preview) { say($('save-msg'), 'Everything checks out. A new user would now land on the Start screen. (Preview: nothing saved.)'); $('save').disabled = false; return; }
    $('save').textContent = 'Starting…';
    // Setup closes and Runner opens on the same address: wait for the dashboard, then go to it.
    for (let i = 0; i < 120; i++) {
      await new Promise(r => setTimeout(r, 500));
      try { const r = await fetch('/', { cache: 'no-store' }); if (r.ok && !(await r.text()).includes('data-page="setup"')) { location.href = '/'; return; } } catch { /* restarting */ }
    }
    say($('save-msg'), 'Saved, but Runner did not start. Check the Terminal (or tools/runner-service.sh logs).', true);
  });
}

async function testGmail(req, res) {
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
  const gmail = text('MAIL_USER'), pass = appPassword(b.MAIL_APP_PASSWORD);
  const problems = [];
  if (!text('SENDER_NAME')) problems.push('your name');
  const provider = PROVIDERS[text('MAIL_PROVIDER')] ? text('MAIL_PROVIDER') : 'gmail';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(gmail)) problems.push('your email address');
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
      SENDER_NAME: text('SENDER_NAME'), SENDER_PHONE: text('SENDER_PHONE'), SENDER_EMAIL: text('SENDER_EMAIL') || gmail,
      SENDER_YEARS: text('SENDER_YEARS') || '10+', SENDER_SIGNATURE: text('SENDER_SIGNATURE'),
      MAIL_PROVIDER: provider, MAIL_USER: gmail, MAIL_APP_PASSWORD: pass, RESUMES_DIR: expandHome(b.RESUMES_DIR),
      DELIVERY_MODE: text('DELIVERY_MODE') === 'drafts' ? 'drafts' : 'send',
      ...(provider === 'custom' ? { SMTP_HOST: text('SMTP_HOST'), SMTP_PORT: text('SMTP_PORT') || '465', IMAP_HOST: text('IMAP_HOST') } : {}),
    },
  };
}

// The same page inside a running Runner, for seeing what a new user gets: /setup/preview. Blank fields, the generic
// template, working Test Login and Check Folder, and a Save that only checks. Mounted by src/server.js behind its guard
// (so remotely it's behind Cloudflare Access like everything else).
export function mountSetupPreview(app) {
  const base = '/setup/preview';
  app.get(`${base}/page.js`, (_req, res) => res.type('text/javascript').send(`(${pageScript})();`));
  app.get(base, (_req, res) => res.set('Cache-Control', 'no-store').send(page({ SENDER_YEARS: '10+' }, readFileSync(EXAMPLE_TEMPLATE, 'utf8'), { base, preview: true })));
  app.post(`${base}/test-gmail`, testGmail);
  app.post(`${base}/check-resumes`, checkResumes);
  app.post(`${base}/remote`, (_req, res) => res.json({ ok: false, error: 'Preview: nothing is created on Cloudflare.' }));
  app.post(`${base}/save`, (req, res) => { const v = check(req.body); res.json(v.error ? { ok: false, error: v.error } : { ok: true, preview: true }); });
}

export function runSetup() {
  const port = Number(process.env.PORT || readEnv(ENV_PATH).PORT || 7892);
  const local = LOCAL(port);
  const existing = { ...readEnv(EXAMPLE_ENV), ...readEnv(ENV_PATH) };
  existing.MAIL_USER ||= existing.GMAIL_USER;   // older installs
  for (const k of ['MAIL_USER', 'SENDER_NAME', 'RESUMES_DIR']) if (/^(you@gmail\.com|you@example\.com|Your Name|C:\\Resumes)$/.test(existing[k] ?? '')) existing[k] = '';   // example placeholders
  const template = readFileSync(existsSync(TEMPLATE) ? TEMPLATE : EXAMPLE_TEMPLATE, 'utf8');

  return new Promise((done) => {
    const app = express();
    app.disable('x-powered-by');
    app.use((req, res, next) => {
      const cf = ['cf-ray', 'cf-connecting-ip', 'cf-access-jwt-assertion'].some(h => req.headers[h] !== undefined);
      if (cf || !local.has(String(req.headers.host ?? '').toLowerCase())) return res.status(403).type('text/plain').send('Setup only works on this Mac');
      if (req.method === 'POST') {
        const origin = String(req.headers.origin ?? '').toLowerCase().replace(/^https?:\/\//, '');
        if (req.headers['x-runner'] !== '1' || (origin && !local.has(origin))) return res.status(403).json({ ok: false, error: 'Refused' });
      }
      res.setHeader('Content-Security-Policy', CSP);
      res.setHeader('Cache-Control', 'no-store');
      next();
    });
    app.use(express.json({ limit: '100kb' }));
    app.use('/static', express.static(join(ROOT, 'public'), { index: false }));
    app.get('/setup/page.js', (_req, res) => res.type('text/javascript').send(`(${pageScript})();`));
    app.get('/setup', (_req, res) => res.send(page(existing, template)));

    app.post('/setup/test-gmail', testGmail);
    app.post('/setup/check-resumes', checkResumes);
    // Remote access: done on Cloudflare right away (so the page can say whether it worked), written on save.
    let remote = null;
    app.post('/setup/remote', async (req, res) => {
      try {
        remote = await setupRemote({ token: req.body?.token, hostname: req.body?.hostname, email: req.body?.email, port });
        res.json({ ok: true, host: remote.host, email: remote.email });
      } catch (e) { res.json({ ok: false, error: e.message }); }
    });

    let server;
    app.post('/setup/save', (req, res) => {
      const v = check(req.body);
      if (v.error) return res.json({ ok: false, error: v.error });
      const { values, tpl } = v;
      if (!existsSync(ENV_PATH)) values.DRY_RUN = 'true';
      if (remote) Object.assign(values, { PUBLIC_HOST: remote.host, CF_ACCESS_TEAM: remote.team, CF_ACCESS_AUD: remote.aud, ALLOWED_EMAILS: remote.email });   // first setup: nothing really goes out until you say so
      try {
        const base = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, 'utf8') : readFileSync(EXAMPLE_ENV, 'utf8');
        writeFileSync(ENV_PATH, setEnvLines(base, values), { mode: 0o600 });
        chmodSync(ENV_PATH, 0o600);
        writeFileSync(TEMPLATE, tpl.replace(/\n*$/, '\n'));
        if (remote) { writeFileSync(TUNNEL_TOKEN, remote.tunnelToken, { mode: 0o600 }); chmodSync(TUNNEL_TOKEN, 0o600); }
      } catch (e) { return res.json({ ok: false, error: `Could not save: ${e.message}` }); }

      // Runner's modules read the new .env when they load (src/config.js), right after this; variables already set in
      // the environment (PORT=… npm start) keep winning, as they always do.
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
