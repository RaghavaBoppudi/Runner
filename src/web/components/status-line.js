// What is going on right now: re-matching (with Stop), a Gmail scan, the result of a Refresh. Quiet text between the
// page's title and its buttons; layout.js puts it at the foot of a page that has no such buttons. Nothing is drawn while
// there is nothing to say. Updated in place by public/js/ui/{refresh,gmail-scan}.js.
import { rematchStatus } from '../../drafts/rematch.js';
import { scanStatus } from '../../gmail/scan.js';
import { action, EL, esc } from '../html.js';

function rematchProgress() {
  const r = rematchStatus();
  if (!r.running) return '';
  return `<span class="app-status__text" data-rematch-text>${r.stopping ? 'Stopping…' : 'Re-matching…'} ${r.done}/${r.total}</span>`
    + `<button type="button" class="btn btn--small btn--ghost" data-rematch-stop ${action('stopRematch', EL)}>Stop</button>`;
}

export const statusLine = () => `<div class="app-status">${rematchProgress()}<span class="app-status__text" data-scan-progress>${esc(scanStatus().progress)}</span>`
  + '<span class="app-status__text js-refresh-status" role="status"></span></div>';

/** Whether a page's HTML already has its own. */
export const hasStatusLine = (html) => html.includes('<div class="app-status">');
