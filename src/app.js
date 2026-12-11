// Runner itself: dashboard + watchers (nvoids every POLL_SECONDS, Dice every DICE_POLL_MINUTES, with jitter) + paced mailer.
// Started by src/index.js once setup is done.
import { config, emailConfigured, validateConfig } from './core/config.js';
import { db, logEvent, now, isDryRun } from './core/db.js';
import { pollOnce, backfillPhones, rereadOldJds } from './sources/pipeline.js';
import { listResumeFiles } from './matching/resumes.js';
import { startServer } from './web/server.js';
import { startMailer } from './mail/mailer.js';
import { startRecruiterAudit } from './mail/recruiter-audit.js';
import { startToldScanner } from './mail/told.js';
import { startUpdateChecks } from './core/updates.js';
import { startDiceWatcher } from './sources/dice.js';
import { refreshDrafts, clearStaleRematch, purgeOffTargetDrafts, rematchAll } from './drafts/actions.js';
import { collapseOpenReposts } from './drafts/rules.js';

const once = process.argv.includes('--once');

validateConfig();

// A crash mid-send leaves a row in 'sending'; we can't know if Gmail accepted it.
const stuck = db.prepare(`UPDATE applications SET status = 'failed', error = 'Interrupted while sending — check your Gmail Sent folder before retrying', updated_at = ? WHERE status = 'sending'`).run(now());
if (stuck.changes) logEvent('warn', 'recovered', null, `${stuck.changes} send(s) were interrupted; marked failed for you to check`);

purgeOffTargetDrafts();
const collapsed = collapseOpenReposts();
if (collapsed.length) logEvent('info', 'reposts_collapsed', null, `Removed ${collapsed.length} repeated listing(s) from the Queue (nvoids reposts of a job already there)`, collapsed);
refreshDrafts();
clearStaleRematch();

const resumes = listResumeFiles();
logEvent('info', 'startup', null, `Starting. Resumes found: ${resumes.map(r => r.folder).join(', ') || 'NONE'} in ${config.resumesDir}. Gmail ${emailConfigured() ? 'configured' : 'NOT configured'}${isDryRun() ? '. DRY RUN: nothing will be sent' : ''}.`);

if (once) {
  const r = await pollOnce();
  console.log(r);
  process.exit(r.error ? 1 : 0);
}

await startServer();
let stopping = false;
backfillPhones().catch(e => logEvent('error', 'phones', null, `Could not read phone numbers: ${e.message}`));
rereadOldJds({ shouldStop: () => stopping, refresh: refreshDrafts }).catch(e => logEvent('error', 'jd_reread', null, `Could not re-read old postings: ${e.message}`));
const stopMailer = startMailer();
const stopToldScanner = startToldScanner();
const stopRecruiterAudit = startRecruiterAudit();
const stopDice = startDiceWatcher();
startUpdateChecks();

let timer;
const loop = async () => {
  const r = await pollOnce();
  // New postings mean the resume match for everything already in Ready could be stale too — keep it current
  // without waiting for someone to click Refresh. If a resync (manual or automatic) is already running, skip
  // this tick; the next one picks it up.
  if (r.new || r.drafted) { try { rematchAll(); } catch { /* already running */ } }
  const jitter = Math.floor(Math.random() * 3_000);
  timer = setTimeout(loop, config.pollSeconds * 1000 + jitter);
};
loop();

const stop = async () => {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer); stopToldScanner(); stopRecruiterAudit(); stopDice();
  await stopMailer();
  logEvent('info', 'shutdown', null, 'Stopped'); db.close(); process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
