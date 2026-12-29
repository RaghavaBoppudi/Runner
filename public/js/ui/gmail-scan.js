// Scan Gmail (the page tools, ⌘K): one scan for recruiters, submissions and the locations you mentioned. It runs on the server;
// until it is done the button pulses and the header says how far it is, also on a page opened meanwhile.
import { getJSON, post } from '../core/api.js';
import { alert } from './dialogs.js';
import { say } from './refresh.js';

const CHECK_EVERY = 2000;
const buttons = () => document.querySelectorAll('[data-gmail-scan]');
let timer = 0;

function setBusy(busy) {
  for (const button of buttons()) {
    button.disabled = busy;
    if (busy) button.setAttribute('aria-busy', 'true'); else button.removeAttribute('aria-busy');
  }
}

const showProgress = (text) => { for (const el of document.querySelectorAll('[data-scan-progress]')) el.textContent = text; };

/** Something typed on the page that a reload would lose: a field in use, or a filter. */
const typing = () => Boolean(document.activeElement?.matches('input, textarea, select'))
  || [...document.querySelectorAll('[data-filter]')].some((filter) => filter.value);

function watch() {
  clearInterval(timer);
  timer = setInterval(async () => {
    let status;
    try { status = await getJSON('/api/gmail-scan'); } catch { return; }   // try again next time
    showProgress(status.progress);
    if (status.scanning) return;
    clearInterval(timer);
    setBusy(false);
    if (status.error) { say(`Gmail scan: ${status.error}`, true); return; }
    // The page lists what was read: draw it again, unless you are in the middle of something on it.
    if (document.querySelector('[data-from-gmail]') && !typing()) { location.reload(); return; }
    say('Gmail scanned');
  }, CHECK_EVERY);
}

export async function scanGmail() {
  setBusy(true);
  showProgress('Scanning Gmail…');
  const reply = await post('/api/gmail-scan');
  if (!reply.ok) { setBusy(false); showProgress(''); alert(reply.error || 'Could not scan Gmail.'); return; }
  watch();
}

if (document.querySelector('[data-gmail-scan][aria-busy="true"]')) watch();
