// ⌘K: go anywhere, run any action, or search everything (emails, names, phones, companies, job numbers).
// A combobox over a listbox: ↑ ↓ move, Return runs, Esc closes.
import { closest, el } from '../core/dom.js';
import { post, testSend } from './common-actions.js';
import { closeDialog } from './dialogs.js';
import { openPasteSheet } from './paste-sheet.js';
import { scanGmail } from './gmail-scan.js';
import { refreshAll, rescanResumes } from './refresh.js';
import { toggleTheme } from './theme.js';

const flag = (name) => document.body.dataset[name] === '1';
const go = (href) => () => { location.href = href; };

let dialog = null;
let input = null;
let list = null;
let shown = [];
let active = 0;

// [label, shortcut hint, run]
function commands() {
  const closeThen = (fn) => () => { closeDialog(dialog); fn(); };
  return [
    ['New email from a job description', '', () => { dialog.close(); openPasteSheet(); }],   // one sheet straight to the other
    ['Drafts', '', go('/queue')],
    ['Sent', '', go('/sent')],
    ['Boards', '', go('/boards')],
    ['Recruiters', '', go('/recruiters')],
    ['Submissions (RTRs)', '', go('/submissions')],
    ['Settings', '', go('/settings')],
    ['Log', '', go('/logs')],
    ['Postings read from nvoids', '', go('/scraped')],
    ['Sent_History.md', '', go('/history')],
    ['Check for new postings', '', closeThen(refreshAll)],
    ['Scan Gmail', '', closeThen(scanGmail)],
    ['Rescan resumes', '', closeThen(() => rescanResumes(null))],
    [flag('sendPaused') ? 'Resume sending' : 'Pause sending', '', () => post('/api/pause-sending', { on: !flag('sendPaused') })],
    [flag('dryRun') ? 'Turn dry run off (really send)' : 'Turn dry run on (send nothing)', '', () => post('/api/dry-run', { on: !flag('dryRun') })],
    [flag('watcherPaused') ? 'Resume the nvoids watcher' : 'Pause the nvoids watcher', '', () => post('/api/pause-watcher', { on: !flag('watcherPaused') })],
    ['Send a test email to yourself…', '', closeThen(() => testSend(null))],
    ['Switch Light / Dark', '', closeThen(toggleTheme)],
    ['Export sent emails (CSV)', '', go('/export/applications.csv')],
    ['Export postings (CSV)', '', go('/export/jobs.csv')],
    ['Export log (CSV)', '', go('/export/events.csv')],
    ['Export recruiters with phones (CSV)', '', go('/export/recruiters.csv')],
    ['Export submissions (CSV)', '', go('/export/submissions.csv')],
  ];
}

function build() {
  input = el('input', { type: 'text', className: 'palette__input', placeholder: 'Search emails, recruiters, phones, jobs… or type a command', autocomplete: 'off' });
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-controls', 'palette-list');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-label', 'Command or search');
  list = el('ul', { id: 'palette-list', className: 'palette__list' });
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Commands');
  dialog = el('dialog', { className: 'palette' }, input, list);
  dialog.setAttribute('aria-label', 'Search and commands');
  document.body.append(dialog);

  input.addEventListener('input', render);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (shown.length) { active = (active + (event.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length; paint(); }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      shown[active]?.[2]();
    }
  });
  list.addEventListener('click', (event) => {
    const option = closest(event.target, '[role="option"]');
    if (option) shown[Number(option.dataset.index)][2]();
  });
  list.addEventListener('pointermove', (event) => {
    const option = closest(event.target, '[role="option"]');
    if (option && Number(option.dataset.index) !== active) { active = Number(option.dataset.index); paint(); }
  });
}

function render() {
  const query = input.value.trim();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  shown = commands().filter(([label]) => words.every((w) => label.toLowerCase().includes(w)));
  if (query) shown.push([`Search for “${query}”`, '↩', go(`/search?q=${encodeURIComponent(query)}`)]);
  active = 0;
  list.replaceChildren(...shown.map(([label, hint], i) => {
    const option = el('li', { id: `palette-${i}`, className: 'palette__option' }, label);
    option.dataset.index = String(i);
    option.setAttribute('role', 'option');
    if (hint) option.append(el('kbd', { className: 'palette__hint' }, hint));
    return option;
  }));
  paint();
}

function paint() {
  list.querySelectorAll('[role="option"]').forEach((option, i) => {
    const on = i === active;
    option.setAttribute('aria-selected', String(on));
    if (on) option.scrollIntoView({ block: 'nearest' });
  });
  if (shown.length) input.setAttribute('aria-activedescendant', `palette-${active}`);
  else input.removeAttribute('aria-activedescendant');
}

function openPalette(query = '') {
  if (!dialog) build();
  input.value = query;
  render();
  dialog.showModal();
  input.focus();
}

document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); openPalette(); }
});
document.addEventListener('click', (event) => { if (closest(event.target, '[data-open-palette]')) openPalette(); });
