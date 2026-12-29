// What happens to an email you approve: it is sent, saved to your mailbox's Drafts, or (dry run) goes nowhere.
import { getState, logEvent, setState } from './db.js';

// Dry run: everything runs except the actual send. Off until Settings, ⌘K or first-run setup turns it on.
export const isDryRun = () => getState('dry_run') === '1';
export function setDryRun(on) {
  setState('dry_run', on ? '1' : '0');
  logEvent('info', on ? 'dry_run_on' : 'dry_run_off', null, on ? 'Dry run turned on: nothing will be sent' : 'Dry run turned off: emails really go out');
}

/** 'send', or 'drafts': approved emails go to your mailbox's Drafts instead of out. */
export const deliveryMode = () => getState('delivery_mode', 'send');
function setDeliveryMode(mode) {
  setState('delivery_mode', mode);
  logEvent('info', 'delivery_mode', null, mode === 'drafts' ? 'Drafts mode on: approved emails are saved to Drafts, not sent' : 'Drafts mode off: approved emails are sent');
}

// The two above as the one choice Settings offers: 'send', 'drafts' or 'dry'. Dry run wins while it is on.
export const deliveryChoice = () => (isDryRun() ? 'dry' : deliveryMode());
/** The choice as it will be saved; throws when it isn't one. */
export function checkDeliveryChoice(choice) {
  if (!['send', 'drafts', 'dry'].includes(choice)) throw new Error('Choose what happens to an approved email.');
  return choice;
}
export function setDeliveryChoice(choice) {
  checkDeliveryChoice(choice);
  if (isDryRun() !== (choice === 'dry')) setDryRun(choice === 'dry');
  if (choice !== 'dry' && deliveryMode() !== choice) setDeliveryMode(choice);
}
