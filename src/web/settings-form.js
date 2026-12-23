// What Save on the Settings page does: check every change first, then save them all, or none if one needs fixing.
import { db, logEvent, setDeliveryMode, setDryRun, setState } from '../core/db.js';
import { setWindowOn } from '../core/listing-window.js';
import { checkSetting, storeSettings } from '../core/settings.js';
import { refreshDrafts } from '../drafts/actions.js';
import { checkCcEmails, setCcEmails } from '../mail/cc.js';
import { setSendingPaused } from '../mail/mailer.js';
import { listResumeFiles } from '../matching/resumes.js';
import { plural } from './html.js';

export function setWatcherPaused(on) {
  setState('watcher_paused', on ? '1' : '0');
  logEvent('info', on ? 'watcher_paused' : 'watcher_resumed', null, on ? 'Watcher paused by you' : 'Watcher resumed');
}

// Switches that aren't in setting-defs.js, by the name the page gives them. on: what the switch shows.
const SWITCHES = {
  sending: (on) => setSendingPaused(!on),
  draftsMode: (on) => setDeliveryMode(on ? 'drafts' : 'send'),
  dryRun: setDryRun,
  watchNvoids: (on) => setWatcherPaused(!on),
  recentListings: setWindowOn,
};

/**
 * changes: { name: value } for only what was changed on the page. Returns { note } once everything is saved, or
 * { errors: { name: what to fix } } with nothing saved.
 */
export function saveSettingsForm(changes) {
  const settings = {}, steps = [], errors = {};
  for (const [name, value] of Object.entries(changes)) {
    try {
      if (Object.hasOwn(SWITCHES, name)) {
        if (typeof value !== 'boolean') throw new Error('Turn it on or off.');
        steps.push(() => SWITCHES[name](value));
      } else if (name === 'cc') {
        checkCcEmails(value);
        steps.push(() => setCcEmails(value));
      } else settings[name] = checkSetting(name, value);
    } catch (e) { errors[name] = e.message; }
  }
  if (Object.keys(errors).length) return { errors };

  db.exec('BEGIN');
  try {
    for (const step of steps) step();
    storeSettings(settings);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }

  // Details that sign an email also go into the drafts waiting now (not ones you edited), so what you approve next is current.
  if (Object.keys(settings).some((key) => key.startsWith('sender'))) refreshDrafts({ keepEdited: true });
  return { note: 'resumesDir' in settings ? `Saved. ${plural(listResumeFiles().length, 'resume')} found: click Rescan resumes to re-match waiting drafts.` : 'Settings saved' };
}
