// The checks every email passes when you approve it and again right before it is sent.
import { escapeRegExp } from '../text/patterns.js';
import { placeStrings } from '../text/place.js';
import { isGreeting } from '../text/role.js';

// Never let the job board's name reach a recruiter.
export function assertNoSourceMention(...parts) {
  if (parts.some(p => /nvoids/i.test(p ?? ''))) throw new Error('This email mentions "nvoids". Remove it from the subject/body before sending.');
}

// Locked rule: no job ID anywhere, and no job location in the BODY (the subject may carry "City, ST").
// Checked on approve and again right before sending, so an edit in the dashboard can't put them back.
export function assertNoJobDetails(job, subject, body) {
  const role = String(subject ?? '').split(/\s+[–-]\s+/)[0];
  if (isGreeting(role)) throw new Error(`The subject starts with “${role}”, which is a greeting, not a job title. Put the role in the subject.`);
  const text = `${subject ?? ''}\n${body ?? ''}`;
  if (/\b(?:job|req(?:uisition)?)\s*(?:id|#|no\.?|number)\b/i.test(text)) throw new Error('This email mentions a job ID. Remove it before sending: job IDs never go in your emails.');
  const ids = [job?.id, job?.ref_id].filter(v => v && String(v).length >= 4).map(String);
  const id = ids.find(v => new RegExp(String.raw`(?<![\w-])${escapeRegExp(v)}(?![\w-])`).test(text));
  if (id) throw new Error(`This email contains the job number ${id}. Remove it before sending.`);
  const place = placeStrings(job).find(p => String(body ?? '').toLowerCase().includes(p.toLowerCase()));
  if (place) throw new Error(`The email body mentions the job location (“${place}”). Remove it before sending: the location only goes in the subject.`);
}
