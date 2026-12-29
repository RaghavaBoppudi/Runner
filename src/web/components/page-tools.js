// The buttons that bring one page up to date, beside its title: Refresh and Rescan on Drafts and Boards, Scan Gmail on
// Recruiters and Submissions. ⌘K runs all three from anywhere. What they report is said in the status line (status-line.js).
import { config, emailConfigured } from '../../core/config.js';
import { rematchStatus } from '../../drafts/rematch.js';
import { scanStatus } from '../../gmail/scan.js';
import { action, EL, swapLabel } from '../html.js';
import { icon } from '../icons.js';

const button = ({ data, run, busy = false, glyph, name, label, detail }) =>
  `<button type="button" class="btn btn--small page-tool" ${data} ${run}${busy ? ' disabled aria-busy="true"' : ''} aria-label="${name}" title="${detail}">${icon(glyph)}${label}</button>`;

const refresh = () => button({ data: 'data-refresh', run: action('refreshAll', EL), glyph: 'refresh', name: 'Refresh',
  label: swapLabel('Refresh', 'Refreshing…'), detail: 'Check nvoids and Dice for new postings' });
const rescan = () => button({ data: 'data-rescan', run: action('rescanResumes', EL), busy: rematchStatus().running, glyph: 'rescan', name: 'Rescan resumes',
  label: '<span>Rescan</span>', detail: 'Rescan resumes: match every waiting draft and Dice posting against your resume folder again' });

/** For a page of postings (Drafts, Boards). */
export const postingTools = () => refresh() + rescan();

/** For a page read from your mail (Recruiters, Submissions). Nothing with another mail provider: Runner can't read it. */
export const mailTools = () => (config.mail.id === 'gmail' && emailConfigured()
  ? button({ data: 'data-gmail-scan', run: action('scanGmail'), busy: scanStatus().scanning, glyph: 'mail', name: 'Scan Gmail',
    label: '<span>Scan Gmail</span>', detail: 'Read new mail for recruiters, submissions and the locations you mentioned' }) : '');
