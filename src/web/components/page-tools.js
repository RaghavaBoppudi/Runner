// The four buttons for the whole app: Rescan resumes, Scan Gmail, Refresh, Settings. They stand at the right end of
// the tab row, drawn like the tabs. What they report is said above them, in the header's first row (layout.js).
import { config, emailConfigured } from '../../core/config.js';
import { rematchStatus } from '../../drafts/rematch.js';
import { scanStatus } from '../../gmail/scan.js';
import { action, EL } from '../html.js';
import { icon } from '../icons.js';

const busyWhen = (busy) => (busy ? ' disabled aria-busy="true"' : '');

/** Busy while a re-match runs, rather than gone, so the buttons and tabs beside it never shift. */
const rescanButton = () =>
  `<button type="button" class="tab-button" data-rescan ${action('rescanResumes', EL)}${busyWhen(rematchStatus().running)} aria-label="Rescan resumes" title="Rescan resumes: re-match every waiting draft and Dice posting against your resume folder">${icon('rescan')}<span>Rescan</span></button>`;

/** Scan Gmail: the one button for everything Runner reads from your mail. It pulses until the scan is done. */
function scanGmailButton() {
  if (config.mail.id !== 'gmail' || !emailConfigured()) return '';
  return `<button type="button" class="tab-button" data-gmail-scan ${action('scanGmail')}${busyWhen(scanStatus().scanning)} aria-label="Scan Gmail" title="Scan Gmail: reads new mail for recruiters, submissions and the locations you mentioned">${icon('mail')}<span>Scan Gmail</span></button>`;
}

/** Settings, and the pages reached from it, which carry a Back link to it. */
const SETTINGS_PAGES = ['settings', 'logs', 'scraped', 'history'];

/** page: which page this is, so Settings is marked as the tabs are. */
export const pageTools = (page) => `<div class="page-tools" role="group" aria-label="Tools">
    ${rescanButton()}
    ${scanGmailButton()}
    <button type="button" class="tab-button" data-refresh ${action('refreshAll', EL)} aria-label="Refresh" title="Check nvoids and Dice for new postings">${icon('refresh')}<span>Refresh</span></button>
    <a class="tab-button" href="/settings"${SETTINGS_PAGES.includes(page) ? ' aria-current="page"' : ''} aria-label="Settings" title="Settings">${icon('settings')}<span>Settings</span></a>
  </div>`;
