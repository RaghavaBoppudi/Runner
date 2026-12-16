// One poll cycle: new listings → detail → filter → match resume → draft (waits for your approval).
// processJob returns true when it made a draft.
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../core/config.js';
import { fetchNewListings, fetchJobDetail, extractPhone } from './nvoids.js';
import { classify, isAdvert, blacklistHit, titleReject } from '../matching/filters.js';
import { windowCutoffMs, windowHours, isOld, staleReason } from '../core/listing-window.js';
import { rankResumes } from '../matching/resumes.js';
import { buildDraft } from '../mail/compose.js';
import { lockFor, lockLabel, sameJdAtVendor, openTwins, touched, repostedAs, repostOf } from '../drafts/rules.js';
import { db, now, logEvent, getState, setState, setJobStatus, getJob } from '../core/db.js';

const DETAIL_DELAY_MS = 300;   // short pause between one worker's detail-page requests
const DETAIL_CONCURRENCY = 6;  // detail pages fetched at once

export function jdHash(text) {
  const norm = (text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 2000);
  return norm ? createHash('sha1').update(norm).digest('hex') : null;
}

function insertListing(row) {
  const t = now();
  const res = db.prepare(`INSERT OR IGNORE INTO jobs (id, uid, url, title, location_listed, posted_raw, posted_at, posted_utc, status, scraped_at, updated_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`)
    .run(row.id, row.uid, row.url, row.title, row.location_listed, row.posted_raw, row.posted_at, row.posted_utc, t, t);
  return res.changes > 0;
}

async function processJob(id) {
  const job = getJob(id);

  if (isAdvert(job)) { setJobStatus(id, 'filtered_out', 'advert, not a requirement'); return false; }
  // Decided on the title alone: no need to load the posting's page.
  const byTitle = titleReject(job.title ?? '');
  if (byTitle) { setJobStatus(id, 'filtered_out', byTitle); return false; }

  const d = await fetchJobDetail(job.url);
  db.prepare(`UPDATE jobs SET recruiter_email = ?, recruiter_name = ?, company = ?, jd_text = ?, jd_hash = ?, location_jd = ?, recruiter_phone = ?, updated_at = ? WHERE id = ?`)
    .run(d.recruiter_email, d.recruiter_name, d.company, d.jd_text, jdHash(d.jd_text), d.location_jd, extractPhone(d.jd_text, d.recruiter_email), now(), id);
  Object.assign(job, d);

  const verdict = classify(job);
  if (!verdict.keep) { setJobStatus(id, 'filtered_out', verdict.reason); return false; }

  if (!job.recruiter_email) { setJobStatus(id, 'no_email', 'no recruiter email on the posting'); logEvent('warn', 'no_email', id, `${job.title}: kept, but the posting has no email`); return false; }

  // A repost of a job already in your Queue: one draft, not two. The newer posting replaces an untouched draft
  // (so the Queue shows the live posting and its age); a draft you pasted, edited or have on hold is kept.
  const twins = openTwins(job), twin = twins.find(touched);
  if (twin) {
    setJobStatus(id, 'filtered_out', repostOf(twin.job_id));
    logEvent('info', 'repost_open', id, `${job.title}: ${repostOf(twin.job_id)} (kept that one: ${twin.source === 'manual' ? 'pasted by you' : twin.status !== 'draft' ? twin.status : 'edited by you'})`);
    return false;
  }
  const app = await makeDraft(job, verdict);
  if (app) for (const old of twins) {
    db.prepare(`UPDATE applications SET status = 'skipped', error = ?, updated_at = ? WHERE id = ? AND status = 'draft'`).run(repostedAs(id), now(), old.id);
    setJobStatus(old.job_id, 'filtered_out', repostedAs(id));
    logEvent('info', 'repost_replaced', old.job_id, `#${old.job_id} “${old.title}”: ${repostedAs(id)}`);
  }
  return Boolean(app);
}

// Match resumes and write the draft. Shared by nvoids postings and JDs you paste in (manual: true).
// A manual JD is one you chose yourself, so it is never dropped: what would have skipped an nvoids
// posting (W2-only, not AI/ML, low resume fit) becomes a warning on the draft instead.
// force: you chose "Apply anyway" on a low-fit posting, so the minimum match is not applied (shown as a warning instead).
export async function makeDraft(job, verdict, { manual = false, matchResult, force = false } = {}) {
  const id = job.id;
  const { ranked, method, jdSkills } = matchResult ?? await rankResumes(job.jd_text || job.title, job.title);
  if (!ranked.length) { setJobStatus(id, 'no_resume', 'no resumes found in RESUMES_DIR'); logEvent('error', 'no_resume', id, 'No resumes found — check RESUMES_DIR'); return null; }

  const thin = jdSkills.length < config.minJdSkills;
  const lock = lockFor(job.recruiter_email);
  const prior = lock ? null : sameJdAtVendor(job.recruiter_email, job);
  let chosen = ranked[0];
  if (lock) {
    // A permanent lock beats matching: draft with the locked resume from the start.
    chosen = ranked.find(r => r.folder === lock.resume_folder) ?? chosen;
  } else if (prior && ranked.some(r => r.folder === prior.folder)) {
    // The vendor company already has a resume for this job: stay consistent (the draft's company box says so).
    chosen = ranked.find(r => r.folder === prior.folder);
  } else if (!thin && (chosen.keyword ?? chosen.score) < config.minMatchScore) {
    if (!manual && !force) {
      const keywordScore = chosen.keyword ?? chosen.score;
      const reason = `best resume (folder ${chosen.folder}) scored ${chosen.score}% (${keywordScore}% keyword coverage; minimum ${config.minMatchScore}%)`;
      db.prepare(`UPDATE jobs SET match_score = ?, match_method = ?, ranking_json = ?, updated_at = ? WHERE id = ?`)
        .run(chosen.score, method, JSON.stringify(ranked), now(), id);
      setJobStatus(id, 'low_match', reason);
      logEvent('info', 'low_match', id, `${job.title}: ${reason}; no draft`);
      return null;
    }
    verdict.flags.push(force
      ? `Added with Apply Anyway: your best resume (${chosen.folder}) matches ${chosen.keyword ?? chosen.score}% of this job, below your ${config.minMatchScore}% minimum`
      : `Low match: your best resume (${chosen.folder}) matches only ${chosen.keyword ?? chosen.score}% of this job (Runner skips nvoids posts below ${config.minMatchScore}%)`);
  }

  const draft = buildDraft(job, chosen, { thin });
  const t = now();
  db.prepare(`INSERT OR IGNORE INTO applications (job_id, resume_folder, resume_path, match_score, match_method, ranking_json, to_email, subject, body, auto_body,
                                                  location, flags_json, thin, locked, status, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`)
    .run(id, chosen.folder, chosen.path, chosen.score, method, JSON.stringify(ranked), job.recruiter_email, draft.subject, draft.body, draft.body,
         draft.location, JSON.stringify(verdict.flags), thin ? 1 : 0, lock ? 1 : 0, t, t);
  const why = lock ? `LOCKED to folder ${chosen.folder} (${lockLabel(lock)})` : `best resume: folder ${chosen.folder} (${chosen.score}%)`;
  setJobStatus(id, 'pending_approval', why);
  logEvent('info', 'drafted', id, `${manual ? `MANUAL #${id} ` : ''}${job.title} — ${verdict.reason}. Draft → ${job.recruiter_email}, ${why}${thin ? ', THIN JD' : ''}${verdict.flags.length ? `, ${verdict.flags.length} warning(s)` : ''}`,
    { ranking: ranked.map(r => ({ folder: r.folder, score: r.score })), flags: verdict.flags, manual });
  return db.prepare(`SELECT * FROM applications WHERE job_id = ?`).get(id);
}

// Apply Anyway (Postings → Low resume fit): draft a low-fit posting with your best resume, whatever its match.
// It still waits in Ready for your approval and still goes through every vendor rule at send time.
export async function applyAnyway(id) {
  const job = getJob(id);
  if (!job || job.status !== 'low_match') throw new Error('This posting is not in the low-fit list');
  if (!job.recruiter_email) throw new Error('This posting has no recruiter email');
  const bl = blacklistHit(job);
  if (bl) throw new Error(`${job.recruiter_email} is on your Blocked list (“${bl}”)`);
  const existing = db.prepare(`SELECT id FROM applications WHERE job_id = ?`).get(job.id);
  if (existing) throw new Error('This posting is already in your Queue or Sent.');
  const verdict = classify(job);
  if (!verdict.keep) verdict.flags.unshift(`Today's filters would skip this posting: ${verdict.reason}`);
  const matchResult = await rankResumes(job.jd_text || job.title, job.title);
  if (!matchResult.ranked.length) throw new Error('No resumes found in your resume folder');   // nothing changed on the posting
  const app = await makeDraft(job, verdict, { force: true, matchResult });
  if (!app) throw new Error('No email could be made from it (see the Log).');
  logEvent('info', 'apply_anyway', job.id, `You chose Apply anyway: ${job.title} (${app.match_score}%)`);
  return { app_id: app.id, score: app.match_score };
}

let running = false;
let backfilling = false;
/** A check is reading nvoids right now; backfill: it is a Pull last 48h. */
export const pollActivity = () => ({ running, backfilling });

/** Settings → Pull: a backfill in the background (it can take several minutes). Refused while a check is running. */
export function startBackfill() {
  if (running) throw new Error('nvoids is being checked right now. Try again in a minute.');
  if (windowCutoffMs() === null) throw new Error('Turn on Recent listings only first: it sets how far back to pull.');
  backfilling = true;
  pollOnce({ force: true, backfill: true }).finally(() => { backfilling = false; });
  return { started: true };
}

// Circuit breaker: after BREAKER_FAILURES failed checks in a row, stop asking nvoids for BREAKER_MINUTES
// (so a site outage or a block doesn't get hammered), then try again on its own.
const BREAKER_FAILURES = 3;
const BREAKER_MINUTES = 10;
export function breakerState() {
  return { failures: Number(getState('poll_failures', '0')), until: Number(getState('breaker_until', '0')) };
}

// backfill: read every posting inside the Recent listings window that Runner hasn't seen, not just the ones newer than
// the last check (Settings → Pull last 48h): fills gaps left while the Mac was off or before the window existed.
export async function pollOnce({ force = false, backfill = false } = {}) {
  if (running) return { skipped: true };
  if (getState('watcher_paused', '0') === '1') return { paused: true };
  const br = breakerState();
  if (!force && br.until > Date.now()) return { breaker: true, retry_in_s: Math.round((br.until - Date.now()) / 1000) };
  running = true;
  const started = Date.now();
  try {
    const lastSeen = Number(getState('last_seen_id', 0));
    const cutoffMs = windowCutoffMs();
    if (backfill && cutoffMs === null) throw new Error('Turn on Recent listings only first: it sets how far back to pull.');
    const rows = await fetchNewListings(backfill ? 0 : lastSeen, { cutoffMs, hours: windowHours() });
    const fresh = rows.filter(insertListing).sort((a, b) => a.id - b.id);

    // Recent listings only: a posting older than the window (the last listing page read can reach past its edge) is
    // marked filtered out without loading its page. A posted time that couldn't be read is kept.
    let stale = 0;
    const recent = fresh.filter(r => {
      if (!isOld(r.posted_utc, cutoffMs)) return true;
      setJobStatus(r.id, 'filtered_out', staleReason());
      stale++;
      return false;
    });

    // Retry recent detail failures (network blips) along with the new rows.
    const retry = db.prepare(`SELECT id FROM jobs WHERE status IN ('error', 'no_resume') AND scraped_at >= datetime('now', 'localtime', '-2 hours') ORDER BY id`).all().map(r => r.id);
    const queue = [...new Set([...retry, ...recent.map(r => r.id)])];

    // Newest first, DETAIL_CONCURRENCY pages at a time: nvoids takes 3-4s per page, so one-by-one
    // made a check take 3-5 minutes and posts went stale before you saw them.
    queue.sort((x, y) => y - x);
    let drafted = 0, next = 0;
    const worker = async () => {
      while (next < queue.length) {
        const id = queue[next++];
        try {
          if (await processJob(id)) drafted++;
        } catch (e) {
          setJobStatus(id, 'error', e.message);
          logEvent('error', 'job_failed', id, e.message);
        }
        await sleep(DETAIL_DELAY_MS);
      }
    };
    await Promise.all(Array.from({ length: DETAIL_CONCURRENCY }, (_, i) => sleep(i * 200).then(worker)));

    const maxId = Math.max(lastSeen, ...rows.map(r => r.id));
    setState('last_seen_id', maxId);
    setState('last_poll_at', now());
    setState('last_poll_ok', '1');
    if (br.failures) logEvent('info', 'breaker_reset', null, `nvoids reachable again after ${br.failures} failed check(s)`);
    setState('poll_failures', '0'); setState('breaker_until', '0');
    // A routine "nothing new" check isn't worth a log line — Settings already shows the last check time,
    // and logging every poll (every pollSeconds) buries real errors under thousands of identical entries.
    if (fresh.length || drafted || retry.length) {
      logEvent('info', 'poll', null, `${backfill ? `Pulled the last ${windowHours()}h from nvoids` : 'Checked nvoids'}: ${fresh.length} new posting(s)${stale ? `, ${stale} older than ${windowHours()}h skipped` : ''}, ${drafted} new draft(s) awaiting approval (${((Date.now() - started) / 1000).toFixed(1)}s)`,
        { new: fresh.length, stale, retried: retry.length, drafted, last_seen_id: maxId, backfill });
    }
    return { new: fresh.length, drafted };
  } catch (e) {
    setState('last_poll_at', now());
    setState('last_poll_ok', '0');
    const failures = breakerState().failures + 1;
    setState('poll_failures', String(failures));
    logEvent('error', 'poll_failed', null, `Could not check nvoids (${failures} in a row): ${e.message}`);
    if (failures >= BREAKER_FAILURES) {
      setState('breaker_until', String(Date.now() + BREAKER_MINUTES * 60_000));
      logEvent('warn', 'breaker_open', null, `${failures} failed checks in a row — pausing nvoids checks for ${BREAKER_MINUTES} min, then trying again automatically`);
    }
    return { error: e.message };
  } finally {
    running = false;
  }
}
