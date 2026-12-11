// First-run setup (src/setup/page.js): inline checks as you leave each field, Test Login, Check Folder, and Save.
// After saving, setup closes and Runner opens on the same address; this page waits for it and then goes there.
// The same page runs as a preview inside Runner (/setup/preview), where Save only checks.
import { post } from '../core/api.js';

const $ = (id) => document.getElementById(id);
const form = $('setup');
const base = form.dataset.base;
const preview = 'preview' in form.dataset;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function say(outlet, text, bad = false) {
  outlet.textContent = text;
  outlet.classList.toggle('text-bad', Boolean(bad && text));
  outlet.classList.toggle('text-ok', Boolean(!bad && text));
}

// ── Inline checks ───────────────────────────────────────────────────────────
// A field says what's wrong once you leave it, and clears as soon as it's right.
const rules = {
  SENDER_NAME: (v) => (v.trim() ? '' : 'Enter your name.'),
  MAIL_USER: (v) => (EMAIL.test(v.trim()) ? '' : 'Enter a full email address, like you@gmail.com.'),
  MAIL_APP_PASSWORD: (v) => {
    const length = v.replace(/\s+/g, '').length;
    if ($('MAIL_PROVIDER').value === 'gmail') return length === 16 ? '' : 'Gmail app passwords are 16 letters (spaces don’t matter).';
    return length >= 8 ? '' : 'Paste the app password your provider made.';
  },
  SENDER_EMAIL: (v) => (!v.trim() || EMAIL.test(v.trim()) ? '' : 'That doesn’t look like an email address.'),
  template: (v) => (/\n---\n/.test(v.replace(/\r/g, '')) ? '' : 'Put the subject on the first line, then a line with just ---, then the body.'),
};

function errorOutlet(field) {
  let outlet = document.getElementById(`${field.id}-error`);
  if (!outlet) {
    outlet = document.createElement('p');
    outlet.className = 'form-field__error';
    outlet.id = `${field.id}-error`;
    field.after(outlet);
    const described = field.getAttribute('aria-describedby');
    field.setAttribute('aria-describedby', [described, outlet.id].filter(Boolean).join(' '));
  }
  return outlet;
}

function validate(field) {
  const problem = rules[field.id]?.(field.value) ?? '';
  errorOutlet(field).textContent = problem;
  if (problem) field.setAttribute('aria-invalid', 'true'); else field.removeAttribute('aria-invalid');
  return !problem;
}

const checked = new Set();   // fields that have been left once: they re-check as you type
for (const id of Object.keys(rules)) {
  const field = $(id);
  field.addEventListener('blur', () => { if (field.value || checked.has(id)) { checked.add(id); validate(field); } });
  field.addEventListener('input', () => { if (checked.has(id)) validate(field); });
}

// ── Provider ────────────────────────────────────────────────────────────────
function providerChanged() {
  const option = $('MAIL_PROVIDER').selectedOptions[0];
  $('custom-smtp').hidden = option.value !== 'custom';
  const link = $('app-pw-link');
  link.hidden = !option.dataset.help;
  if (option.dataset.help) link.href = option.dataset.help;
}
$('MAIL_PROVIDER').addEventListener('change', providerChanged);
providerChanged();

// ── Test Login and Check Folder ─────────────────────────────────────────────
$('test-login').addEventListener('click', async ({ currentTarget: button }) => {
  button.disabled = true;
  say($('login-message'), 'Signing in…');
  const reply = await post(`${base}/test-login`, {
    user: $('MAIL_USER').value, pass: $('MAIL_APP_PASSWORD').value, provider: $('MAIL_PROVIDER').value,
    smtpHost: $('SMTP_HOST').value, smtpPort: $('SMTP_PORT').value,
  });
  say($('login-message'), reply.ok ? 'Signed in. Sending works.' : reply.error, !reply.ok);
  button.disabled = false;
});

$('check-resumes').addEventListener('click', async ({ currentTarget: button }) => {
  button.disabled = true;
  const reply = await post(`${base}/check-resumes`, { dir: $('RESUMES_DIR').value });
  const text = !reply.ok ? reply.error
    : reply.files.length ? `${reply.files.length} found: ${reply.files.join(', ')}` : 'No .docx or .pdf files in that folder';
  say($('resume-message'), text, !reply.ok || !reply.files.length);
  button.disabled = false;
});
// The folder is checked for real (does it exist, are there resumes) when you leave the field.
$('RESUMES_DIR').addEventListener('blur', () => { if ($('RESUMES_DIR').value.trim()) $('check-resumes').click(); });

// ── Save ────────────────────────────────────────────────────────────────────
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const invalid = Object.keys(rules).map($).filter((field) => { checked.add(field.id); return !validate(field); });
  if (invalid.length) { invalid[0].focus(); return; }

  const save = $('save');
  const message = $('save-message');
  save.disabled = true;
  say(message, '');
  const reply = await post(`${base}/save`, Object.fromEntries(new FormData(form)));
  if (!reply.ok) { say(message, reply.error, true); save.disabled = false; return; }
  if (preview) {
    say(message, 'Everything checks out. A new user would now land on the dashboard. (Preview: nothing saved.)');
    save.disabled = false;
    return;
  }

  save.textContent = 'Starting…';
  // Setup closes and Runner opens on the same address: wait for the dashboard, then go to it.
  for (let i = 0; i < 120; i++) {
    await wait(500);
    try {
      const response = await fetch('/', { cache: 'no-store' });
      if (response.ok && !(await response.text()).includes('data-page="setup"')) { location.href = '/'; return; }
    } catch { /* restarting */ }
  }
  say(message, 'Saved, but Runner did not start. Check the Terminal it’s running in for an error.', true);
});
