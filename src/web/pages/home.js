// Home: a tile for each section, with a count where one is useful.
import { submissionRows } from '../../gmail/submissions/rows.js';
import { fmtN } from '../format.js';
import { esc } from '../html.js';
import { icon } from '../icons.js';
import { SECTIONS } from '../layout.js';
import { counts, recruiterRoster } from '../queries.js';

export function homePage() {
  const c = counts();
  const metric = { queue: c.pending, sent: c.queue.sentToday, recruiters: recruiterRoster().people.length, submissions: submissionRows().rows.length };
  const metricLabel = { queue: 'waiting on you', sent: 'sent today', recruiters: 'recruiters', submissions: 'RTRs' };
  return `<h1 class="visually-hidden">Runner</h1>
<ul class="tiles" role="list">${SECTIONS.map((s) => `<li><a class="card tile" href="${s.href}">
  <span class="tile__icon">${icon(s.icon)}</span>
  <span class="tile__label">${esc(s.label)}</span>
  ${metric[s.page] != null ? `<span class="tile__metric">${fmtN(metric[s.page])}<span class="visually-hidden"> ${metricLabel[s.page]}</span></span>` : ''}
</a></li>`).join('')}</ul>`;
}
