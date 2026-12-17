// Submissions (/submissions): saves a row's IP/Client when you leave the box. Markup: src/web/pages/submissions.js.
import { register } from '../core/actions.js';
import { post } from '../core/api.js';
import { alert } from '../ui/dialogs.js';

async function saveSubmissionClient(id, box) {
  const reply = await post(`/api/submissions/${id}/client`, { client: box.value });
  if (!reply.ok) alert(reply.error);
}

register({ saveSubmissionClient });
