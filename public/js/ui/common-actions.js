// Actions any page's markup can name (data-action / data-change, see core/actions.js).
import { getJSON, post as postJSON } from '../core/api.js';
import { plainClick, setLabel } from '../core/dom.js';
import { alert, choose, confirm } from './dialogs.js';

/**
 * POST, then reload to show the result. confirmText: ask first. The button is disabled while it runs and comes back
 * if the server refuses.
 */
export async function post(url, data = {}, button = null, confirmText = '') {
  if (confirmText && !(await confirm(confirmText))) return;
  if (button) button.disabled = true;
  const reply = await postJSON(url, data);
  if (reply.ok) { location.reload(); return; }
  alert(reply.error || 'That didn’t work.');
  if (button) button.disabled = false;
}

/** Take an approved email out of the send line and open it in Ready to edit. */
export async function stopQueued(id, button) {
  if (button) button.disabled = true;
  const reply = await postJSON(`/api/stop/${id}`);
  if (reply.ok) { location.href = `/queue?open=${id}`; return; }
  alert(reply.error || 'Could not stop it.');
  if (button) button.disabled = false;
}

export async function testSend(button) {
  let resumes = [];
  try { ({ resumes } = await getJSON('/api/resumes')); } catch { /* handled below */ }
  if (!resumes.length) { alert('No resumes found. Add a .docx resume to your resume folder first.'); return; }
  const folder = await choose('Send a test email to your own address with which resume?',
    resumes.map((r) => ({ value: r.folder, label: r.name })), resumes[0].folder, { ok: 'Send Test' });
  if (!folder) return;
  if (button) button.disabled = true;
  const reply = await postJSON('/api/test-send', { folder });
  if (button) button.disabled = false;
  alert(reply.ok ? 'Test email sent to your own address. Check your inbox.' : `Failed: ${reply.error}`);
}

/** "Apply Anyway" on a low-fit posting: drafts it with the best resume; the button becomes a link to the draft. */
export async function applyAnyway(id, button) {
  button.disabled = true;
  setLabel(button, 'Adding…');
  const reply = await postJSON(`/api/apply-anyway/${id}`);
  if (!reply.ok) {
    button.disabled = false;
    setLabel(button, 'Apply Anyway');
    alert(reply.error || 'Could not add this posting.');
    return;
  }
  const link = document.createElement('a');
  link.href = `/queue?open=${reply.app_id}`;
  link.textContent = `In Drafts · ${reply.score}%`;
  button.replaceWith(link);
}

/** Copy a value (a recruiter's phone) and say so on the button for a moment. */
export async function copyText(button, text) {
  try { await navigator.clipboard.writeText(text); }
  catch { alert('Could not copy. Select the number and copy it instead.'); return; }
  setLabel(button, 'Copied');
  setTimeout(() => setLabel(button, 'Copy'), 1200);
}

// Board searches and Dice jobs open in Firefox on the Mac, through the server. ⌘/Ctrl/Shift/middle clicks
// keep the browser's own behaviour. If Firefox can't be opened, say why and open it here.

function openInFirefox(event, url, data) {
  const link = event.target.closest('a');
  if (!link || !plainClick(event)) return true;
  const fallback = () => window.open(link.href, '_blank', 'noopener');
  postJSON(url, data).then((reply) => { if (!reply.ok) { alert(reply.error || 'Could not open Firefox.'); fallback(); } });
  return false;
}

export const openBoard = (event, index) => openInFirefox(event, '/api/open-board', { i: index });
export const openDice = (event, id) => openInFirefox(event, `/api/dice/${id}/open`, {});
