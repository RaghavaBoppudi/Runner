// A GitHub-style grid of day squares: how many applications went out (status 'sent') each day, from the week of the
// first send to today. Columns are weeks (Sunday at the top), oldest on the left. Intensity is relative to the busiest
// day, in four steps, the way GitHub buckets its own graph, so one very heavy day doesn't wash every other day out.
//
// The grid sits at the foot of the page column and only grows rightward as history piles up; once it is wider than
// the column it scrolls, opening on the newest week (public/js/ui/activity-heatmap.js). Picking a day shows its count
// below the grid without a round trip: each day's numbers are on its button.
import { db } from '../../core/db.js';
import { fmtLocal } from '../../core/time.js';
import { dayLabel, fmtN, ymd } from '../format.js';
import { EL, action, esc, plural } from '../html.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['', 'Mon', '', 'Wed', '', 'Fri', ''];

/** Every day from the Sunday before the first send through today, with that day's send count. */
function dailySends() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const first = db.prepare(`SELECT MIN(created_at) AS d FROM applications WHERE status = 'sent'`).get().d;
  const start = first ? new Date(`${first.slice(0, 10)}T00:00:00`) : new Date(today);
  start.setDate(start.getDate() - start.getDay());
  const byDay = new Map(db.prepare(`SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS n FROM applications WHERE status = 'sent' AND created_at >= ? GROUP BY d`)
    .all(fmtLocal(start)).map((r) => [r.d, r.n]));
  const days = [];
  for (const d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) days.push({ date: ymd(d), n: byDay.get(ymd(d)) ?? 0 });
  return days;
}

/**
 * A month label per week column: the first column always gets one, after that only a column holding the 1st of a new
 * month, as GitHub does, so labels never repeat or crowd.
 */
function monthLabels(weeks) {
  let last = null;
  return weeks.map((week, i) => {
    const day = i === 0 ? week[0] : week.find((d) => d.date.endsWith('-01'));
    const month = day && Number(day.date.slice(5, 7));
    if (!month || month === last) return '';
    last = month;
    return MONTHS[month - 1];
  });
}

export function activityHeatmap() {
  const days = dailySends();
  const max = Math.max(1, ...days.map((d) => d.n));
  const level = (n) => (n === 0 ? 0 : n >= max * 0.75 ? 4 : n >= max * 0.5 ? 3 : n >= max * 0.25 ? 2 : 1);
  const total = days.reduce((sum, d) => sum + d.n, 0);
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));

  const cell = (d) => {
    const label = `${plural(d.n, 'application')} sent on ${dayLabel(d.date)}`;
    return `<button type="button" class="activity__day" data-level="${level(d.n)}" aria-pressed="false" aria-label="${esc(label)}" title="${esc(label)}" ${action('pickActivityDay', EL)}></button>`;
  };
  const summary = `${fmtN(total)} ${total === 1 ? 'application' : 'applications'} sent since ${dayLabel(days[0].date)}`;

  return `<section class="activity" aria-label="Activity">
  <p class="visually-hidden">${esc(summary)}</p>
  <div class="activity__scroller">
    <div class="activity__graph">
      <div class="activity__months" aria-hidden="true">${monthLabels(weeks).map((m) => `<span>${m}</span>`).join('')}</div>
      <div class="activity__weekdays" aria-hidden="true">${WEEKDAYS.map((d) => `<span>${d}</span>`).join('')}</div>
      <div class="activity__weeks">${weeks.map((w) => `<div class="activity__week">${w.map(cell).join('')}</div>`).join('')}</div>
    </div>
  </div>
  <div class="activity__footer">
    <p class="activity__detail" aria-live="polite"></p>
    <span class="activity__legend" aria-hidden="true">Less ${[0, 1, 2, 3, 4].map((l) => `<i class="activity__swatch" data-level="${l}"></i>`).join('')} More</span>
  </div>
</section>`;
}
