// The first-run setup form. Its behaviour (inline checks, Test Login, Check Folder, Save) is public/js/pages/setup.js.
import { PROVIDERS } from '../core/mail-providers.js';
import { PRONOUNS } from '../core/runner-art.js';
import { documentHead } from '../web/document.js';
import { esc, options } from '../web/html.js';

const field = ({ id, label, hint = '', control }) => `
    <div class="form-field">
      <label class="form-field__label" for="${id}">${label}</label>
      ${control}
      ${hint ? `<p class="form-field__hint" id="${id}-hint">${hint}</p>` : ''}
    </div>`;

const input = (env, id, { type = 'text', fallback = '', attrs = '' } = {}) =>
  `<input class="input" id="${id}" name="${id}" type="${type}" value="${esc(env[id] ?? fallback)}"${attrs}>`;

const providerOptions = (current) => Object.entries(PROVIDERS)
  .map(([id, p]) => `<option value="${id}" data-help="${esc(p.appPasswords)}"${current === id ? ' selected' : ''}>${esc(p.name)}</option>`)
  .join('');

/**
 * @param env       values to fill the form with (what's already saved, or blanks for the preview)
 * @param template  the email template text
 * @param base      where the form posts: /setup, or /setup/preview inside a running Runner
 * @param preview   true when nothing should be saved
 */
export function setupPage(env, template, { base = '/setup', preview = false } = {}) {
  const provider = env.MAIL_PROVIDER || 'gmail';
  return `${documentHead({ title: 'Set up Runner', page: 'setup', script: '/static/js/pages/setup.js' })}
<main class="setup" id="main">
  ${preview ? '<p class="notice" role="note">Preview: this is what a new user sees. Test Login and Check Folder work; nothing you enter is saved.</p>' : ''}
  <header class="setup__header">
    <h1 class="page-title">Set up Runner</h1>
    <p class="setup__lede">Runner finds AI/ML roles and emails the recruiters with your best-matching resume. A few details, once; everything stays on this Mac, and you can change it later in Settings.</p>
  </header>

  <form id="setup" class="stack" novalidate data-base="${esc(base)}"${preview ? ' data-preview' : ''}>
    <fieldset class="card setup__section">
      <legend class="setup__heading">You</legend>
      ${field({ id: 'SENDER_NAME', label: 'Full name', hint: 'Signs every email.', control: input(env, 'SENDER_NAME', { attrs: ' autocomplete="name" required' }) })}
      ${field({ id: 'SENDER_PRONOUNS', label: 'Pronouns', hint: 'Choose the runner in the logo. Never added to your emails, and you can pick a different runner in Settings.',
        control: `<span class="select"><select id="SENDER_PRONOUNS" name="SENDER_PRONOUNS">${options(PRONOUNS, env.SENDER_PRONOUNS ?? '')}</select></span>` })}
      ${field({ id: 'SENDER_PHONE', label: 'Phone', control: input(env, 'SENDER_PHONE', { type: 'tel', attrs: ' autocomplete="tel"' }) })}
      ${field({ id: 'SENDER_EMAIL', label: 'Email in your signature', hint: 'Leave empty to use the address you send from.', control: input(env, 'SENDER_EMAIL', { type: 'email', attrs: ' autocomplete="email"' }) })}
      ${field({ id: 'SENDER_YEARS', label: 'Years of experience', hint: 'Fills “I bring 10+ years of…”.', control: input(env, 'SENDER_YEARS', { fallback: '10+' }) })}
      ${field({ id: 'SENDER_SIGNATURE', label: 'Extra signature line', hint: 'Optional, for example your title.', control: `<textarea class="input" id="SENDER_SIGNATURE" name="SENDER_SIGNATURE" rows="2">${esc(env.SENDER_SIGNATURE ?? '')}</textarea>` })}
    </fieldset>

    <fieldset class="card setup__section">
      <legend class="setup__heading">Email</legend>
      ${field({ id: 'MAIL_PROVIDER', label: 'Provider', hint: 'Outlook.com and Hotmail can’t be used: Microsoft no longer lets apps sign in with a password.',
        control: `<span class="select"><select id="MAIL_PROVIDER" name="MAIL_PROVIDER">${providerOptions(provider)}</select></span>` })}
      <div class="stack" id="custom-smtp"${provider === 'custom' ? '' : ' hidden'}>
        ${field({ id: 'SMTP_HOST', label: 'SMTP server', control: input(env, 'SMTP_HOST', { attrs: ' placeholder="smtp.example.com"' }) })}
        ${field({ id: 'SMTP_PORT', label: 'SMTP port', hint: '465 (SSL) or 587 (STARTTLS).', control: input(env, 'SMTP_PORT', { type: 'number', attrs: ' placeholder="465"' }) })}
        ${field({ id: 'IMAP_HOST', label: 'IMAP server', hint: 'Only needed for Drafts mode.', control: input(env, 'IMAP_HOST', { attrs: ' placeholder="imap.example.com"' }) })}
      </div>
      ${field({ id: 'MAIL_USER', label: 'Email address', control: input(env, 'MAIL_USER', { type: 'email', attrs: ' autocomplete="username" required' }) })}
      ${field({ id: 'MAIL_APP_PASSWORD', label: 'App password',
        hint: 'Not your normal password: a password made for one app. Turn on two-step sign-in, then create one <a id="app-pw-link" href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer">in your account’s security settings</a> and paste it here.',
        control: '<input class="input" id="MAIL_APP_PASSWORD" name="MAIL_APP_PASSWORD" type="password" autocomplete="off" spellcheck="false" required aria-describedby="MAIL_APP_PASSWORD-hint">' })}
      ${field({ id: 'DELIVERY_MODE', label: 'When you approve an email', hint: 'You can change this any time in Settings.',
        control: `<span class="select"><select id="DELIVERY_MODE" name="DELIVERY_MODE"><option value="send">Send it</option><option value="drafts"${env.DELIVERY_MODE === 'drafts' ? ' selected' : ''}>Save it to my Drafts; I’ll send it</option></select></span>` })}
      <div class="inline-actions">
        <button type="button" class="btn btn--small" id="test-login">Test Login</button>
        <p class="setup__message" id="login-message" role="status"></p>
      </div>
    </fieldset>

    <fieldset class="card setup__section">
      <legend class="setup__heading">Resumes</legend>
      ${field({ id: 'RESUMES_DIR', label: 'Resume folder', hint: 'Every .docx or .pdf directly in it is one resume. Runner picks the best one for each job.',
        control: input(env, 'RESUMES_DIR', { attrs: ' required placeholder="~/Desktop/Resumes"' }) })}
      <div class="inline-actions">
        <button type="button" class="btn btn--small" id="check-resumes">Check Folder</button>
        <p class="setup__message" id="resume-message" role="status"></p>
      </div>
    </fieldset>

    <fieldset class="card setup__section">
      <legend class="setup__heading">Your email</legend>
      ${field({ id: 'template', label: 'Template',
        hint: 'What recruiters receive. The first line is the subject, then <code>---</code>, then the body. Words in braces are filled in for each job: <code>{greeting}</code>, <code>{a_title}</code>, <code>{experience_line}</code>, <code>{signature_block}</code>…',
        control: `<textarea class="input input--code" id="template" name="template" rows="14" spellcheck="true">${esc(template)}</textarea>` })}
    </fieldset>

    <footer class="setup__footer">
      <p class="muted">Runner starts in <strong>Dry run</strong>: it does everything except send, until you turn Dry run off.</p>
      <p class="setup__message" id="save-message" role="alert"></p>
      <button type="submit" class="btn btn--primary" id="save">Save and Start</button>
    </footer>
  </form>
</main>
</body>
</html>`;
}
