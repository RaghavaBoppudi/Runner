// Submissions (/submissions): saves a row's IP/Client or phone number when you leave the box. Markup: src/web/pages/submissions.js.
import { register } from '../core/actions.js';
import { post } from '../core/api.js';
import { alert } from '../ui/dialogs.js';

async function saveSubmissionClient(id, box) {
  const reply = await post(`/api/submissions/${id}/client`, { client: box.value });
  if (!reply.ok) alert(reply.error);
}

// The number belongs to the recruiter, not the row, so every row of theirs shows it. Cleared: back to the one Runner read.
async function saveSubmissionPhone(box) {
  const address = box.dataset.phoneOf;
  const reply = await post('/api/recruiter-phone', { address, phone: box.value });
  if (!reply.ok) { alert(reply.error); return; }
  for (const other of document.querySelectorAll('input[data-phone-of]')) {
    if (other.dataset.phoneOf === address) other.value = reply.phone || other.dataset.read;
  }
}

register({ saveSubmissionClient, saveSubmissionPhone });
