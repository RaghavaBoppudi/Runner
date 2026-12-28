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
 * notConnected:   what a scan says when Gmail isn't set up
 * pass(client, takeTurns): one pass, with All Mail open; returns whether there is more to read. It awaits takeTurns()
 *                 between its steps, so another reader never waits for the whole pass (client.js withAllMail)
 * Gmail only: the passes use Gmail's search syntax.
 */
export function backgroundReader({ label, event, errorKey, notConnected, firstAfterSeconds, catchUpSeconds, idleMinutes, pass }) {
  let running = false;
  let kick = null;      // runs the next pass now; set while the reader is on
  let again = false;    // a scan was asked for during a pass: that pass may have missed the newest mail, so run another
  let waiting = [];     // scans waiting for this reader to catch up
  const settle = () => { for (const done of waiting) done(); waiting = []; };

  return {
    isRunning: () => running,

    /**
     * Scan Gmail (scan.js): reads now, and resolves once there is nothing left to read or the read failed (its error is
     * under errorKey). before: what to do first, once it is sure to run.
     */
    scan(before) {
      if (!kick) throw new Error(notConnected);
      before?.();
      const done = new Promise((resolve) => { waiting.push(resolve); });
      if (running) again = true; else kick();
      return done;
    },

    /** Returns stop(). */
    start() {
      if (config.mail.id !== 'gmail' || !emailConfigured()) return () => {};
      let timer, stopped = false;
      const tick = async () => {
        if (stopped) return;
        running = true;
        again = false;
        let more = false, failed = false;
        try {
          more = await withAllMail(pass);
          setState(errorKey, '');
        } catch (error) {
          failed = true;
          const message = readError(error);
          if (getState(errorKey, '') !== message) logEvent('error', event, null, `${label}: ${message}`);
          setState(errorKey, message);
        } finally {
          running = false;
          const next = again && !failed ? 0 : more ? catchUpSeconds * 1000 : idleMinutes * 60_000;
          if (failed || !(more || again)) settle();
          if (!stopped) timer = setTimeout(tick, next);
        }
      };
      timer = setTimeout(tick, firstAfterSeconds * 1000);
      kick = () => { clearTimeout(timer); running = true; timer = setTimeout(tick, 0); };
      return () => { stopped = true; kick = null; clearTimeout(timer); settle(); };
    },
  };
}
