// One poll cycle: new listings → detail → filter → match resume → draft (waits for your approval).
// processJob returns true when it made a draft.
import { createHash } from 'node:crypto';
import { config } from './config.js';
import { fetchNewListings, fetchJobDetail, extractPhone, rereadJobDetail } from './scraper.js';
import { classify, isAdvert, blacklistHit } from './filters.js';
import { rankResumes } from './resumes.js';
import { buildDraft } from './email.js';
import { lockFor, lockLabel, sameJdAtVendor, openTwins, touched, repostedAs, repostOf } from './rules.js';
import { db, now, fmtLocal, logEvent, getState, setState, setJobStatus, getJob, updateApp } from './db.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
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
    // The vendor company already has a resume for this job: stay consistent.
    chosen = ranked.find(r => r.folder === prior.folder);
    verdict.flags.push(`This job already went to ${prior.to_email} at the same company (${prior.how}) on ${prior.sent_at.slice(0, 10)} with the ${prior.folder} resume, so this email uses ${prior.folder} too`);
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

// "Apply anyway" (Activity → Low resume fit): draft a low-fit posting with your best resume, whatever its match.
// It still lands in Review for approval and still goes through every vendor rule at send time.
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

export async function rematchLowMatch(id) {
  const job = getJob(id);
  if (!job || job.status !== 'low_match') throw new Error('This posting is not in the low-fit list');
  const verdict = classify(job);
  if (!verdict.keep) {
    setJobStatus(job.id, 'filtered_out', verdict.reason);
    return { status: 'filtered_out' };
  }
  const matchResult = await rankResumes(job.jd_text || job.title, job.title);
  if (!matchResult.ranked.length) {
    setJobStatus(job.id, 'no_resume', 'no resumes found in RESUMES_DIR');
    return { status: 'no_resume' };
  }
  const app = await makeDraft(job, verdict, { matchResult });
  return { status: app ? 'pending_approval' : 'low_match', score: matchResult.ranked[0].score };
}

// Postings read before phones were stored: read each one's phone once, a few hundred at a time so the dashboard
// stays responsive while it runs (about 3 s for 25,000 postings).
export async function backfillPhones() {
  const pick = db.prepare(`SELECT id, jd_text, recruiter_email FROM jobs WHERE recruiter_phone IS NULL AND jd_text IS NOT NULL LIMIT 400`);
  const save = db.prepare(`UPDATE jobs SET recruiter_phone = ? WHERE id = ?`);
  let n = 0;
  for (let rows = pick.all(); rows.length; rows = pick.all()) {
    for (const r of rows) save.run(extractPhone(r.jd_text, r.recruiter_email), r.id);
    n += rows.length;
    await new Promise(r => setImmediate(r));
  }
  if (n) logEvent('info', 'phones', null, `Read recruiter phone numbers from ${n} earlier posting(s)`);
}

let running = false;

// Unapproved drafts (Ready / Needs attention) for a posting that's gone stale (older than maxListingAgeHours,
// the same cutoff fetchNewListings and pollOnce use before a draft is ever made): the recruiter contact is old
// now, so Runner skips it for you instead of leaving it to pile up unanswered. Same mechanism as a manual skip
// (status_reason isn't "skipped by you", so it won't offer an Undo — this wasn't your call, the posting aged out).
// Checked on every Queue load, throttled like mailer.js's expireStale() so a page load never re-scans for nothing.
let staleDraftsCheckedAt = 0;
export function expireStaleDrafts() {
  if (Date.now() - staleDraftsCheckedAt < 30_000) return;
  staleDraftsCheckedAt = Date.now();
  const cutoffMs = Date.now() - config.maxListingAgeHours * 3_600_000;
  // posted_utc is UTC, scraped_at is local wall-clock time, so each gets its own cutoff rather than
  // comparing both to one string (same approach as dice.js's AFTER_CUTOFF).
  const utc = new Date(cutoffMs).toISOString(), local = fmtLocal(new Date(cutoffMs));
  const reason = `posted more than ${config.maxListingAgeHours}h ago`;
  const stale = db.prepare(`SELECT a.id, a.job_id FROM applications a JOIN jobs j ON j.id = a.job_id
                            WHERE a.status IN ('draft', 'held')
                              AND j.source IS NOT 'manual'
                              AND NOT ((j.posted_utc IS NOT NULL AND j.posted_utc >= ?) OR (j.posted_utc IS NULL AND j.scraped_at >= ?))`)
    .all(utc, local);
  for (const a of stale) {
    updateApp(a.id, { status: 'skipped', error: reason });
    setJobStatus(a.job_id, 'filtered_out', reason);
  }
  if (stale.length) logEvent('info', 'expired', null, `${stale.length} unactioned draft(s) skipped: ${reason}`);
}

// Circuit breaker: after BREAKER_FAILURES failed checks in a row, stop asking nvoids for BREAKER_MINUTES
// (so a site outage or a block doesn't get hammered), then try again on its own.
const BREAKER_FAILURES = 3;
const BREAKER_MINUTES = 10;
export function breakerState() {
  return { failures: Number(getState('poll_failures', '0')), until: Number(getState('breaker_until', '0')) };
}

export async function pollOnce({ force = false } = {}) {
  if (running) return { skipped: true };
  if (getState('watcher_paused', '0') === '1') return { paused: true };
  const br = breakerState();
  if (!force && br.until > Date.now()) return { breaker: true, retry_in_s: Math.round((br.until - Date.now()) / 1000) };
  running = true;
  const started = Date.now();
  try {
    const sinceId = Number(getState('last_seen_id', 0));
    const rows = await fetchNewListings(sinceId);
    const fresh = rows.filter(insertListing).sort((a, b) => a.id - b.id);

    // Stale postings (older than maxListingAgeHours by nvoids' own posted time) don't help, so they're
    // marked filtered out before ever fetching their detail page. A posted time we couldn't parse is kept —
    // better to still look at it than silently drop a posting we can't date.
    const ageCutoff = Date.now() - config.maxListingAgeHours * 3_600_000;
    let stale = 0;
    const recent = fresh.filter(r => {
      if (!r.posted_utc || Date.parse(r.posted_utc) >= ageCutoff) return true;
      setJobStatus(r.id, 'filtered_out', `posted more than ${config.maxListingAgeHours}h ago`);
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

    const maxId = Math.max(sinceId, ...rows.map(r => r.id));
    setState('last_seen_id', maxId);
    setState('last_poll_at', now());
    setState('last_poll_ok', '1');
    if (br.failures) logEvent('info', 'breaker_reset', null, `nvoids reachable again after ${br.failures} failed check(s)`);
    setState('poll_failures', '0'); setState('breaker_until', '0');
    // A routine "nothing new" check isn't worth a log line — Settings already shows the last check time,
    // and logging every poll (every pollSeconds) buries real errors under thousands of identical entries.
    if (fresh.length || drafted || retry.length) {
      logEvent('info', 'poll', null, `Checked nvoids: ${fresh.length} new posting(s)${stale ? `, ${stale} older than ${config.maxListingAgeHours}h skipped` : ''}, ${drafted} new draft(s) awaiting approval (${((Date.now() - started) / 1000).toFixed(1)}s)`,
        { new: fresh.length, stale, retried: retry.length, drafted, last_seen_id: maxId });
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

// One-time backfill (Dec 2026): postings read before the JD parser fix lost everything above a "Job Description:"
// section (Role, Location, Contract, Technical Skills…) and kept nvoids' page chrome. Re-read each from nvoids
// with today's parser: open drafts first, then sent/skipped/low-fit, then filtered-out postings, newest first.
// Gentle on nvoids (a few pages at a time) and resumable: each posting is marked once done, so a restart
// carries on where it stopped. A post nvoids has taken down keeps its old text. Postings are not re-filtered
// or re-matched, so nothing old reappears in the Queue; open drafts get their subject/location refreshed.
const REREAD_WORKERS = 3, REREAD_DELAY_MS = 400;
export async function rereadOldJds({ shouldStop = () => false, refresh = () => 0 } = {}) {
  const groups = [
    [`status = 'pending_approval'`, 'open drafts'],
    [`status IN ('sent','skipped','low_match','expired','no_email')`, 'sent, skipped and low-fit postings'],
    [`status = 'filtered_out'`, 'filtered-out postings'],
  ];
  const save = db.prepare(`UPDATE jobs SET recruiter_name = coalesce(nullif(?, ''), recruiter_name), company = coalesce(nullif(?, ''), company),
                             jd_text = ?, jd_hash = ?, location_jd = ?, recruiter_phone = coalesce(nullif(?, ''), recruiter_phone),
                             jd_reread = 1, updated_at = ? WHERE id = ?`);
  const done = db.prepare(`UPDATE jobs SET jd_reread = 1 WHERE id = ?`);
  for (const [where, label] of groups) {
    const ids = db.prepare(`SELECT id FROM jobs WHERE source = 'nvoids' AND jd_reread IS NULL AND jd_text IS NOT NULL AND url IS NOT NULL AND ${where} ORDER BY id DESC`).all().map(r => r.id);
    if (!ids.length) continue;
    logEvent('info', 'jd_reread', null, `Re-reading ${ids.length} ${label} from nvoids with the fixed JD parser`);
    let updated = 0, gone = 0, failed = 0, next = 0;
    const worker = async () => {
      while (next < ids.length && !shouldStop()) {
        const job = getJob(ids[next++]);
        try {
          const d = await rereadJobDetail(job.url);
          if (shouldStop()) return;
          if (!d) { done.run(job.id); gone++; }
          else {
            save.run(d.recruiter_name, d.company, d.jd_text, jdHash(d.jd_text), d.location_jd || job.location_jd || '',
                     extractPhone(d.jd_text, job.recruiter_email || d.recruiter_email), now(), job.id);
            updated++;
          }
        } catch { failed++; }   // network trouble: left unmarked, tried again next start
        const n = updated + gone + failed;
        if (n % 500 === 0) logEvent('info', 'jd_reread', null, `Re-read ${n} of ${ids.length} ${label}`);
        await sleep(REREAD_DELAY_MS);
      }
    };
    await Promise.all(Array.from({ length: REREAD_WORKERS }, worker));
    if (shouldStop()) return;
    if (label === 'open drafts') refresh();
    logEvent('info', 'jd_reread', null, `Finished ${label}: ${updated} re-read, ${gone} no longer on nvoids (kept as they were)${failed ? `, ${failed} couldn't be reached (retried next start)` : ''}`);
  }
}
