// Settings → Job sources: which sites Runner watches, and how old a posting may be.
import { config } from '../../../core/config.js';
import { getState } from '../../../core/db.js';
import { recentSql, windowHours, windowOn } from '../../../core/listing-window.js';
import { breakerState, pollActivity } from '../../../sources/nvoids/watcher.js';
import { watcherPaused } from '../../../sources/paused.js';
import { group, row } from '../../components/settings-list.js';
import { minutesSince } from '../../format.js';
import { action, EL, plural, toggle } from '../../html.js';
import { count } from '../../queries.js';
import { field } from './controls.js';

const ago = (minutes) => (minutes < 1 ? 'just now' : `${minutes} min ago`);

/** When nvoids was last read; and, only when something is actually wrong, why: failed checks, or a layout change nvoids made. */
function nvoids() {
  const paused = watcherPaused();
  const last = getState('last_poll_at', '');
  const checked = getState('last_poll_ok', '1') === '1';
  const age = minutesSince(last);
  const breaker = breakerState();
  let detail = 'Paused: no new postings are read.';
  if (!paused && !last) detail = 'Not checked yet.';
  else if (!paused) {
    detail = `Checked every minute, last ${ago(age)}`;
    if (!checked && breaker.until > Date.now()) detail += `. ${plural(breaker.failures, 'check')} failed, trying again at ${new Date(breaker.until).toLocaleTimeString()}`;
    else if (!checked) detail += `. The last ${plural(breaker.failures || 1, 'check')} failed`;
    if (getState('nvoids_layout', '') === 'old') detail += '. nvoids is on its old page layout, handled';
    detail += '.';
  }
  return row({ label: 'nvoids', detail, ok: paused || (age !== null && age < 10 && checked), control: toggle({ on: !paused, name: 'watchNvoids', label: 'Watch nvoids' }) });
}

const dice = () => row({
  label: 'Dice', detail: config.diceWatch ? 'Checked every 20 minutes. Jobs with no recruiter email go to Boards.' : 'Off: Dice is not read.',
  control: toggle({ on: config.diceWatch, name: 'diceWatch', label: 'Watch Dice' }),
});

/** Recent listings only (src/core/listing-window.js), and Catch Up to read the whole window from nvoids now. */
function age() {
  const hours = windowHours();
  if (!windowOn()) {
    return group({ title: 'Age of postings', body: row({ label: 'Recent postings only', detail: 'Off: every posting shows, however old.', control: toggle({ on: false, name: 'recentListings', label: 'Recent postings only' }) }) });
  }
  const recent = recentSql('j.');
  const hidden = count(`SELECT COUNT(*) n FROM applications a JOIN jobs j ON j.id = a.job_id
      WHERE a.status = 'draft' AND j.source IS NOT 'manual' AND NOT ${recent.sql}`, ...recent.params);
  const { backfilling } = pollActivity();
  return group({
    title: 'Age of postings',
    body: row({ label: 'Recent postings only', detail: `Older drafts and Dice jobs are hidden, not skipped.${hidden ? ` ${plural(hidden, 'draft')} hidden now.` : ''}`,
      control: toggle({ on: true, name: 'recentListings', label: 'Recent postings only' }) })
      + field({ key: 'listingWindowHours', label: 'Oldest to show', type: 'number', unit: 'hours', attrs: ' min="1" max="720"' })
      + row({ label: 'Catch up on nvoids', detail: backfilling ? 'Reading now, a few minutes. New drafts appear as they’re made.' : `Reads any postings from the last ${hours} hours missed while this Mac was off.`,
        control: `<button type="button" class="btn btn--small" ${action('post', '/api/backfill', {}, EL)}${backfilling ? ' disabled' : ''}>Catch Up</button>` })
      + (backfilling ? '<span hidden data-reload-after="8000"></span>' : ''),
  });
}

export const sourcesPane = () => group({ title: 'Watch for new postings', body: nvoids() + dice() }) + age();
