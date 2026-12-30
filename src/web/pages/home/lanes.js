// The five lanes on Home, in the order a job moves through Runner: Boards, Drafts, Sent, Recruiters, Submissions. Each
// has its count and the newest thing in it.
import { config } from '../../../core/config.js';
import { diceApplyList } from '../../../sources/dice/apply.js';
import { lastToWrite } from '../../../gmail/conversations.js';
import { submissionRows } from '../../../gmail/submissions/rows.js';
import { cleanTitle, fmtN, shortWhen } from '../../format.js';
import { esc, joinParts } from '../../html.js';
import { icon } from '../../icons.js';
import { nextDraft } from '../queue.js';
import { counts, lastSent, recruiterName, recruiterRoster } from '../../queries.js';
import { SECTIONS } from '../../components/sidebar.js';

const newest = (label, text) => `<span class="lane__label">${esc(label)}</span><span class="lane__text">${esc(text)}</span>`;

function boards() {
  const jobs = config.diceWatch ? diceApplyList().rows : null;
  return { n: jobs?.length, note: jobs ? 'Dice jobs to apply to' : 'Open a job board', latest: jobs?.[0] && newest('Newest', cleanTitle(jobs[0].title)) };
}

function drafts(c) {
  const next = c.pending ? nextDraft() : null;
  return { n: c.pending, note: 'waiting on you',
    latest: next && newest(joinParts(['Next up', next.match != null && `${next.match}% match`], ', '), next.title) };
}

function sent({ queue }) {
  const last = lastSent();
  return { n: queue.sentToday, note: 'sent today', latest: last && newest(joinParts(['Last sent', shortWhen(last.sent_at)], ', '), cleanTitle(last.title)) };
}

function recruiters() {
  const reply = lastToWrite();
  return { n: recruiterRoster().people.length, note: 'in your list',
    latest: reply && newest(`Last reply, ${shortWhen(reply.last_at)}`, recruiterName(reply.address) || reply.address) };
}

function submissions() {
  const { rows } = submissionRows();
  return { n: rows.length, note: 'on record', latest: rows[0] && newest(joinParts(['Latest', shortWhen(rows[0].last_at)], ', '), rows[0].sender_name || rows[0].sender) };
}

const LANES = { boards, queue: drafts, sent, recruiters, submissions };

function lane(section, { n, note, latest }) {
  return `<li><a class="lane" href="${section.href}">
  <span class="lane__edge">${icon(section.icon)}</span>
  <span class="lane__slide">
    <span class="lane__count">${n == null ? '' : fmtN(n)}</span>
    <span class="lane__name"><span class="lane__title">${icon(section.icon)}${esc(section.label)}</span><span class="lane__note">${note}</span></span>
    <span class="lane__latest">${latest || ''}</span>
  </span>
</a></li>`;
}

export function homeLanes() {
  const c = counts();
  return `<ul class="lanes" role="list">${Object.entries(LANES).map(([page, facts]) => lane(SECTIONS.find((s) => s.page === page), facts(c))).join('')}</ul>`;
}
