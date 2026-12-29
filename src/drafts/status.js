// Where a drafted email is in its life: waiting on you, in line, sent or dropped.

// Where an email is, in the words on screen: the Queue's sections (New, Needs attention, Ready, Queued) and Sent.
const WHERE = {
  draft: 'in Ready, waiting for you to approve', held: 'in Needs attention (held, not sent)', failed: 'in Needs attention (its send failed)',
  queued: 'approved and in Queued, waiting to send', sending: 'being sent right now', sent: 'already sent',
  skipped: 'skipped', expired: 'expired: approved but never sent',
};
export const whereIs = (status) => WHERE[status] ?? status;
// Open: waiting on you (Ready or Needs attention), so it can still be edited, approved or skipped.
const OPEN_STATUSES = new Set(['draft', 'held', 'failed']);
export const isOpen = (status) => OPEN_STATUSES.has(status);
/** On the Drafts page: open, or approved and in line. */
export const inQueue = (status) => isOpen(status) || status === 'queued';
/** Out, or going out this second: too late to change or replace. */
export const isSent = (status) => status === 'sent' || status === 'sending';

/** The fields that say why an email is held, emptied: for an email that leaves Needs attention. */
export const NO_HOLD = { hold_kind: null, hold_reason: null, todays_folder: null };
