// Sent history: Sent_History.md, newest entry first. The file grows with every send, so the page shows a page of
// entries at a time and the whole file is a download away.
import { existsSync, readFileSync } from 'node:fs';
import { HISTORY_PATH } from '../../mail/history.js';
import { pageAnchor, pageSize, rowsCard, showOlder, titleBar } from '../components/lists.js';
import { fmtN } from '../format.js';
import { esc } from '../html.js';

const STEP = 30;

export function historyPage({ limit = 0 } = {}) {
  const max = pageSize(limit, STEP, 3000);
  const text = existsSync(HISTORY_PATH) ? readFileSync(HISTORY_PATH, 'utf8') : '';
  const entries = text.split(/\n(?=## )/).slice(1).reverse();   // the first piece is the file's header
  const shown = entries.slice(0, max);
  return titleBar('Sent history', '<a class="btn btn--small" href="/history/raw" download>Download Sent_History.md</a>')
    + `<p class="lede">${entries.length ? `Newest ${fmtN(shown.length)} of ${fmtN(entries.length)} entries · ` : ''}${esc(HISTORY_PATH)}</p>`
    + `<div class="stack">${shown.length
      ? shown.map((e, i) => `<section class="card history-entry"${pageAnchor(i, STEP)}><pre>${esc(e.trim())}</pre></section>`).join('')
      : rowsCard('', 'Nothing sent yet.')}</div>`
    + (entries.length > max ? showOlder(`/history?limit=${max + STEP}`, max, STEP, 'entries') : '');
}
