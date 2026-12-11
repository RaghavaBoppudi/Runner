// The HTML document every dashboard page shares: <head>, the Content-Security-Policy, and the one inline script.
import { createHash } from 'node:crypto';
import { esc } from './html.js';

/**
 * The only inline script: it applies the saved theme before the first paint, so a light-theme user never sees a dark
 * flash. It is sent as source text inside <script>; the CSP allows exactly this text by its hash and nothing else.
 * Keep it in step with public/js/ui/theme.js (same storage key and default).
 */
function applySavedTheme() {
  const root = document.documentElement;
  let mode = 'dark';
  try { if (localStorage.getItem('rv-theme') === 'light') mode = 'light'; } catch { /* storage blocked: dark */ }
  root.dataset.theme = mode;
  if (mode === 'light') document.querySelector('meta[name="theme-color"]').content = '#f5f5f7';
}
const THEME_SCRIPT = `(${applySavedTheme})();`;
const sha256 = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

export const CSP = [
  "default-src 'self'",
  `script-src 'self' ${sha256(THEME_SCRIPT)}`,
  "style-src 'self' 'unsafe-inline'",   // the send meters size their bars with style="width:…"
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * <!doctype html> through the opening <body>. `script` is the module every page of this kind loads: the dashboard's
 * shared main.js, or the setup page's own script (setup runs before Runner's dashboard exists).
 */
export const documentHead = ({ title, page = '', bodyData = {}, script = '/static/js/main.js' }) => `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<meta name="color-scheme" content="dark light">
<meta name="theme-color" content="#000000">
<script>${THEME_SCRIPT}</script>
<title>${esc(title)}</title>
<link rel="stylesheet" href="/static/css/main.css">
<link rel="icon" type="image/svg+xml" href="/static/images/favicon.svg">
<link rel="icon" type="image/png" sizes="32x32" href="/static/images/favicon-32.png" media="(prefers-color-scheme: light)">
<link rel="icon" type="image/png" sizes="32x32" href="/static/images/favicon-32-dark.png" media="(prefers-color-scheme: dark)">
<link rel="apple-touch-icon" href="/static/images/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Runner">
<script type="module" src="${esc(script)}"></script>
</head>
<body data-page="${esc(page)}"${Object.entries(bodyData).map(([k, v]) => ` data-${k}="${esc(v)}"`).join('')}>
`;
