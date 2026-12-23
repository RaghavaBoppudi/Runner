// Runs a Gmail reader in passes for as long as Runner is up: soon again while there is history left to read, then every
// so often. Used by the recruiter audit and by Submissions.
import { config, emailConfigured } from '../core/config.js';
import { getState, logEvent, setState } from '../core/db.js';
import { withAllMail } from './client.js';

/** What went wrong with a read, in words. */
export const readError = (error) => (error.authenticationFailed ? 'Gmail refused the IMAP login' : error.message);

/**
 * label, event:   how it is named in the Log, and the kind of its entries
 * errorKey:       the state key its last error is kept under, for the page to show
 * notConnected:   what Rescan says when Gmail isn't set up
 * pass(client):   one pass, with All Mail open; returns whether there is more to read
 * Gmail only: the passes use Gmail's search syntax.
 */
export function backgroundReader({ label, event, errorKey, notConnected, firstAfterSeconds, catchUpSeconds, idleMinutes, pass }) {
  let running = false;
  let kick = null;   // runs the next pass now; set while the reader is on

  return {
    isRunning: () => running,

    /** The Rescan Gmail button. before: what to do first, once it is sure to run. */
    rescan(before) {
      if (!kick) throw new Error(notConnected);
      if (running) throw new Error('Already reading your Gmail. This page shows its progress.');
      before?.();
      kick();
      return { started: true };
    },

    /** Returns stop(). */
    start() {
      if (config.mail.id !== 'gmail' || !emailConfigured()) return () => {};
      let timer, stopped = false;
      const tick = async () => {
        if (stopped) return;
        running = true;
        let more = false;
        try {
          more = await withAllMail(pass);
          setState(errorKey, '');
        } catch (error) {
          const message = readError(error);
          if (getState(errorKey, '') !== message) logEvent('error', event, null, `${label}: ${message}`);
          setState(errorKey, message);
        } finally {
          running = false;
          if (!stopped) timer = setTimeout(tick, more ? catchUpSeconds * 1000 : idleMinutes * 60_000);
        }
      };
      timer = setTimeout(tick, firstAfterSeconds * 1000);
      kick = () => { clearTimeout(timer); running = true; timer = setTimeout(tick, 0); };
      return () => { stopped = true; kick = null; clearTimeout(timer); };
    },
  };
}
