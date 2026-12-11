// A pending update offers itself once per browser session, on whichever page opens first. Answering either way counts
// as seen; a newer update (a different note) asks again.
import { post } from './common-actions.js';

const SEEN_KEY = 'rv-update-seen';
const note = document.body.dataset.update;

if (note) {
  let seen = '';
  try { seen = sessionStorage.getItem(SEEN_KEY) ?? ''; sessionStorage.setItem(SEEN_KEY, note); } catch { /* storage blocked */ }
  if (seen !== note) post('/api/update', {}, null, `An update is ready: ${note}. Update now? Runner will stop — run npm start again afterward.`);
}
