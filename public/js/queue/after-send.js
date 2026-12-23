// What happens after you approve or skip: Undo or Stop for a few seconds, and a watch on the approved email.
import { getJSON, post } from '../core/api.js';
import { el } from '../core/dom.js';
import { alert } from '../ui/dialogs.js';
import { showToast } from '../ui/toast.js';
import { applyFilter, groupHead, list, recount, rowFor, rowTitle } from './list.js';
import { restore } from './stage.js';
import { whenSteady } from './steady.js';

// After an approval, keep an eye on that email for a while: if a send-time rule holds it (a repost, a second resume
// to the same recruiter today, the weekly limit…) or the send fails, say so and put it back under Needs attention,
// so it never looks as if it was skipped.
export function watchApproved(id) {
  let tries = 0;
  const check = async () => {
    tries++;
    let reply = null;
    try { reply = await getJSON(`/api/status/${id}`); } catch { /* offline: try again */ }
    if (reply?.ok && (reply.status === 'held' || reply.status === 'failed')) { flagged(reply); return; }
    if (reply?.ok && reply.status !== 'queued' && reply.status !== 'sending') return;   // sent, or moved on
    if (tries < 45) setTimeout(check, 2000);   // about 90 s: pasted JDs go out within seconds
  };
  setTimeout(check, 1500);
}

function flagged(reply) {
  const what = reply.status === 'held' ? 'went to Needs attention, not sent' : 'failed to send and is in Needs attention';
  showToast({
    text: `“${reply.title}” → ${reply.to_email} ${what}: ${reply.hold_reason || reply.error || ''}`,
    alert: true,
    actions: [
      { label: 'Open', primary: true, run: () => { const row = rowFor(reply.id); if (row) { restore(row, reply.id); } else location.href = `/queue?open=${reply.id}`; } },
      { label: 'Dismiss', run: () => {} },
    ],
  });
  const row = rowFor(reply.id);
  if (!row) return;
  let head = groupHead('attention');
  if (!head) {
    head = el('div', { className: 'draft-list__group' }, 'Needs attention ', el('span', { className: 'draft-list__count' }, '0'));
    head.dataset.kind = 'attention';
    head.setAttribute('role', 'presentation');
    list.insertBefore(head, groupHead('ready') ?? list.firstChild);
  }
  row.classList.remove('is-done');
  row.dataset.kind = 'attention';
  const meta = row.querySelector('.draft-item__meta');
  if (meta && !meta.querySelector('.tag--bad')) meta.prepend(el('span', { className: 'tag tag--bad' }, reply.status === 'held' ? 'Held' : 'Failed'), ' ');
  whenSteady(() => { head.after(row); recount(); applyFilter(); });
}

// Skipping asks nothing: it happens at once and offers Undo for a few seconds (⌘Z works too). Approving offers Stop
// the same way, for a typo spotted right after: the email leaves the send line and opens in Ready to fix.
export function offerUndo(row, id, kind) {
  const skip = kind === 'skip';
  const title = rowTitle(row);
  showToast({
    text: `${skip ? 'Skipped' : 'Approved'}${title ? ` “${title}”` : ''}${skip ? '' : '. It waits at least 10 seconds before sending.'}`,
    timeout: skip ? 6000 : 10000,
    actions: [{
      label: skip ? 'Undo' : 'Stop',
      run: async () => {
        const reply = await post(skip ? `/api/unskip/${id}` : `/api/stop/${id}`);
        if (!reply.ok) { alert(reply.error || (skip ? 'Could not undo the skip.' : 'Could not stop it.')); return; }
        restore(row, id);
      },
    }],
  });
}
