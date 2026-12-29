// What a draft should tell you before it goes out. Nothing is blocked here: rules.js decides that at send time.
//
// Each notice is one line of the summary on the draft card (src/web/components/notice.js):
//   { key, level, title, resumes[], next, status, notes[], rows[], held }
// level says how much it matters, and picks its colour and place:
//   stop   it was not sent, or Runner would hold it if you approved it now
//   check  it would go out, but something is worth settling first
//   note   good to know; nothing to do before sending
// title, resumes (the files that went out with the emails it is about) and next (the one thing to do) are what you
// read; status, notes and rows wait under Details. rows are those earlier emails (past-sends.js). `held` marks the
// notice that explains a hold.
//
// One function per notice, each returning it or null. They share a context (contextFor), which hands every earlier
// email to the first notice that claims it, so none is listed twice.
import { config } from '../core/config.js';
import { db } from '../core/db.js';
import { FREE_MAIL, parseVendor, sameVendor } from '../recruiters/address.js';
import { lockFor, lockLabel } from '../recruiters/locks.js';
import { resumesOf, sendsById, sentDate, weeklySends } from './past-sends.js';
import { findRepost, manualMatch, sameJdAtVendor } from './repeats.js';
import { resolveForSend } from './rules.js';
import { appliedOnDice, emailedElsewhere, waitingElsewhere } from './same-job.js';
import { colleagueSends, companyConflict } from './sent-counts.js';

/** Every kind of hold (resolveForSend, and mailer.js for the last two), in a few words. */
export const HOLD_TITLES = {
  blacklist: 'This recruiter is on your Blocked list', lock_missing: 'The locked resume is missing', lock_edited: 'This recruiter is locked to another resume',
  lock_low_fit: 'The locked resume is a poor match', repost: 'You already sent them this job', same_jd_edited: 'This company already got another resume for this job',
  weekly_cap: 'Weekly limit reached for this recruiter', same_day: 'You already emailed them today',
  job_details: 'The email mentions details from the posting', dry_run: 'Dry run: nothing was sent',
};
const LOCK_HOLDS = new Set(['lock_missing', 'lock_edited', 'lock_low_fit']);

// Older drafts carry a "this job already went to…" note the pipeline no longer writes; companyNotice says it from live data.
const REUSED_FLAG = /^(?:Same job already sent to |This job already went to )/;

const WEEKDAYS = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
const onDay = (day) => (day === 'today' ? 'today' : `on ${WEEKDAYS[day] ?? day}`);
const heldAs = (app) => (app.status === 'held' ? app.hold_kind : null);
const heldFirst = (a, b) => Number(b.held ?? false) - Number(a.held ?? false);

/** Emails already sent with this exact job description to someone else. */
function sameJdSends(app, job) {
  if (!job.jd_hash) return [];
  // CROSS JOIN keeps jobs first: the few postings with this hash, not every send checked against the hash.
  return db.prepare(`SELECT a.id FROM jobs j CROSS JOIN applications a ON a.job_id = j.id
                     WHERE j.jd_hash = ? AND a.status = 'sent' AND a.job_id != ? AND lower(a.to_email) != lower(?) ORDER BY a.sent_at DESC LIMIT 5`)
    .all(job.jd_hash, job.id, app.to_email).map((r) => r.id);
}

/**
 * Everything the notices need that doesn't depend on which resume the email uses, looked up once per email. The Queue
 * builds the notices for every resume from one set of facts, so the Resume menu can swap them instantly; the slow parts
 * (JD similarity) run once, not once per resume.
 */
export function noticeFacts(app, job) {
  // A draft already held as a repost keeps pointing at that email after the cooldown has passed.
  const repost = findRepost(app, job) ?? (heldAs(app) === 'repost' ? findRepost(app, job, { anyTime: true }) : null);
  return {
    week: weeklySends(app.to_email),
    repost,
    pasted: job.source === 'manual' ? null : manualMatch(job),
    prior: sameJdAtVendor(app.to_email, job),
    sameJd: sameJdSends(app, job),
    alike: emailedElsewhere(job, app.to_email).slice(0, 5),
    waiting: waitingElsewhere(job, app.to_email),
    onDice: appliedOnDice(job),
    lock: lockFor(app.to_email),
    colleagues: colleagueSends(app.to_email),
  };
}

function contextFor(app, job, facts) {
  const claimed = new Set();
  return {
    app, job, ...facts,
    held: heldAs(app),
    folder: app.resume_folder,
    claim: (rows) => rows.filter((r) => !claimed.has(r.id) && claimed.add(r.id)),
  };
}

// ── This recruiter ──────────────────────────────────────────────────────────

/** The same job already went to this address: held at send time unless you chose to send it again. */
function repostHeadline({ app, repost, held, folder }, send) {
  const next = held === 'repost' ? 'Not sent. Skip it, or send it anyway with the buttons below.'
    : app.override_repost ? 'You chose to send it again, so approving sends it.'
      : 'Skip it. If you approve it anyway, Runner asks you again before sending.';
  const otherResume = repost.folder && repost.folder !== folder ? ` This email uses ${folder}; pick ${repost.folder} in the Resume menu to resend the same one.` : '';
  return {
    kind: 'repost', level: app.override_repost && held !== 'repost' ? 'check' : 'stop',
    title: `You already sent them this job${send?.day ? ` ${onDay(send.day)}` : ''}`, resumes: resumesOf([send]), next,
    notes: [`${repost.why}.${otherResume}`],
  };
}

const weeklyLimitHeadline = ({ held, week }) => ({
  kind: 'weekly_cap', level: 'stop', title: HOLD_TITLES.weekly_cap, resumes: resumesOf(week),
  next: held === 'weekly_cap' ? 'Not sent. Send Next Week sends it on Monday.' : 'If you approve it, Runner holds it, and you can send it next week.',
});

const dailyLimitHeadline = ({ held }, sentToday) => ({
  kind: 'same_day', level: 'stop', title: HOLD_TITLES.same_day, resumes: resumesOf(sentToday),
  next: held === 'same_day' ? 'Not sent. Send Tomorrow is the safe choice.' : 'If you approve it, Runner holds it, and you can send it tomorrow.',
});

const weekHeadline = ({ week }) => ({
  level: 'note', title: `You emailed them ${week.length === 1 ? 'once' : `${week.length} times`} this week`, resumes: resumesOf(week),
});

/** This address, this week: the same job again, the weekly limit, the daily limit, or only that you wrote to them. */
function weekNotice(ctx) {
  const { app, week, repost, held, folder, claim } = ctx;
  if (!week.length) return null;
  const limit = config.maxPerRecipientPerWeek, perDay = config.maxPerRecipientPerDay;
  const sentToday = week.filter((r) => r.day === 'today');
  const sameJob = repost && week.find((r) => r.id === repost.id);
  // In the order they are enforced (resolveForSend), the one holding this email now first. The first is the headline
  // and the others are said under Details.
  const [first, ...others] = [
    sameJob && repostHeadline(ctx, sameJob),
    week.length >= limit && weeklyLimitHeadline(ctx),
    sentToday.length >= perDay && !app.override_same_day && dailyLimitHeadline(ctx, sentToday),
  ].filter(Boolean).sort((a, b) => Number(b.kind === held) - Number(a.kind === held) || Number(b.level === 'stop') - Number(a.level === 'stop'));
  const tag = (r) => (r === sameJob ? 'same job' : r.folder && r.folder === folder ? 'same resume' : '');
  return {
    key: 'week', ...(first ?? weekHeadline(ctx)),
    status: `${sentToday.length} of ${perDay} today, ${week.length} of ${limit} this week`,
    notes: [...(first?.notes ?? []), ...others.flatMap((o) => [`${o.title}.`, ...(o.notes ?? [])])],
    rows: claim(week).map((r) => ({ ...r, tag: tag(r) })),
    held: [first, ...others].some((h) => h && h.kind === held),
  };
}

/** The same job, sent to this address before this week. */
function olderRepostNotice(ctx) {
  const { repost, week, held, claim } = ctx;
  if (!repost || week.some((r) => r.id === repost.id)) return null;
  const sends = sendsById([repost.id]);
  return { key: 'repost', ...repostHeadline(ctx, sends[0]), rows: claim(sends).map((r) => ({ ...r, tag: 'same job' })), held: held === 'repost' };
}

// ── The same job elsewhere ──────────────────────────────────────────────────

const pastedTag = (r) => ({ ...r, tag: r.status === 'sent' ? 'pasted JD' : 'queued' });

/** You pasted this job earlier and it went to this same recruiter or their company. */
function pastedNotice({ app, pasted, repost, claim }) {
  if (!pasted || pasted.id === repost?.id) return null;   // repostHeadline already says it
  const [to, before] = [parseVendor(app.to_email), parseVendor(pasted.to_email)];
  if (!sameVendor(to, before)) return null;               // otherRecruiterNotice
  const whom = to.address === before.address ? 'this recruiter' : 'someone at this company';
  const sends = sendsById([pasted.id]);
  // manualMatch returns the newest match, so after several sends this is the latest date.
  const next = pasted.status === 'sent' ? `Sent on ${sentDate(pasted.sent_at)}.` : 'Skip it unless they asked for it again.';
  return {
    key: 'manual', level: 'check', title: pasted.status === 'sent' ? `You already sent this job to ${whom}` : `This job is already queued to ${whom}`,
    resumes: resumesOf(sends), next, status: pasted.how, rows: claim(sends).map(pastedTag),
  };
}

/** The same job through a different recruiter, pasted or not: two vendors submitting you to one client is a double submission. */
function otherRecruiterNotice({ app, pasted, repost, sameJd, alike, claim }) {
  const viaPaste = pasted && pasted.id !== repost?.id && !sameVendor(parseVendor(app.to_email), parseVendor(pasted.to_email)) ? pasted : null;
  const pastedSends = viaPaste ? sendsById([viaPaste.id]) : [];
  const same = [...claim(pastedSends).map(pastedTag), ...claim(sendsById(sameJd)).map((r) => ({ ...r, tag: 'same JD' }))];
  const percent = new Map(alike.map((r) => [r.id, r.alike]));
  const rows = [...same, ...claim(sendsById([...percent.keys()])).map((r) => ({ ...r, tag: `${percent.get(r.id)}% same JD` }))];
  if (!viaPaste && !rows.length) return null;
  const onlyQueued = viaPaste && viaPaste.status !== 'sent' && !rows.some((r) => r.status === 'sent');
  return {
    key: viaPaste ? 'manual' : 'jd', level: 'check',
    title: onlyQueued ? 'This job is already queued to another recruiter'
      : viaPaste || same.length ? 'You already sent this job through another recruiter' : 'You likely already sent this job through another recruiter',
    resumes: resumesOf([...pastedSends, ...rows]), next: 'Ask who the client is before approving, so you aren’t submitted twice.', status: viaPaste?.how, rows,
  };
}

/** You applied to it on Dice, where nothing is emailed, so no earlier email says so. */
function diceNotice({ onDice }) {
  if (!onDice.length) return null;
  const [last, ...others] = onDice;
  return {
    key: 'dice', level: 'check', title: `You likely already applied to this job on Dice${last.company ? `, through ${last.company}` : ''}`,
    next: 'Ask who the client is before approving, so you aren’t submitted twice.',
    notes: [last, ...others].map((j) => `${j.title}${j.company ? `, ${j.company}` : ''}: applied ${j.updated_at.slice(0, 10)}, ${j.alike}% same job description.`),
  };
}

/** Other recruiters' drafts for the same job, waiting beside this one. Sending both is your call, so it is only a note. */
function waitingNotice({ waiting, claim }) {
  const percent = new Map(waiting.map((r) => [r.id, r.alike]));
  const rows = claim(sendsById([...percent.keys()])).map((r) => ({ ...r, tag: `${percent.get(r.id)}% same JD` }));
  if (!rows.length) return null;
  return {
    key: 'waiting', level: 'note', title: `${rows.length === 1 ? 'Another draft looks' : `${rows.length} other drafts look`} like this same job`,
    next: 'Different recruiters, likely the same client. Pick one, or ask each who the client is.', rows,
  };
}

/** Others at the same company: the same job, or a different resume recently. */
function companyNotice({ app, prior, colleagues, held, folder, claim }) {
  const conflict = companyConflict(colleagues, folder);
  const sends = sendsById([prior?.id, conflict?.id]);
  const rows = claim(sends).map((r) => ({ ...r, tag: r.id === prior?.id ? 'same job' : 'other resume' }));
  const stopped = held === 'same_jd_edited';
  if (!rows.length && !stopped) return null;
  const sameJob = rows.some((r) => r.id === prior?.id);
  const otherResume = rows.some((r) => r.id === conflict?.id);
  const headline = stopped ? { level: 'stop', title: HOLD_TITLES.same_jd_edited, next: 'Not sent. Back to Ready lets you fix it.' }
    : sameJob ? { level: 'check', title: 'You already sent this job to someone else at this company', next: 'Skip it unless this recruiter asked for it too.' }
      : { level: 'note', title: 'A colleague of theirs got a different resume' };
  // The headline is about the same job when there is one, so it names that email's resume; Details has the other.
  const about = stopped || sameJob ? sends.filter((r) => r.id === prior?.id) : rows;
  return {
    key: 'company', ...headline, resumes: resumesOf(about), rows, held: stopped,
    notes: [
      stopped && app.hold_reason,
      sameJob && `Same job (${prior.how}) went out with ${prior.folder}${prior.folder === folder ? ', and this email uses it too' : `; this email uses ${folder}`}.`,
      otherResume && `A colleague got ${conflict.resume_folder}, a different resume from this email's ${folder}.`,
    ].filter(Boolean),
  };
}

// ── The resume, the posting, the address ────────────────────────────────────

function lockNotice({ app, lock, held, folder }) {
  if (!lock) return null;
  const stopped = LOCK_HOLDS.has(held);
  const otherPicked = !held && lock.resume_folder !== folder;
  return {
    key: 'lock', level: stopped ? 'stop' : otherPicked ? 'check' : 'note', title: stopped ? HOLD_TITLES[held] : `Resume locked to ${lock.resume_folder}`,
    next: stopped ? 'Not sent. Details say how to fix it.' : otherPicked ? `Pick ${lock.resume_folder} in the Resume menu.` : '', status: lockLabel(lock),
    notes: [stopped && app.hold_reason, lock.reason, 'Change it in Settings → Resumes.'].filter(Boolean), held: stopped,
  };
}

/** What the filters flagged in the posting. A single one is said outright. */
function postingNotice({ app }) {
  const flags = JSON.parse(app.flags_json || '[]').filter((f) => !REUSED_FLAG.test(f));
  if (app.thin) flags.push(`Thin posting: the job description names fewer than ${config.minJdSkills} known skills, so the resume picked is a guess. Check the Resume menu.`);
  if (!flags.length) return null;
  return flags.length === 1 ? { key: 'post', level: 'check', title: 'Check one thing in the posting', next: flags[0] }
    : { key: 'post', level: 'check', title: `Check ${flags.length} things in the posting`, next: 'Details list them.', notes: flags };
}

/**
 * A personal mailbox (Gmail and the like) is where most "profile marketing" comes from: they ask for your details, book
 * a "screening call", and the call is a pitch to market your profile. It matters once they reply, so it is a note.
 */
function personalNotice({ app }) {
  const domain = parseVendor(app.to_email)?.domain;
  if (!FREE_MAIL.has(domain) || domain === 'googlegroups.com') return null;
  return {
    key: 'personal', level: 'note', title: `Personal ${domain} address, may be profile marketing`,
    notes: ['Before you send details or take a call, ask which client the role is for and which company they work for.',
      'Posters on personal addresses often book a “screening call” that turns out to be a pitch to market your profile.'],
  };
}

/** Anything else that would hold it, so a draft with nothing marked stop is one Runner would really send. */
function otherHoldNotice({ app, job }) {
  const r = resolveForSend(app, job);
  if (r.action !== 'hold') return null;
  return {
    key: 'hold', level: 'stop', title: HOLD_TITLES[r.kind] ?? 'Runner would hold this email', notes: [r.reason],
    next: r.kind === 'blacklist' ? 'It can’t be approved. Skip it.' : 'Fix this first, or Runner holds it when you approve it. Details say how.',
  };
}

// ── All of them ─────────────────────────────────────────────────────────────

// The order they claim earlier emails in. Within a level, the card lists them in this order too.
const NOTICES = [personalNotice, weekNotice, olderRepostNotice, pastedNotice, companyNotice, otherRecruiterNotice, diceNotice, waitingNotice, lockNotice, postingNotice];

export function draftNotices(app, job, facts = noticeFacts(app, job)) {
  const ctx = contextFor(app, job, facts);
  const notices = NOTICES.map((build) => build(ctx)).filter(Boolean);
  if (!ctx.held && !notices.some((n) => n.level === 'stop')) {
    const hold = otherHoldNotice(ctx);
    if (hold) notices.unshift(hold);
  }
  return notices.sort(heldFirst);
}
