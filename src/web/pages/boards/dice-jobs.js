// Boards → Dice: the Dice jobs Runner read and matched that have no recruiter email, for you to apply to there.
import { getState } from '../../../core/db.js';
import { appliedOnDice, emailedElsewhere } from '../../../drafts/same-job.js';
import { libraryNames, liveRanking, rankingOf } from '../../../matching/ranking.js';
import { companyDomain } from '../../../recruiters/address.js';
import { footnote, group } from '../../components/settings-list.js';
import { cleanTitle, jobLocation, monthDay, postedWhen } from '../../format.js';
import { action, EL, esc, EVENT, joinParts, plural } from '../../html.js';
import { OPENS_IN_FIREFOX } from './searches.js';

/** "Posted 11 times since Dec 9", and for a repost of a job you dealt with, what you did. */
function repostLine(job) {
  const times = job.times > 1 ? `Posted ${plural(job.times, 'time')} since ${monthDay(new Date(job.first_posted))}` : '';
  const did = job.handled ? `You ${job.handled.status === 'applied_site' ? 'applied' : 'skipped it'} on ${monthDay(job.handled.updated_at)}` : '';
  return joinParts([did, times]);
}

const andMore = (list) => (list.length > 1 ? ` and ${plural(list.length - 1, 'other')}` : '');

/** The same client job through another vendor: said, never hidden, because it is also a separate chance. */
function otherVendorLine(job) {
  const emails = emailedElsewhere(job), applied = appliedOnDice(job).filter((j) => j.company !== job.company);
  return joinParts([
    emails.length && `<a href="/sent?open=${emails[0].id}">Similar job emailed to ${esc(companyDomain(emails[0].to_email) || emails[0].to_email)}</a> on ${monthDay(emails[0].sent_at)}${andMore(emails)}`,
    applied.length && `Similar job applied to on Dice through ${esc(applied[0].company || 'another vendor')} on ${monthDay(applied[0].updated_at)}${andMore(applied)}`,
  ]);
}

// done: 'applied' (Undo) or 'skipped' (Restore): a finished row, with its one way back.
function diceRow(job, done, names) {
  const best = done ? null : liveRanking(rankingOf(job), names)[0];   // never a resume deleted since it was matched
  const meta = joinParts([job.company, jobLocation(job), postedWhen(job), job.apply_kind === 'easy' ? 'Easy Apply' : 'Apply on company site'].map((p) => p && esc(p)));
  const details = done ? [] : [repostLine(job), otherVendorLine(job)].filter(Boolean).map((line) => `<span class="setting__detail">${line}</span>`);
  const resume = best && !done
    ? `<span class="dice-job__resume"><button type="button" class="btn btn--small btn--ghost" title="Show this resume in Finder" ${action('post', `/api/dice/${job.id}/resume`, {}, EL)}>${esc(best.folder)}</button><span class="muted">${best.score}% match</span></span>`
    : '';
  const actions = done
    ? `<button type="button" class="btn btn--small btn--ghost" title="${done === 'skipped' ? 'Put it back in Apply on Dice' : 'Not applied after all: back in Apply on Dice'}" ${action('post', `/api/dice/${job.id}/undo`, {}, EL)}>${done === 'skipped' ? 'Restore' : 'Undo'}</button>`
    : `<button type="button" class="btn btn--small btn--ghost" ${action('post', `/api/dice/${job.id}/skip`, {}, EL)}>Skip</button><button type="button" class="btn btn--small" ${action('post', `/api/dice/${job.id}/applied`, {}, EL)}>Applied</button>`;
  return `<div class="setting dice-job">
  <span class="setting__text"><a href="${esc(job.url)}" target="_blank" rel="noopener noreferrer" ${action('openDice', EVENT, job.id)} title="${OPENS_IN_FIREFOX}">${esc(cleanTitle(job.title))}</a><span class="setting__detail">${meta}</span>${details.join('')}</span>
  ${resume}<span class="dice-job__actions">${actions}</span>
</div>`;
}

const finished = (label, list, kind, names) => (list.length
  ? `<details class="disclosure"><summary>${label} (${list.length})</summary>${list.map((j) => diceRow(j, kind, names)).join('')}</details>` : '');

/** list: what diceApplyList() returned. */
export function diceJobs({ rows, reposts, applied, skipped }) {
  const names = libraryNames();
  const last = getState('dice_last_poll_at');
  return group({
    title: 'To apply on Dice', aside: last ? `Checked ${esc(last.slice(11, 16))}` : 'First check runs a minute after Runner starts',
    body: (rows.length ? rows.map((j) => diceRow(j, false, names)).join('') : footnote('Nothing to apply to right now.'))
      + finished('Posted again after you applied or skipped', reposts, false, names)
      + finished('Applied today', applied, 'applied', names)
      + finished('Skipped', skipped, 'skipped', names)
      + footnote('Jobs with a recruiter email go to Drafts instead.'),
  });
}
