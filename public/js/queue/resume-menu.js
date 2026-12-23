// The Resume menu on a draft card: switching resumes, and uploading one for this email only.
import { post } from '../core/api.js';
import { alert } from '../ui/dialogs.js';
import { showToast } from '../ui/toast.js';
import { rowFor } from './list.js';
import { current, openRow } from './stage.js';

// Upload a resume for this email only: the server saves it, scores it against this job and picks it (unless a resume
// lock says otherwise); the card is then reloaded so the menu, score, warnings and message all match it.
export async function uploadResume(id, input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (!/\.(docx|pdf)$/i.test(file.name)) { alert('Upload a .docx or .pdf resume.'); return; }
  // The Resume menu shows a spinner in place of its chevron and can't be changed while the file is scored.
  const menu = input.closest('.field')?.querySelector('select[name=resume_folder]');
  menu?.parentElement.classList.add('is-busy');
  if (menu) menu.disabled = true;
  let reply;
  try {
    const response = await fetch(`/api/resume-upload/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Runner': '1', 'X-Filename': encodeURIComponent(file.name) },
      body: file,
    });
    reply = await response.json();
  } catch (error) {
    reply = { ok: false, error: `Could not reach Runner: ${error.message}` };
  }
  menu?.parentElement.classList.remove('is-busy');
  if (menu) menu.disabled = false;
  if (!reply.ok) { alert(reply.error || 'Could not upload the resume.'); return; }
  if (reply.locked) alert(`Scored ${reply.score}%, but this recruiter is locked to the ${reply.locked} resume, so it was not picked (Settings → Resume locks).`);
  else showToast({ text: `Uploaded resume: ${reply.score}% match`, timeout: 4000 });
  const row = rowFor(id);
  if (row && row === current) openRow(current, { refetch: true });
}

// Switching the resume updates the whole card at once (match, warnings, buttons, message) from the variants the
// server embedded for every ranked resume, so the page always shows what Approve would send. A message you edited
// stays as you wrote it. The choice is saved straight away; if the server refuses (a resume lock), the menu goes back.
document.addEventListener('change', async (event) => {
  const select = event.target;
  if (!(select instanceof HTMLSelectElement) || select.name !== 'resume_folder') return;
  const card = select.closest('.draft');
  if (!card) return;
  let variants = null;
  try { variants = JSON.parse(card.querySelector('.js-variants').textContent); } catch { /* no variants */ }
  const previous = card.dataset.folder ?? [...select.options].find((o) => o.defaultSelected)?.value ?? '';

  const show = (folder) => {
    const v = variants?.[folder];
    if (!v) return;
    card.dataset.folder = folder;
    const keywords = card.querySelector('.keywords');
    if (keywords) keywords.innerHTML = v.keywords;
    const keywordCount = card.querySelector('.js-keyword-count');
    if (keywordCount) keywordCount.textContent = `${v.found} found, ${v.missing} missing`;
    const score = card.querySelector('[data-score]');
    if (score) score.textContent = `${v.score}% match`;
    const notices = card.querySelector('.notices');
    if (notices) { notices.innerHTML = v.notices; notices.hidden = !v.notices; }
    const actions = card.querySelector('.draft__actions');
    if (actions && v.actions) actions.innerHTML = v.actions;
    const body = card.querySelector('textarea[name=body]');
    if (body && v.body != null && body.value === body.defaultValue) {   // untouched: take this resume's text
      body.value = body.defaultValue = v.body;
      body.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const row = rowFor(card.dataset.id);
    if (row) row.title = `${row.title.split('\n')[0]}\n${v.tip}`;
  };

  show(select.value);
  const reply = await post(`/api/resume/${card.dataset.id}`, { resume_folder: select.value });
  if (!reply.ok && select.isConnected) {
    alert(reply.error || 'Could not change the resume.');
    select.value = previous;
    show(previous);
  }
});
