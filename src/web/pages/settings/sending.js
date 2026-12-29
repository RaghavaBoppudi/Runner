// Settings → Sending: what happens to an email you approve, the limits on how many go out, and who is copied.
import { config } from '../../../core/config.js';
import { deliveryChoice } from '../../../core/delivery.js';
import { getCcEmails } from '../../../mail/cc.js';
import { footnote, group, row } from '../../components/settings-list.js';
import { esc, plural, toggle } from '../../html.js';
import { icon } from '../../icons.js';
import { count, counts } from '../../queries.js';
import { field } from './controls.js';

const CHOICES = () => ({
  send: ['Send it', 'Runner sends it for you, one at a time, paced like a person.'],
  drafts: [`Save to ${config.mail.name} Drafts`, `Runner saves it to your ${config.mail.name} Drafts for you to send yourself.`],
  dry: ['Dry run', 'Practice: every step runs, but nothing is really sent.'],
});

/** One menu for three outcomes that exclude each other, instead of two switches that can disagree. */
function whenApproved() {
  const now = deliveryChoice();
  const options = Object.entries(CHOICES()).map(([value, [label]]) => `<option value="${value}"${value === now ? ' selected' : ''}>${esc(label)}</option>`).join('');
  return row({
    label: '<label for="set-delivery">What Runner does with each one</label>',
    detail: `<span id="set-delivery-note" role="status">${esc(CHOICES()[now][1])}</span>`,
    control: `<span class="select"><select id="set-delivery" data-setting="delivery" aria-describedby="set-delivery-note" autocomplete="off">${options}</select></span>`,
  });
}

function approved(queue) {
  const stuck = count(`SELECT COUNT(*) n FROM applications WHERE status = 'sending'`);
  return group({
    title: 'After you approve',
    body: row({ label: 'Send approved emails', detail: queue.paused ? 'Paused: approved emails wait in the queue.' : 'Turn off to keep them waiting in the queue.',
      control: toggle({ on: !queue.paused, name: 'sending', label: 'Send approved emails' }) })
      + whenApproved()
      + (stuck ? row({ label: 'Stuck sends', ok: false, detail: `${plural(stuck, 'email')} stuck in “sending”` }) : ''),
  });
}

const limits = (queue) => group({
  title: 'Limits',
  body: field({ key: 'dailySendCap', label: 'Emails a day', type: 'number', unit: 'emails', attrs: ' min="0" max="2000"', detail: `${queue.dailyCapSentToday} sent today. Jobs you paste yourself don’t count.` })
    + field({ key: 'maxPerRecipientPerDay', label: 'To one recruiter in a day', type: 'number', unit: 'emails', attrs: ' min="1" max="50"' })
    + field({ key: 'maxPerRecipientPerWeek', label: 'To one recruiter in a week', type: 'number', unit: 'emails', attrs: ' min="1" max="100"' })
    + field({ key: 'duplicateWindowDays', label: 'Same job, same recruiter', type: 'number', unit: 'days', detail: 'Hold a repeat sent within this many days. 1 covers today and yesterday.', attrs: ' min="0" max="365"' }),
});

function copied() {
  const cc = getCcEmails();
  const chip = (e) => `<span class="chip" data-cc="${esc(e)}">${esc(e)}<button type="button" class="chip__remove" data-cc-remove aria-label="Remove ${esc(e)}">${icon('close')}</button></span>`;
  return group({
    title: 'Cc on every email',
    body: `<div class="chip-field" id="cc-field">${cc.map(chip).join('')}`
      + `<input type="email" id="cc-add" placeholder="${cc.length ? 'Add another…' : 'name@example.com'}" aria-label="Add a Cc address" aria-describedby="cc-message" autocomplete="off"></div>`
      + footnote('<span id="cc-message" role="status">Press Return after each address.</span>'),
  });
}

export function sendingPane() {
  const { queue } = counts();
  return approved(queue) + limits(queue) + copied();
}
