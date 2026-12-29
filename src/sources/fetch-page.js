// Loads one page of a job site, politely: a site that is busy or down is asked again after a wait, a few times at most.
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../core/config.js';

/** wait: ms before the next try, given the number of this one. describe: the error for an HTTP status. */
export async function fetchPage(url, { timeoutMs, attempts, wait, describe }) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': config.userAgent, Accept: 'text/html' }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) return res.text();
    const busy = res.status === 429 || res.status >= 500;
    if (!busy || attempt >= attempts) throw new Error(describe(res.status));
    await sleep(wait(attempt));
  }
}
