// Home: a greeting, the runner, and a glass tile for each section, with a count where one is useful. The activity
// heatmap follows, from layout.js. Everything fits on one screen of an ordinary window.
import { config } from '../../core/config.js';
import { submissionRows } from '../../gmail/submissions/rows.js';
import { greeting } from '../components/greeting.js';
import { SECTIONS } from '../components/sidebar.js';
import { fmtN } from '../format.js';
import { esc } from '../html.js';
import { icon } from '../icons.js';
import { counts, recruiterRoster } from '../queries.js';

function tile(section, { n, note }) {
  return `<li><a class="tile" href="${section.href}">
  <span class="tile__label">${icon(section.icon)}${esc(section.label)}</span>
  ${n == null ? '' : `<span class="tile__metric">${fmtN(n)}</span>`}
  <span class="tile__note">${note}</span>
</a></li>`;
}

export function homePage() {
  const c = counts();
  const facts = {
    queue: { n: c.pending, note: 'waiting on you' },
    sent: { n: c.queue.sentToday, note: 'sent today' },
    boards: { note: 'Open a job board' },
    recruiters: { n: recruiterRoster().people.length, note: 'in your list' },
    submissions: { n: submissionRows().rows.length, note: 'on record' },
  };
  return `<div class="home">
<h1 class="home__greeting">${esc(greeting(config.senderName, new Date().getHours()))}</h1>
<div class="home__sun"><img class="home__runner" src="/static/images/runner.svg" alt="" width="499" height="557"></div>
<ul class="tiles" role="list">${SECTIONS.map((s) => tile(s, facts[s.page])).join('')}</ul>
</div>`;
}
