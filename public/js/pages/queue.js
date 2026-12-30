// Drafts (the Queue): one email at a time in the middle of the screen, the full list in a drawer. Approve or Skip moves
// straight to the next email, which was fetched ahead so it appears at once. ‹ › or the arrow keys step through the
// list; Esc closes the drawer. Markup: src/web/pages/queue.js and src/web/components/draft.js.
// The parts are in public/js/queue/: list.js (rows, filter, counts), stage.js (the open email), card-actions.js,
// resume-menu.js, after-send.js (Undo, Stop, a hold after approving), bulk.js, fresh.js (new drafts), message-size.js and steady.js.
import { register } from '../core/actions.js';
import { dialogOpen, typingIn } from '../core/dom.js';
import { bulk, selectAllShown, toggleSelect } from '../queue/bulk.js';
import { addToldLine, approveCard, cardAction, holdAction, saveTold } from '../queue/card-actions.js';
import '../queue/fresh.js';
import { filterBox, rowFor, visibleRows } from '../queue/list.js';
import '../queue/message-size.js';
import { uploadResume } from '../queue/resume-menu.js';
import { drawer, fetchCard, move, openRow, params, showHtml, stage, updatePosition } from '../queue/stage.js';
import { toastAction } from '../ui/toast.js';

register({ addToldLine, approveCard, bulk, cardAction, holdAction, saveTold, selectAllShown, toggleSelect, uploadResume });

// ── Keyboard ────────────────────────────────────────────────────────────────
document.addEventListener('keydown', (event) => {
  if (dialogOpen()) return;
  const target = event.target;
  const typing = typingIn(target);
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && !typing) {
    const undo = toastAction();
    if (undo) { event.preventDefault(); undo.click(); }
    return;
  }
  if (event.key === 'Escape') { if (drawer.isOpen()) drawer.set(false); else if (typing) target.blur(); return; }
  if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
  else if (event.key === '/' && drawer.isOpen()) { event.preventDefault(); filterBox.focus(); }
  else if (event.key === 'Enter' && target.matches?.('.draft-item')) { openRow(target); drawer.set(false); }
});

// ── Start on the email in the address (?open=id), else the top one ──────────
const wanted = params.get('open');
const wantedRow = wanted && rowFor(wanted);
if (wantedRow || (!wanted && visibleRows()[0])) openRow(wantedRow || visibleRows()[0]);
else if (wanted && !stage.querySelector(`#app-${wanted}`)) {
  stage.innerHTML = '<p class="empty-state">Loading…</p>';
  fetchCard(wanted).then((html) => showHtml(html || '<p class="empty-state">That email no longer exists.</p>'));
} else updatePosition();
