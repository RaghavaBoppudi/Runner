// Settings: your details, sending and watcher switches, limits, matching, the mail connection, resume locks, the blocked list, updates and your data.
// Behaviour: public/js/pages/settings.js.
import { existsSync, statSync } from 'node:fs';
import { config, emailConfigured, settingValue } from '../../core/config.js';
import { db, DB_PATH, deliveryMode, getState } from '../../core/db.js';
import { recentSql, windowHours, windowOn } from '../../core/listing-window.js';
import { updateStatus } from '../../core/updates.js';
import { lockLabel } from '../../drafts/rules.js';
import { sweepStatus } from '../../gmail/told/scanner.js';
import { getCcEmails } from '../../mail/cc.js';
import { HISTORY_PATH } from '../../mail/history.js';
import { listResumeFiles } from '../../matching/resume-library.js';
import { breakerState, pollActivity } from '../../sources/pipeline.js';
import { footnote, group, row, subhead } from '../components/settings-list.js';
import { minutesSince, shortWhen, ymd } from '../format.js';
import { action, EL, esc, plural, swapLabel, toggle } from '../html.js';
import { icon } from '../icons.js';
import { count, counts } from '../queries.js';

const smallButton = (label, ...act) => `<button type="button" class="btn btn--small" ${action(...act)}>${label}</button>`;
/** A setting you type. Nothing is saved until Save (public/js/pages/settings.js). */
function field({ key, label, detail, type = 'text', unit = '', attrs = '' }) {
  const value = settingValue(key), id = `set-${key}`;
  const shared = `id="${id}" data-setting="${key}" aria-describedby="${id}-note" autocomplete="off"${attrs}`;
  const input = type === 'lines' ? `<textarea class="input setting__input" rows="2" ${shared}>${esc(value)}</textarea>`
    : type === 'number' ? `<input type="number" class="setting__number" inputmode="numeric" step="1" value="${esc(value)}" ${shared}><span class="setting__unit">${unit}</span>`
      : `<input type="${type}" class="setting__input" value="${esc(value)}" ${shared}>`;
  return row({ label: `<label for="${id}">${label}</label>`, detail: `<span id="${id}-note" role="status">${detail}</span>`, control: input });
}
const smallLink = (label, href) => `<a class="btn btn--small" href="${href}">${label}</a>`;

function quickActions() {
  const lastNvoids = getState('last_poll_at', '');
  const lastDice = config.diceWatch ? getState('dice_last_poll_at', '') : '';
  // Refresh covers both sources, so "last refreshed" is whichever ran more recently (the button or the watchers).
  const last = [lastNvoids, lastDice].filter(Boolean).sort().at(-1) ?? '';
  const when = last ? `Last refreshed ${shortWhen(last)} (${minutesSince(last)} min ago).` : 'Never refreshed.';
  return group({
    title: 'Quick actions',
    body: row({
      label: 'Refresh',
      detail: `Checks nvoids and Dice for new postings. Waiting drafts keep their resume match until you click Rescan resumes in the header. ${when} <span class="js-refresh-status" role="status"></span>`,
      control: `<button type="button" class="btn btn--small" data-refresh ${action('refreshAll', EL)}>${swapLabel('Refresh', 'Refreshing…')}</button>`,
    }) + row({
      label: 'Appearance', detail: 'Stays as you set it.',
      control: `<fieldset class="segmented"><legend class="visually-hidden">Appearance</legend>
        <label><input type="radio" name="theme" value="light" data-theme-choice><span>Light</span></label>
        <label><input type="radio" name="theme" value="dark" data-theme-choice><span>Dark</span></label></fieldset>`,
    }),
  });
}

function you() {
  return group({
    title: 'You',
    body: field({ key: 'senderName', label: 'Name', detail: 'Signs every email.' })
      + field({ key: 'senderPhone', label: 'Phone', type: 'tel', detail: 'Shown under your name.' })
      + field({ key: 'senderEmail', label: 'Email in your signature', type: 'email', detail: 'Empty: the address you send from.', attrs: ` placeholder="${esc(config.mailUser)}"` })
      + field({ key: 'senderYears', label: 'Years of experience', detail: 'Fills “I bring 10+ years of…”.' })
      + field({ key: 'senderSignature', label: 'Extra signature line', type: 'lines', detail: 'Optional, for example your title.' })
      + footnote('Changes also go into waiting drafts you haven’t edited.'),
  });
}

function matching() {
  const resumes = listResumeFiles();
  return group({
    title: 'Resumes and matching',
    body: field({ key: 'resumesDir', label: 'Resume folder', detail: 'Every .docx or .pdf directly in it is one resume.', attrs: ' spellcheck="false"' })
      + row({ label: 'Resumes', ok: resumes.length > 0, detail: resumes.length ? `${resumes.length}: ${resumes.map((r) => esc(r.name)).join(', ')}` : `None found in ${esc(config.resumesDir)}` })
      + field({ key: 'minMatchScore', label: 'Lowest match', type: 'number', unit: '%', detail: 'A posting your best resume matches less than this gets no draft.', attrs: ' min="0" max="100"' }),
  });
}

function sending(q) {
  const mail = config.mail.name;
  const drafts = deliveryMode() === 'drafts';
  const stuck = count(`SELECT COUNT(*) n FROM applications WHERE status = 'sending'`);
  const cc = getCcEmails();
  return group({
    title: 'Sending',
    body: [
      row({ label: 'Send approved emails', detail: q.paused ? 'Paused: approved emails wait in the queue.' : 'One at a time, paced like a person.',
        control: toggle({ on: !q.paused, name: 'sending', label: 'Send approved emails' }) }),
      row({ label: esc(mail), ok: emailConfigured(),
        detail: emailConfigured() ? `${esc(config.mailUser)} <span id="verify-message" role="status"></span>` : 'Not set up: open /setup',
        control: emailConfigured() ? smallButton('Test Login', 'verifyLogin', EL) : '' }),
      row({ label: 'Drafts mode', detail: drafts ? `On: approved emails are saved to your ${esc(mail)} Drafts for you to send yourself.` : 'Off: approved emails are sent for you.',
        control: toggle({ on: drafts, name: 'draftsMode', label: 'Drafts mode' }) }),
      row({ label: 'Dry run', detail: q.dryRun ? 'On: approved emails go through every step, but nothing is really sent.' : 'Off: emails really go out.',
        control: toggle({ on: q.dryRun, name: 'dryRun', label: 'Dry run' }) }),
      row({ label: 'Stuck sends', ok: !stuck, detail: stuck ? `${plural(stuck, 'email')} stuck in “sending”` : 'None' }),
      field({ key: 'dailySendCap', label: 'Daily cap', type: 'number', unit: 'a day', attrs: ' min="0" max="2000"',
        detail: `${q.dailyCapSentToday} of ${q.cap} sent today. Jobs you paste yourself don’t count.` }),
      row({ label: 'Test email', detail: 'A sample with a real resume, to your own address.', control: smallButton('Send Test…', 'testSend', EL) }),
      subhead('Limits for each recruiter'),
      field({ key: 'maxPerRecipientPerDay', label: 'Emails to one recruiter', type: 'number', unit: 'a day', detail: 'More than this waits for you in Needs attention.', attrs: ' min="1" max="50"' }),
      field({ key: 'maxPerRecipientPerWeek', label: 'Emails to one recruiter', type: 'number', unit: 'a week', detail: 'Starts over on Monday.', attrs: ' min="1" max="100"' }),
      field({ key: 'duplicateWindowDays', label: 'Same job again', type: 'number', unit: 'days', detail: 'Warn you, and hold the email, when they already got one for the same job within this many days. 1 covers today and yesterday.', attrs: ' min="0" max="365"' }),
      subhead('Cc on every email'),
      `<div class="chip-field" id="cc-field">${cc.map((e) => `<span class="chip" data-cc="${esc(e)}">${esc(e)}<button type="button" class="chip__remove" data-cc-remove aria-label="Remove ${esc(e)}">${icon('close')}</button></span>`).join('')}`
        + `<input type="email" id="cc-add" placeholder="${cc.length ? 'Add another…' : 'name@example.com'}" aria-label="Add a Cc address" aria-describedby="cc-message" autocomplete="off"></div>`,
      footnote('<span id="cc-message" role="status">Press Return after each address.</span>'),
    ].join(''),
  });
}

function watcher() {
  const paused = getState('watcher_paused', '0') === '1';
  const last = getState('last_poll_at', '');
  const ok = getState('last_poll_ok', '1') === '1';
  const age = minutesSince(last);
  const breaker = breakerState();
  // Schedule and last check; only when something is actually wrong, why: the circuit breaker's state, or a layout
  // change nvoids made.
  const detail = paused ? 'Paused: no new postings are read.'
    : !last ? 'Never checked.'
      : `Every ${config.pollSeconds}s · last check ${esc(last.slice(11, 16))} (${age} min ago)`
        + (ok ? '' : breaker.until > Date.now()
          ? `, failed — backing off after ${breaker.failures} failed check(s), retrying ${new Date(breaker.until).toLocaleTimeString()}`
          : `, failed (${breaker.failures || 1} in a row)`)
        + (getState('nvoids_layout', '') === 'old' ? ' · nvoids is on its old page layout, handled' : '');
  return group({
    title: 'Watcher', id: 'watcher',
    body: row({ label: 'Watch nvoids', detail, ok: paused ? true : age !== null && age < 10 && ok,
      control: toggle({ on: !paused, name: 'watchNvoids', label: 'Watch nvoids' }) })
      + row({ label: 'Watch Dice', detail: config.diceWatch ? 'Every 20 min: jobs with a recruiter email become drafts, the rest show on Boards.' : 'Off: Dice is not read.',
        control: toggle({ on: config.diceWatch, name: 'diceWatch', label: 'Watch Dice' }) })
      + recentListings()
      + (process.env.ANTHROPIC_API_KEY ? row({ label: 'Claude reads RTRs', detail: config.submissionsAi ? 'On: the text of each RTR email goes to Claude, ID numbers taken out first, to fill gaps in Submissions.' : 'Off: only Runner’s own rules read them.',
        control: toggle({ on: config.submissionsAi, name: 'submissionsAi', label: 'Claude reads RTRs' }) }) : ''),
  });
}

/** Recent listings only (src/core/listing-window.js), and Pull to read the whole window from nvoids now. */
function recentListings() {
  const h = windowHours();
  const on = windowOn();
  let detail = `Off: every listing shows, however old, and Rescan resumes re-matches them all.`;
  if (on) {
    const recent = recentSql('j.');
    const hidden = count(`SELECT COUNT(*) n FROM applications a JOIN jobs j ON j.id = a.job_id
      WHERE a.status = 'draft' AND j.source IS NOT 'manual' AND NOT ${recent.sql}`, ...recent.params);
    detail = `On: drafts and Dice postings older than ${h}h are hidden (not skipped) and left out of Rescan resumes. Fetching reaches back ${h}h.`
      + (hidden ? ` ${plural(hidden, 'older draft')} hidden.` : '');
  }
  const { backfilling } = pollActivity();
  return row({ label: 'Recent listings only', detail, control: toggle({ on, name: 'recentListings', label: 'Recent listings only' }) })
    + (on ? field({ key: 'listingWindowHours', label: 'How recent', type: 'number', unit: 'hours', detail: 'The oldest posting to show and fetch.', attrs: ' min="1" max="720"' })
      + row({ label: `Pull the last ${h}h`,
      detail: backfilling ? 'Reading nvoids now… this takes a few minutes. New drafts appear in the Queue as they’re made.'
        : `Reads every nvoids posting from the last ${h}h that Runner hasn’t seen yet: fills gaps from while this Mac was off. Takes a few minutes.`,
      control: `<button type="button" class="btn btn--small" ${action('post', '/api/backfill', {}, EL)}${backfilling ? ' disabled' : ''}>Pull</button>` })
      + (backfilling ? '<span hidden data-reload-after="8000"></span>' : '') : '');
}

/** Where you told recruiters you live: read from your sent Gmail twice a day (src/gmail/told/). */
function locationsMentioned() {
  const t = sweepStatus();
  const when = t.last ? new Date(t.last.replace(' ', 'T')).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' }).replace(',', '') : '';
  const detail = t.running ? 'Reading your sent mail now…' : t.error ? esc(t.error)
    : `${t.last ? `Last read ${esc(when)}: ${esc(t.result)}` : 'Not read yet: the first read covers all your sent mail'} · ${plural(t.recruiters, 'recruiter')} on file${t.manual ? ` (${t.manual} typed by you)` : ''}`;
  return group({
    title: 'Locations mentioned',
    body: row({ label: 'Read from your sent Gmail', detail, ok: !t.error,
      control: `<button type="button" class="btn btn--small" ${action('post', '/api/told-sweep', {}, EL)}${t.running ? ' disabled' : ''}>Check Now</button>` })
      + footnote(`Every day at ${esc(t.hours.join(' and '))} on this Mac's clock (or as soon as the Mac wakes), plus every 30 min for recruiters with an email waiting on you. A draft warns when the job is in a different city.`)
      + (t.running ? '<span hidden data-reload-after="4000"></span>' : ''),
  });
}

function updates() {
  const u = updateStatus();
  const checked = u.checked_at ? ` · checked ${esc(shortWhen(u.checked_at))}` : '';
  const detail = {
    current: 'You have the latest version.',
    available: `${plural(u.behind, 'new change')}${u.latest ? `, latest: “${esc(u.latest)}”` : ''}.`,
    unknown: 'Not checked yet.',
  }[u.state] ?? esc(u.note ?? '');
  const control = u.state === 'available'
    ? `<button type="button" class="btn btn--small btn--primary" ${action('post', '/api/update', {}, EL, 'Update Runner now? It stops Runner — run npm start again afterward.')}>Update</button>`
    : smallButton('Check Now', 'post', '/api/update-check', {}, EL);
  return group({
    title: 'Updates', id: 'updates',
    body: row({ label: 'Runner', detail: `${detail}${checked}`, ok: u.state === 'available' || u.state === 'blocked' ? null : u.state !== 'error', control }),
  });
}

const resumeSelect = (folders) =>
  `<span class="select"><select id="lock-resume" name="resume_folder">${folders.map((f) => `<option value="${esc(f.folder)}">${esc(f.name)}</option>`).join('')}</select></span>`;

function resumeLocks() {
  const locks = db.prepare(`SELECT * FROM vendor_locks ORDER BY domain, local`).all();
  const rows = locks.map((l) => row({
    lead: icon('lock'), label: esc(lockLabel(l)), detail: `${esc(l.resume_folder)}${l.reason ? ` · ${esc(l.reason)}` : ''}`,
    control: smallButton('Remove', 'post', `/api/locks/${l.id}/delete`, {}, EL, 'Remove this lock?'),
  })).join('');
  return group({
    title: 'Resume locks', aside: locks.length,
    body: `${rows}<details class="disclosure"><summary>Add a lock…</summary>
  <div class="form-grid" id="lock-form">
    <label for="lock-domain">Domain</label><input id="lock-domain" type="text" name="domain" placeholder="company.com">
    <label for="lock-local">Recruiter</label><input id="lock-local" type="text" name="local" placeholder="Optional, the part before @">
    <label for="lock-resume">Resume</label>${resumeSelect(listResumeFiles())}
    <label for="lock-reason">Reason</label><input id="lock-reason" type="text" name="reason" placeholder="Submitted me to Acme">
    <span></span><div class="inline-actions"><span class="muted grow">A lock beats matching. Under ${config.minMatchScore}% fit, the email is held.</span>
      <button type="button" class="btn btn--small btn--primary" ${action('addLock', EL)}>Add Lock</button></div>
  </div>
</details>`,
  });
}

function blocked() {
  const blocks = db.prepare(`SELECT * FROM vendor_blacklist ORDER BY term`).all();
  const audit = db.prepare(`SELECT * FROM audit ORDER BY id DESC LIMIT 100`).all();
  return group({
    title: 'Blocked', aside: blocks.length,
    body: blocks.map((b) => row({ lead: icon('block'), label: esc(b.term), control: smallButton('Unblock', 'unblock', b.id) })).join('')
      + `<div class="setting"><label class="visually-hidden" for="block-term">Block a domain, address or company</label><input type="text" id="block-term" class="grow" placeholder="Domain, address or company name">${smallButton('Block', 'addBlock', EL)}</div>`
      + footnote("An address blocks one person; a domain blocks everyone there. Blocked recruiters are never emailed or CC'd by any route.")
      + `<details class="disclosure"><summary>Change history <span class="muted">${audit.length}</span></summary>
        ${audit.map((r) => `<p class="audit-line">${esc(r.ts)} · ${esc(r.action)} · ${esc(String(r.detail).slice(0, 140))}</p>`).join('') || '<p class="muted">None.</p>'}</details>`,
  });
}

function data() {
  const errors = count(`SELECT COUNT(*) n FROM events WHERE level = 'error' AND ts >= datetime('now','localtime','-1 day')`);
  const t0 = ymd(new Date());
  const scraped = count(`SELECT COUNT(*) n FROM jobs WHERE scraped_at >= ? AND source IS NOT 'manual'`, t0);
  const drafted = count(`SELECT COUNT(*) n FROM applications WHERE created_at >= ?`, t0);
  const skipped = count(`SELECT COUNT(*) n FROM applications WHERE status = 'skipped' AND updated_at >= ?`, t0);
  const expired = count(`SELECT COUNT(*) n FROM applications WHERE status = 'expired' AND updated_at >= ?`, t0);
  let size = '';
  try { size = `${(statSync(DB_PATH).size / 1e6).toFixed(1)} MB`; } catch { /* unknown */ }
  const history = existsSync(HISTORY_PATH);
  const exports = [['applications', 'Emails'], ['jobs', 'Postings'], ['events', 'Log'], ['locks', 'Locks'], ['vendors', 'Recruiter statuses'], ['recruiters', 'Recruiter phones']];
  return group({
    title: 'Data',
    body: [
      row({ label: 'Errors in the last 24 hours', ok: errors ? null : true, detail: String(errors), control: smallLink('Log', '/logs?level=error') }),
      row({ label: 'Postings', detail: `Today: ${scraped} read · ${drafted} drafted · ${skipped} skipped${expired ? ` · ${expired} expired` : ''}`, control: smallLink('Open', '/scraped') }),
      row({ label: 'Database', detail: `${size} · ${count('SELECT COUNT(*) n FROM jobs')} postings · ${count('SELECT COUNT(*) n FROM applications')} emails` }),
      row({ label: 'Sent_History.md', ok: history, detail: history ? esc(HISTORY_PATH) : 'Not created yet', control: smallLink('Open', '/history') }),
      row({ label: 'Export (CSV)', detail: `<span class="chips">${exports.map(([file, label]) => `<a href="/export/${file}.csv">${label}</a>`).join('')}</span>` }),
    ].join(''),
  });
}

export function settingsPage() {
  const q = counts().queue;
  return `<h1 class="page-title">Settings</h1>
<div class="stack">
${quickActions()}
${you()}
${sending(q)}
${watcher()}
${matching()}
${locationsMentioned()}
${updates()}
${resumeLocks()}
${blocked()}
${data()}
</div>
<div class="save-bar" id="save-bar" role="region" aria-label="Unsaved changes" hidden>
  <span class="save-bar__text" id="save-message" role="status"></span>
  <button type="button" class="btn btn--small" ${action('discardSettings')}>Discard</button>
  <button type="button" class="btn btn--small btn--primary" id="save-settings" ${action('saveSettings')}>Save</button>
</div>`;
}
