// The switch that stops Runner looking for new postings (Settings → Job sources). It covers nvoids and Dice.
import { getState, logEvent, setState } from '../core/db.js';

export const watcherPaused = () => getState('watcher_paused', '0') === '1';
export function setWatcherPaused(on) {
  setState('watcher_paused', on ? '1' : '0');
  logEvent('info', on ? 'watcher_paused' : 'watcher_resumed', null, on ? 'Watcher paused by you' : 'Watcher resumed');
}
