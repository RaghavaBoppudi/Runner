// Email providers Runner can send through, with an app password (a password made for one app, not your real one).
// Used by src/config.js, src/email.js and the setup page. No imports: setup loads this before .env exists.
//
// Outlook.com / Hotmail is missing on purpose: Microsoft no longer lets apps sign in with a password over SMTP/IMAP.
export const PROVIDERS = {
  gmail:    { name: 'Gmail',          smtp: { host: 'smtp.gmail.com',      port: 465, secure: true },  imap: { host: 'imap.gmail.com',      port: 993 }, appPasswords: 'https://myaccount.google.com/apppasswords' },
  icloud:   { name: 'iCloud Mail',    smtp: { host: 'smtp.mail.me.com',    port: 587, secure: false }, imap: { host: 'imap.mail.me.com',    port: 993 }, appPasswords: 'https://account.apple.com/account/manage' },
  fastmail: { name: 'Fastmail',       smtp: { host: 'smtp.fastmail.com',   port: 465, secure: true },  imap: { host: 'imap.fastmail.com',   port: 993 }, appPasswords: 'https://app.fastmail.com/settings/security/apppasswords' },
  yahoo:    { name: 'Yahoo Mail',     smtp: { host: 'smtp.mail.yahoo.com', port: 465, secure: true },  imap: { host: 'imap.mail.yahoo.com', port: 993 }, appPasswords: 'https://login.yahoo.com/account/security' },
  zoho:     { name: 'Zoho Mail',      smtp: { host: 'smtp.zoho.com',       port: 465, secure: true },  imap: { host: 'imap.zoho.com',       port: 993 }, appPasswords: 'https://accounts.zoho.com/home#security/app_password' },
  custom:   { name: 'Other (SMTP)',   smtp: null, imap: null, appPasswords: '' },
};

// The servers to use: the provider's, or SMTP_* / IMAP_* from .env for "custom" (and as overrides for any provider).
export function mailServers(env = process.env) {
  const id = PROVIDERS[String(env.MAIL_PROVIDER ?? '').toLowerCase()] ? String(env.MAIL_PROVIDER).toLowerCase() : 'gmail';
  const p = PROVIDERS[id];
  const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
  const smtpPort = num(env.SMTP_PORT, p.smtp?.port ?? 587);
  return {
    id, name: p.name,
    smtp: { host: env.SMTP_HOST || p.smtp?.host || '', port: smtpPort, secure: env.SMTP_SECURE ? /^(1|true|yes)$/i.test(env.SMTP_SECURE) : (p.smtp?.secure ?? smtpPort === 465) },
    imap: { host: env.IMAP_HOST || p.imap?.host || '', port: num(env.IMAP_PORT, p.imap?.port ?? 993) },
  };
}
