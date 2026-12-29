// Reading a whole mailbox in passes: a few hundred emails at a time, oldest first, keeping the place by IMAP UID, so a
// pass cut short by sleep or a restart carries on where it stopped. Once caught up, a pass reads only newer mail (UIDs
// only grow), so no email is read twice. Used by the recruiter audit and by Submissions, inside backgroundReader.
import { getState, setState, transaction } from '../core/db.js';
import { fetchMail, newUids } from './client.js';

const BATCH = 100;       // emails per fetch
const PER_PASS = 500;    // emails per pass, so another reader gets the connection in between

/**
 * Forgets everything read so far, with forget(), when it must all be read again: a new mailbox numbering
 * (UIDVALIDITY), new rules (rulesVersion), or the very first run.
 */
export function startOverIfNeeded(client, validityKey, rulesVersion, forget) {
  const validity = `${client.mailbox?.uidValidity ?? ''}/${rulesVersion}`;
  if (getState(validityKey, '') === validity) return;
  forget();
  setState(validityKey, validity);
}

/**
 * Reads up to PER_PASS emails past the saved UID; true while there is more. read(messages, uids) looks at one batch and
 * returns save(), which writes what it found in the same transaction as the new place.
 */
export async function readNewMail(client, { query, uidKey, fields, takeTurns, read }) {
  const uids = await newUids(client, query, Number(getState(uidKey, '0')));
  const todo = uids.slice(0, PER_PASS);
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    const save = await read(await fetchMail(client, batch, fields), batch);
    transaction(() => { save(); setState(uidKey, String(batch.at(-1))); });
    await takeTurns();
  }
  return uids.length > todo.length;
}
