// New email from a job description. Paste a JD anywhere outside a text field (or press the pen button, or pick it in
// ⌘K): this sheet shows the JD beside what Runner read from it (recruiter, phone, role, location) and any duplicate, before
// anything is saved. Fix a field if it's wrong, then Add to Ready (⌘↩). A duplicate never blocks: every way forward
// stays open, and each ends in a draft to review in the Queue.
import { post } from '../core/api.js';
import { closest, dialogOpen, el, typingIn } from '../core/dom.js';
import { closeDialog, confirm } from './dialogs.js';

const TEMPLATE = `
<header class="sheet__header">
  <h2 id="paste-title">New email from a job description</h2>
  <p class="muted">Paste anywhere to open this · ⌘↩ adds it to Ready · Esc closes</p>
</header>
<div class="sheet__columns">
  <textarea id="paste-jd" class="input" placeholder="Paste the whole posting, including the recruiter’s signature and email" aria-label="Job description"></textarea>
  <div class="sheet__parsed">
    <h3 class="sheet__subhead">Read from the job description</h3>
    <div class="form-grid">
      <label for="paste-to">Recruiter</label><input class="input" id="paste-to" type="email" placeholder="No email found: type it">
      <label for="paste-phone">Phone</label><input class="input" id="paste-phone" type="tel" placeholder="No phone found: type it" autocomplete="off">
      <label for="paste-role">Role</label><input class="input" id="paste-role" type="text">
      <label for="paste-location">Location</label><input class="input" id="paste-location" type="text" placeholder="None">
    </div>
    <div class="notice notice--bad" id="paste-duplicate" role="alert" hidden>
      <p class="notice__title"></p><p class="notice__note"></p><div class="notice__actions"></div>
    </div>
    <p class="muted">Rules that would skip an nvoids posting (W2-only, low match) show as warnings on the email instead, since you chose this job.</p>
  </div>
</div>
<footer class="sheet__footer">
  <p class="sheet__message" id="paste-message" role="status"></p>
  <button type="button" class="btn" data-paste-cancel>Cancel</button>
  <button type="button" class="btn btn--primary" id="paste-create">Add to Ready</button>
</footer>`;

let sheet = null;
let parts = null;
let previewTimer = 0;
let previewRequest = null;
const edited = new Set();   // fields you typed in keep your value; the others follow the JD

function build() {
  sheet = el('dialog', { className: 'sheet' });
  sheet.setAttribute('aria-labelledby', 'paste-title');
  sheet.innerHTML = TEMPLATE;
  document.body.append(sheet);
  const $ = (selector) => sheet.querySelector(selector);
  parts = {
    jd: $('#paste-jd'), to: $('#paste-to'), phone: $('#paste-phone'), role: $('#paste-role'), location: $('#paste-location'),
    duplicate: $('#paste-duplicate'), message: $('#paste-message'), create: $('#paste-create'),
  };
  $('[data-paste-cancel]').addEventListener('click', () => closeDialog(sheet));
  parts.jd.addEventListener('input', schedulePreview);
  for (const field of [parts.to, parts.phone, parts.role, parts.location]) {
    field.addEventListener('input', () => { edited.add(field); schedulePreview(); });
  }
  parts.create.addEventListener('click', () => submit());
  sheet.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !parts.create.hidden && !parts.create.disabled) {
      event.preventDefault();
      submit();
    }
  });
}

function say(text, bad = false) {
  parts.message.textContent = text;
  parts.message.classList.toggle('text-bad', bad);
}

function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(preview, 250);
}

const fields = () => ({
  jd_text: parts.jd.value,
  to_email: edited.has(parts.to) ? parts.to.value : '',
  title: edited.has(parts.role) ? parts.role.value : '',
  location: edited.has(parts.location) ? parts.location.value : '',
});

async function preview() {
  previewRequest?.abort();
  previewRequest = new AbortController();
  let p;
  try { p = await post('/api/manual/preview', fields(), { signal: previewRequest.signal }); }
  catch { return; }   // aborted by newer typing
  if (p.ok === false) { say('Could not read the job description.', true); return; }
  if (p.short) { say(parts.jd.value.trim() ? 'This looks too short for a full job description.' : ''); showDuplicate(null); return; }
  if (!edited.has(parts.to)) parts.to.value = p.to_email || '';
  if (!edited.has(parts.phone)) parts.phone.value = p.phone || '';
  if (!edited.has(parts.role)) parts.role.value = p.title || '';
  if (!edited.has(parts.location)) parts.location.value = p.location || '';
  if (p.blocked) say(`${p.to_email} is on your Blocked list (“${p.blocked}”).`, true);
  else if (!p.valid_to) say('No recruiter email found in the job description: type it in.', true);
  else say('');
  parts.create.disabled = Boolean(p.blocked);
  showDuplicate(p.duplicate);
}

// A duplicate gets a loud warning and two ways forward, both ending in a draft you review: add it anyway, or replace
// the earlier email when that one hasn't gone out.
function showDuplicate(duplicate) {
  const box = parts.duplicate;
  box.hidden = !duplicate;
  parts.create.hidden = Boolean(duplicate);
  if (!duplicate) return;
  box.querySelector('.notice__title').textContent = duplicate.headline;
  box.querySelector('.notice__note').textContent = duplicate.error;
  const actions = box.querySelector('.notice__actions');
  actions.replaceChildren();
  const button = (label, className, title, onClick) => {
    const b = el('button', { type: 'button', className: `btn btn--small ${className}`, title }, label);
    b.addEventListener('click', onClick);
    actions.append(b);
  };
  button('Add Anyway', 'btn--primary', `Add it to Ready as a separate email (#${duplicate.prior_id} stays as it is). You approve it before it goes out.`,
    () => submit('force'));
  if (duplicate.replaceable) {
    button('Replace and Add', '', `Skip #${duplicate.prior_id} and use this job description instead, matched against your current resumes`, async () => {
      if (await confirm(`Skip #${duplicate.prior_id} and use this job description instead? It goes to Ready for you to approve.`, { ok: 'Replace' })) submit('replace');
    });
  }
}

async function submit(mode = '') {
  const buttons = [parts.create, ...parts.duplicate.querySelectorAll('button')];
  for (const b of buttons) b.disabled = true;
  say('Matching resumes…');
  const reply = await post('/api/manual', {
    ...fields(), to_email: parts.to.value, title: parts.role.value, location: parts.location.value,
    phone: edited.has(parts.phone) ? parts.phone.value : '',   // one Runner read is not yours: don't pin it
    replace: mode === 'replace', force: mode === 'force',
  });
  for (const b of buttons) b.disabled = false;
  if (reply.ok && reply.duplicate) { say(''); showDuplicate(reply); return; }   // a duplicate appeared since the preview
  if (!reply.ok) { say(reply.error || 'Could not add it.', true); return; }
  // Finishing this draft should return you to the one you were on, not its neighbour in the list.
  const back = document.querySelector('.draft-item[aria-selected="true"]')?.dataset.id;
  location.href = `/queue?open=${reply.app_id}${back ? `&back=${back}` : ''}`;
}

export function openPasteSheet(text = '') {
  if (!sheet) build();
  edited.clear();
  for (const field of [parts.to, parts.phone, parts.role, parts.location]) field.value = '';
  parts.jd.value = text;
  parts.jd.scrollTop = 0;
  parts.duplicate.hidden = true;
  parts.create.hidden = false;
  parts.create.disabled = false;
  say('');
  if (!sheet.open) sheet.showModal();
  (text ? parts.create : parts.jd).focus();
  if (text) preview();
}

document.addEventListener('paste', (event) => {
  if (typingIn(event.target) || dialogOpen()) return;
  const text = event.clipboardData?.getData('text/plain') ?? '';
  if (text.trim().length < 80) return;   // a word or a link, not a job description
  event.preventDefault();
  openPasteSheet(text);
});
document.addEventListener('click', (event) => { if (closest(event.target, '[data-open-paste]')) openPasteSheet(); });
if (new URLSearchParams(location.search).has('paste')) openPasteSheet();
