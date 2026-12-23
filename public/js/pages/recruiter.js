// One recruiter's page (/recruiter/<address>): their phone, the city you told them, their status, a resume lock, and Block.
// Markup: src/web/pages/recruiters.js.
import { register } from '../core/actions.js';
import { post } from '../core/api.js';
import { post as postAndReload } from '../ui/common-actions.js';
import { markSheetsStale } from '../ui/data-sheet.js';
import { alert, confirm } from '../ui/dialogs.js';
import { showToast } from '../ui/toast.js';

const address = () => document.querySelector('.recruiter')?.dataset.address ?? '';

/** YYYY-MM-DD that is a real calendar date. */
function isDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

// Redraws the page's content in place instead of reloading: after a reload Back would no longer know you came from
// Submissions, and a phone number is often typed on the way back to that list.
async function saveRecruiterPhone(button) {
  button.disabled = true;
  const reply = await post('/api/recruiter-phone', { address: address(), phone: document.getElementById('recruiter-phone').value });
  if (!reply.ok) { alert(reply.error); button.disabled = false; return; }
  markSheetsStale();
  try {
    const page = new DOMParser().parseFromString(await (await fetch(location.href, { cache: 'no-store' })).text(), 'text/html');
    document.querySelector('.recruiter').replaceWith(page.querySelector('.recruiter'));
    showToast({ text: 'Phone number saved', timeout: 2500 });
  } catch { location.reload(); }
}

async function saveRecruiterTold(button) {
  button.disabled = true;
  const reply = await post('/api/told-location', { address: address(), place: document.getElementById('recruiter-told').value });
  if (reply.ok) location.reload(); else { alert(reply.error); button.disabled = false; }
}

async function saveRecruiterStatus(button) {
  const date = document.getElementById('recruiter-date');
  const day = date.value.trim();
  if (day && !isDate(day)) {
    await alert('Enter the date as YYYY-MM-DD, for example 2026-11-21. Leave it empty for today.');
    date.focus();
    return;
  }
  postAndReload('/api/vendor-status', {
    address: address(),
    status: document.getElementById('recruiter-status').value || 'clear',
    on_date: day,
    note: document.getElementById('recruiter-note').value,
  }, button);
}

function lockRecruiter(button) {
  const box = document.getElementById('recruiter-lock');
  const value = (name) => box.querySelector(`[name="${name}"]`).value;
  postAndReload('/api/locks', {
    domain: box.dataset.domain,
    local: value('scope') === 'local' ? box.dataset.local : '',
    resume_folder: value('resume_folder'),
    reason: value('reason'),
  }, button);
}

async function blockRecruiter(addressToBlock, button) {
  if (!(await confirm(`Block ${addressToBlock}? Runner will never send them anything, and their unsent emails are skipped.`, { ok: 'Block' }))) return;
  postAndReload('/api/blacklist', { term: addressToBlock }, button);
}

register({ blockRecruiter, lockRecruiter, saveRecruiterPhone, saveRecruiterStatus, saveRecruiterTold });
