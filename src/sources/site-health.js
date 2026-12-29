// Source health: when a job site answers but Runner can't read it, the status line and Settings say so instead of going
// quiet. Cleared as soon as reading works again.
import { getState, logEvent, setState } from '../core/db.js';

/** key: where the problem is kept. events: the log's names for [a problem, all well]. ok: what the log says then. */
export function siteHealth(key, events, ok) {
  const problem = () => getState(key, '');
  return {
    problem,
    /** Note what is wrong, or '' once it reads normally. Logged only when it changes. */
    report(message) {
      if (problem() === message) return;
      setState(key, message);
      if (message) logEvent('error', events[0], null, message);
      else logEvent('info', events[1], null, ok);
    },
  };
}
