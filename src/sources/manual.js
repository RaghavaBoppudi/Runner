// JDs you paste in yourself (from LinkedIn, WhatsApp, an email…). They take the same path as an nvoids
// posting — resume match, email in your format, Review, vendor rules, paced send — and are numbered
// 1001, 1002, … so you can always tell them apart (nvoids numbers are in the millions).
import { config } from '../core/config.js';
import { db, getJob, logEvent, setJobStatus, updateApp } from '../core/db.js';
import { fileName } from '../core/paths.js';
import { DAY, now } from '../core/time.js';
import { makeDraft } from '../drafts/make-draft.js';
import { glueLines } from '../drafts/recipients.js';
import { repeatWindowStart } from '../drafts/repeats.js';
import { similarity } from '../drafts/similarity.js';
import { inQueue, isSent, whereIs } from '../drafts/status.js';
import { gmailPhoneFor } from '../gmail/conversations.js';
import { ownAddresses } from '../mail/cc.js';
import { classify } from '../matching/filters.js';
import { cleanAddress, parseVendor } from '../recruiters/address.js';
import { blacklistHit } from '../recruiters/blocklist.js';
import { cleanPhone, setTypedPhone, typedPhoneFor } from '../recruiters/phones.js';
import { EMAILS, NOT_RECRUITER } from '../text/patterns.js';
import { extractPhone } from '../text/phone.js';
import { extractLocation, jdHash, signatureName } from '../text/posting.js';
import { FIELD_LABEL, isGreeting, roleTitle, stripHiring } from '../text/role.js';

const MANUAL_START = 1001;

// The recruiter's address in pasted text: prefer one next to "Email:"/"Reply to:"/"Contact:", and never
// yours, a Cc address or a job board's.
function findRecruiterEmail(text) {
  const joined = glueLines(text);
  const mine = ownAddresses();
  const all = [...joined.matchAll(EMAILS)].map(m => ({ addr: m[0].toLowerCase().replace(/\.$/, ''), at: m.index }))
    .filter(e => !mine.has(e.addr) && !NOT_RECRUITER.test(e.addr));
  const labelled = all.find(e => /(?:e-?mail(?:\s*id)?|reply\s*to|contact|send (?:your )?resume to)\s*[:-]?\s*$/i.test(joined.slice(Math.max(0, e.at - 40), e.at)));
  return (labelled ?? all[0])?.addr ?? '';
}

// Their own job/requisition number, if the JD gives one ("Job ID: 12345", "Req #A-778").
function findRefId(text) {
  return /\b(?:job|req(?:uisition)?|position)\s*(?:id|#|no\.?|number|code)\s*[:#-]?\s*([A-Z0-9][A-Z0-9\-_]{2,19})\b/i.exec(text)?.[1] ?? '';
}

// "Replace and Add": skip the earlier, unsent email for the same job so this pasted JD goes out instead,
// re-matched against your current resumes. An email that already went out is never replaced (that would
// email the same recruiter twice for one job).
function priorApp(jobId) {
  return db.prepare(`SELECT id, status, sent_at, updated_at, resume_folder, resume_path FROM applications WHERE job_id = ? ORDER BY id DESC LIMIT 1`).get(jobId);
}
// A duplicate is a warning, never a dead end: you can always add it anyway (force) as a follow-up.
function duplicate(kind, job, to) {
  const a = priorApp(job.id);
  const wasSent = isSent(a?.status);
  const sentAt = wasSent ? String(a.sent_at ?? '').slice(0, 16) : '';
  const midnight = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime() };   // calendar days, not 24 h blocks
  const days = sentAt ? Math.round((midnight(Date.now()) - midnight(sentAt.slice(0, 10) + 'T00:00')) / DAY) : null;
  const ago = days == null ? '' : days <= 0 ? 'today' : days === 1 ? '1 day ago' : `${days} days ago`;
  const file = a?.resume_path ? ` (${fileName(a.resume_path)})` : '';
  to = to || db.prepare(`SELECT recruiter_email FROM jobs WHERE id = ?`).get(job.id)?.recruiter_email || '';
  const state = wasSent ? `sent ${sentAt} with the ${a.resume_folder} resume${file}` : whereIs(a?.status);
  const what = kind === 'same' ? `You already have this job description: #${job.id} “${job.title}”` : `${to} sent you a near-identical job description before: #${job.id} “${job.title}”`;
  const SECTION = { draft: 'is already in Ready', held: 'is already in Needs attention', failed: 'is already in Needs attention', queued: 'is already approved and in Queued', skipped: 'was skipped earlier', expired: 'expired unsent earlier' };
  const headline = wasSent ? `You already emailed ${to || 'this recruiter'} ${ago}`.trim() : `This job ${SECTION[a?.status] ?? `is already ${a?.status}`} (#${job.id}), not sent`;
  return { duplicate: true, replaceable: !wasSent, prior_id: job.id, headline,
           error: `${what}, ${state}. Nothing has been added yet: you decide.` };
}
// Of several matches, the one you actually emailed is the one worth warning about.
const pickDup = (list) => list.find(j => isSent(priorApp(j.id)?.status)) ?? list[0];
// The warning on an email you added anyway, saying plainly what became of the earlier copy.
function followUpFlag(job) {
  const a = priorApp(job.id);
  if (isSent(a?.status))
    return `FOLLOW-UP: you already emailed this job (#${job.id} “${job.title}”) on ${String(a.sent_at ?? '').slice(0, 16)} with the ${a.resume_folder} resume. You chose to send it again.`;
  return `SAME JOB TWICE: this job (#${job.id} “${job.title}”) is also ${whereIs(a?.status)}.`;
}
function retire(jobId, newId) {
  const a = priorApp(jobId);
  if (isSent(a?.status)) throw new Error(`#${jobId} was already sent, so it can't be replaced.`);
  if (a && inQueue(a.status)) {
    updateApp(a.id, { status: 'skipped', error: `Replaced by manual #${newId}` });
  }
  setJobStatus(jobId, 'filtered_out', `replaced by manual #${newId} (pasted by you)`);
  logEvent('info', 'replaced', jobId, `#${jobId}${a ? ` (${whereIs(a.status)})` : ''} replaced by your pasted JD #${newId}`);
}

function nextManualId() {
  const max = db.prepare(`SELECT MAX(id) m FROM jobs WHERE id < 1000000`).get().m ?? 0;
  return Math.max(MANUAL_START, max + 1);
}

const cleanText = (raw) => String(raw ?? '').replace(/\r/g, '').replace(/\u00a0/g, ' ').trim();
// The first short line that could be a role, as a fallback headline for roleTitle.
const firstLine = (jd) => jd.split('\n').map(l => stripHiring(l.trim())).find(l => l.length >= 3 && l.length <= 90 && !isGreeting(l) && !FIELD_LABEL.test(l)) ?? '';
const readTitle = (fields, jd) => String(fields.title ?? '').trim() || roleTitle({ title: firstLine(jd), jd_text: jd });
const readLocation = (fields, jd) => String(fields.location ?? '').trim() || extractLocation(jd);
// Only a posting that got an email (sent, in your Queue, or one you skipped) counts as a duplicate. One that Runner
// read on nvoids and dropped itself (filtered out, low match) never reached you, so pasting it is not a repeat.
const HAD_EMAIL = `EXISTS (SELECT 1 FROM applications a WHERE a.job_id = jobs.id)`;
// One still waiting in your Queue always counts; one already sent (or skipped, or expired) only within "Same job again" (Settings).
function stillCounts({ id }) {
  const a = priorApp(id);
  if (a.status === 'sent') return a.sent_at >= repeatWindowStart();
  return !['skipped', 'expired'].includes(a.status) || a.updated_at >= repeatWindowStart();
}
const sameJd = (hash) => db.prepare(`SELECT id, title FROM jobs WHERE jd_hash = ? AND status != 'filtered_out' AND ${HAD_EMAIL} ORDER BY id DESC`).all(hash).filter(stillCounts);
// Same recruiter, near-identical JD already on file → probably the same requirement.
const twinJds = (to, jd, same) => db.prepare(`SELECT id, title, jd_text FROM jobs WHERE lower(recruiter_email) = ? AND ${HAD_EMAIL} ORDER BY id DESC LIMIT 50`).all(to)
  .filter(p => !same.some(x => x.id === p.id) && similarity(p.jd_text, jd) >= config.repostSimilarity && stillCounts(p));

// What a pasted JD would become, without saving anything: the paste screen shows it (and any duplicate) before you
// create the draft. Fields you typed win over what is read from the JD.
export function previewManualJob(fields) {
  const jd = cleanText(fields.jd_text);
  if (jd.length < 80) return { short: true };
  const to = cleanAddress(fields.to_email) || findRecruiterEmail(jd);
  const same = sameJd(jdHash(jd));
  const twins = parseVendor(to) ? twinJds(to, jd, same) : [];
  const blocked = to ? blacklistHit({ recruiter_email: to, title: fields.title ?? '', jd_text: jd }) : '';
  return {
    to_email: to, valid_to: Boolean(parseVendor(to)), title: readTitle(fields, jd), location: readLocation(fields, jd), blocked,
    phone: typedPhoneFor(to) || gmailPhoneFor(to)?.phone || extractPhone(jd, to),
    duplicate: same.length ? duplicate('same', pickDup(same)) : twins.length ? duplicate('twin', pickDup(twins), to) : null,
  };
}

/** Saves the pasted job and returns its number. */
function insertManual(fields, jd, hash, to) {
  const id = nextManualId();
  const title = readTitle(fields, jd);
  const location = readLocation(fields, jd);
  const t = now();
  db.prepare(`INSERT INTO jobs (id, uid, url, title, location_listed, location_jd, posted_raw, posted_at, posted_utc, recruiter_email, recruiter_name,
                                company, jd_text, jd_hash, recruiter_phone, status, status_reason, source, ref_id, scraped_at, updated_at)
              VALUES (?, 'manual', ?, ?, ?, ?, ?, ?, NULL, ?, ?, '', ?, ?, ?, 'new', 'pasted by you', 'manual', ?, ?, ?)`)
    .run(id, `manual:${id}`, title, location, location, `added ${t}`, t.slice(0, 16), to, signatureName(jd), jd, hash, extractPhone(jd, to), findRefId(jd), t, t);
  logEvent('info', 'manual_added', id, `MANUAL #${id}: “${title}” → ${to} (pasted by you)`);
  return id;
}

/** A yes/no field, sent as JSON or by a form. */
const isOn = (value) => value === true || value === 'true';

// fields: { jd_text (required), to_email?, title?, location?, phone? } — anything left blank is read from the JD.
// phone is only sent when you typed one: it is saved for that recruiter everywhere, not just on this email.
export async function addManualJob(fields) {
  const jd = cleanText(fields.jd_text);
  if (jd.length < 80) throw new Error('Paste the full job description (it looks too short).');

  const replace = isOn(fields.replace);
  const force = !replace && isOn(fields.force);   // add anyway, as a follow-up
  const hash = jdHash(jd);
  const same = sameJd(hash);
  if (same.length && !replace && !force) return duplicate('same', pickDup(same));

  // No email is fine here — a JD pasted with nothing but the text still gets matched against your resumes
  // (useful on its own, to just see the fit). What's never allowed is a typo'd/garbage address, and nothing
  // with an email, valid or not, can be sent until Approve's own check (drafts/actions.js) passes a real one.
  const to = cleanAddress(fields.to_email) || findRecruiterEmail(jd);
  if (to && !parseVendor(to)) throw new Error(`“${to}” is not a valid email address.`);
  const phone = cleanPhone(fields.phone);
  if (phone && !to) throw new Error('A phone number is saved under the recruiter\'s email: type their email too, or clear the phone.');
  const bl = to ? blacklistHit({ recruiter_email: to, title: fields.title ?? '', jd_text: jd }) : '';
  if (bl) throw new Error(`${to} is on your Blocked list (“${bl}”). Nothing was added.`);

  const twins = parseVendor(to) ? twinJds(to, jd, same) : [];
  if (twins.length && !replace && !force) return duplicate('twin', pickDup(twins), to);
  const dupOf = force && (twins.length || same.length) ? pickDup([...twins, ...same]) : null;
  const replaced = replace ? [...same, ...twins] : [];
  const alreadyOut = replaced.find((j) => isSent(priorApp(j.id)?.status));
  if (alreadyOut) return duplicate('twin', alreadyOut, to);

  const id = insertManual(fields, jd, hash, to);
  if (phone) setTypedPhone(to, phone);
  for (const j of replaced) retire(j.id, id);

  const job = getJob(id);
  const verdict = classify(job);
  if (!verdict.keep) verdict.flags.unshift(`Runner would have skipped this if it came from nvoids: ${verdict.reason}. You added it yourself, so it's here.`);
  if (dupOf) verdict.flags.unshift(followUpFlag(dupOf));
  const app = await makeDraft(job, verdict, { manual: true });
  if (!app) throw new Error(`#${id} was saved, but no email could be made from it (see the Log).`);
  if (dupOf) {   // you already saw the warning and chose to send again, so the send-time repost hold is skipped
    updateApp(app.id, { override_repost: 1 });
    logEvent('info', 'follow_up', id, `MANUAL #${id} added as a follow-up to #${dupOf.id} (you chose to email ${to} again)`);
  }
  return { app_id: app.id };
}
