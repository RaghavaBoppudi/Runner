// Refresh (the page tools, Settings, the drafts drawer): checks nvoids and Dice for new postings; results are said in place.
// Rescan resumes is separate and manual: it re-matches everything waiting, with progress and Stop in the header.
import { getJSON, post } from '../core/api.js';
import { setLabel } from '../core/dom.js';
import { alert } from './dialogs.js';

/** Fired on document when a refresh drafted new emails, so the Queue can pull them in. */
export const DRAFTED_EVENT = 'runner:drafted';

function describe(label, r) {
  if (!r || r.off) return '';
  if (r.error) {
    const down = r.error.match(/HTTP 52\d/);
    if (down) return `${label} is down (${down[0]})`;
    if (/fetch failed|ENOTFOUND|ECONN|timed? ?out|abort/i.test(r.error)) return `Can’t reach ${label}`;
    return `${label}: ${r.error}`;
  }
  if (r.paused) return `${label} watcher paused`;
  if (r.skipped) return `${label} check already running`;
  if (r.breaker) return `${label} check backing off after failures`;
  const found = r.new ?? 0;
  const drafted = r.drafted || 0;
  return found || drafted ? `${label}: ${found} new · ${drafted} drafted` : `${label}: nothing new`;
}

let clearTimer = 0;
/** Says something for a moment in the header (and beside Settings' Refresh). */
export function say(text, bad = false) {
  const outlets = document.querySelectorAll('.js-refresh-status');
  if (!outlets.length) { if (bad && text) alert(text); return; }
  for (const outlet of outlets) {
    outlet.textContent = text;
    outlet.title = text;
    outlet.classList.toggle('text-bad', bad);
  }
  clearTimeout(clearTimer);
  if (text) clearTimer = setTimeout(() => say(''), 6000);
}

// Every Refresh button on the page shows the work, not only the one pressed. Labelled buttons swap to "Refreshing…";
// the icon-only button in the page tools is marked aria-busy, which the stylesheet turns into a spinning icon.
function setBusy(busy) {
  for (const button of document.querySelectorAll('[data-refresh]')) {
    button.disabled = busy;
    if (busy) button.setAttribute('aria-busy', 'true'); else button.removeAttribute('aria-busy');
    const label = button.querySelector('.swap-label');
    if (label) setLabel(button, busy ? label.dataset.alt : 'Refresh');
  }
}

export async function refreshAll() {
  setBusy(true);
  const reply = await post('/api/poll');
  setBusy(false);
  if (!reply.ok || reply.error) { say(reply.error || 'Refresh failed', true); return; }

  const parts = [describe('nvoids', reply.nvoids), describe('Dice', reply.dice)].filter(Boolean);
  say(parts.join(' · ') || 'No new postings', Boolean(reply.nvoids?.error || reply.dice?.error));
  if (reply.nvoids?.drafted || reply.dice?.drafted) document.dispatchEvent(new CustomEvent(DRAFTED_EVENT));
}

// Rescan resumes (the page tools, palette): re-match everything waiting against the resume folder as it is now. A started
// re-match shows its progress, with Stop, in the header after the reload.
export async function rescanResumes() {
  const buttons = document.querySelectorAll('[data-rescan]');   // the icon button, also when run from ⌘K
  for (const b of buttons) { b.disabled = true; b.setAttribute('aria-busy', 'true'); }
  const reply = await post('/api/rescan-resumes');
  for (const b of buttons) { b.disabled = false; b.removeAttribute('aria-busy'); }
  if (!reply.ok || reply.error) { alert(reply.error || 'Rescan failed.'); return; }
  if (reply.total || reply.dice?.changed) { location.reload(); return; }
  say('Resumes already up to date');
}

export async function stopRematch(button) {
  button.disabled = true;
  const reply = await post('/api/rematch-stop');
  if (!reply.ok) { alert(reply.error || 'Could not stop the re-match.'); button.disabled = false; }
}

const progressText = (p) => (p.running
  ? `${p.stopping ? 'Stopping…' : 'Re-matching…'} ${p.done}/${p.total}`
  : `${p.stopped ? 'Stopped at' : 'Re-matched'} ${p.done}/${p.total}${p.changed ? ` · ${p.changed} switched` : ''}`);

if (document.querySelector('[data-rematch-text]')) {
  const timer = setInterval(async () => {
    let progress;
    try { progress = await getJSON('/api/rematch-progress'); } catch { return; }   // try again next tick
    for (const el of document.querySelectorAll('[data-rematch-text]')) el.textContent = progressText(progress);
    if (!progress.running) {
      clearInterval(timer);
      for (const el of document.querySelectorAll('[data-rematch-stop]')) el.remove();
      for (const el of document.querySelectorAll('[data-rescan]')) { el.disabled = false; el.removeAttribute('aria-busy'); }
    }
  }, 1500);
}
