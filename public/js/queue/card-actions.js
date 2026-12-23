// The buttons on a draft card: Approve, Skip, Re-match, the choices on a held email, and "Location mentioned".
import { post } from '../core/api.js';
import { setLabel } from '../core/dom.js';
import { alert, confirm, pickRecipients } from '../ui/dialogs.js';
import { offerUndo, watchApproved } from './after-send.js';
import { rowFor } from './list.js';
import { current, markDone, openRow } from './stage.js';

// Approve is two screens. The card has no To or Cc: Next opens the second screen, where you pick the recruiter and the
// Cc (nothing is picked for you, whatever the email came from), and only its Approve sends the request. The choices
// are the addresses on the posting and in the JD, and your saved Cc list.
function recipientChoicesOf(card) {
  try {
    const data = JSON.parse(card.querySelector('.js-recipients')?.textContent || '{}');
    return { recruiters: data.recruiters ?? [], cc: data.cc ?? [] };
  } catch { return { recruiters: [], cc: [] }; }
}

export async function approveCard(id, button) {
  const card = document.getElementById(`app-${id}`);
  const data = {};
  for (const field of card.querySelectorAll('[name]')) {
    if (field.name === 'body') { if (field.value !== field.defaultValue) data.body = field.value; } else data[field.name] = field.value;
  }
  const title = card.querySelector('.job-header__title')?.textContent.trim() ?? '';
  const picked = await pickRecipients(recipientChoicesOf(card), { title });
  if (!picked) return;
  data.recipient = picked.to;
  data.cc_emails = picked.cc;
  button.disabled = true;
  const row = rowFor(id);
  const reply = await post(`/api/approve/${id}`, data);
  if (reply.ok) { markDone(row, 'All caught up'); watchApproved(id); offerUndo(row, id, 'approve'); return; }
  const message = card.isConnected && card.querySelector('.draft__message');
  if (message) message.textContent = reply.error;
  else alert(reply.error || 'Approve failed.');
  button.disabled = false;
}

/** Skip or Re-match. doneText: the row leaves the list (and Skip offers Undo); empty: the card is redrawn. */
export async function cardAction(url, id, button, doneText, confirmText) {
  if (confirmText && !(await confirm(confirmText))) return;
  if (button) button.disabled = true;
  const row = rowFor(id);
  const reply = await post(url);
  if (!reply.ok) { alert(reply.error || 'That didn’t work.'); if (button) button.disabled = false; return; }
  if (doneText) markDone(row, doneText);
  else if (row === current) openRow(current, { refetch: true });
  if (doneText === 'Skipped') offerUndo(row, id, 'skip');
}

export async function holdAction(id, decision, button) {
  const resume = button.closest('.draft')?.querySelector('select[name=resume_folder]');
  const row = rowFor(id);
  button.disabled = true;
  const reply = await post(`/api/hold/${id}`, { decision, resume_folder: resume?.value ?? '' });
  if (!reply.ok) { alert(reply.error); button.disabled = false; return; }
  if (decision === 'to_draft') { if (row === current) openRow(current, { refetch: true }); }
  else { markDone(row, 'Back in the queue'); watchApproved(id); }
}

// "Location mentioned: Dallas": add the sentence to the end of your intro paragraph ("I am Jane…"), or after the
// greeting if there isn't one. It's an edit like any other, so it stays if you switch resumes.
export function addToldLine(button) {
  const textarea = button.closest('.draft')?.querySelector('textarea[name=body]');
  if (!textarea) return;
  const line = button.dataset.line;
  if (!textarea.value.includes(line)) {
    const paragraphs = textarea.value.split(/\n\s*\n/);
    let i = paragraphs.findIndex((p) => /^\s*(?:I am|I'm|I’m)\b/.test(p));
    if (i < 0) i = paragraphs.length > 1 ? 1 : 0;
    paragraphs[i] = `${paragraphs[i].replace(/\s+$/, '')} ${line}`;
    textarea.value = paragraphs.join('\n\n');
    textarea.closest('details').open = true;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }
  setLabel(button, 'Added');
  button.disabled = true;
}

export async function saveTold(input) {
  input.disabled = true;
  const reply = await post('/api/told-location', { address: input.dataset.told, place: input.value });
  input.disabled = false;
  if (!reply.ok) { alert(reply.error || 'Could not save.'); return; }
  if (current) openRow(current, { refetch: true });
}
