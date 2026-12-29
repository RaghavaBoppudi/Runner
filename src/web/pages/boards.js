// Boards: the boards on the left, the open one beside it, drawn like Settings (components/panes.js). Dice shows the jobs
// Runner read and matched for you, then its searches; every other board shows its searches. A plain click on one asks
// the server to open it in Firefox (/api/open-board), which can only open one of these fixed links, by index.
import { config } from '../../core/config.js';
import { diceApplyList } from '../../sources/dice/apply.js';
import { postingTools } from '../components/page-tools.js';
import { panes } from '../components/panes.js';
import { footnote, group } from '../components/settings-list.js';
import { statusLine } from '../components/status-line.js';
import { action, esc, EVENT } from '../html.js';
import { icon } from '../icons.js';
import { diceJobs } from './boards/dice-jobs.js';
import { BOARDS, OPENS_IN_FIREFOX } from './boards/searches.js';

const searchRow = ({ label, url, index }) =>
  `<a class="setting setting--link" href="${esc(url)}" target="_blank" rel="noopener noreferrer" ${action('openBoard', EVENT, index)} title="${OPENS_IN_FIREFOX}"><span class="setting__text">${esc(label)}</span>${icon('external')}</a>`;

const searches = (board) => group({
  title: `Search ${esc(board.name)}`, aside: esc(board.sub),
  body: board.searches.map(searchRow).join('') + footnote(esc(board.note)),
});

export function boardsPage() {
  const dice = config.diceWatch ? diceApplyList() : null;
  return panes({
    title: 'Boards',
    tools: statusLine() + postingTools(),
    list: BOARDS.map((board) => {
      const jobs = board.id === 'dice' ? dice : null;
      return { id: board.id, label: board.name, count: jobs?.rows.length, body: (jobs ? diceJobs(jobs) : '') + searches(board) };
    }),
  });
}
