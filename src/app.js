// Runner itself: dashboard + watchers (nvoids every minute, Dice every 20, with jitter) + paced mailer.
// Started by src/index.js once setup is done.
import { config, emailConfigured } from './core/config.js';
import { db, isDryRun, logEvent, now } from './core/db.js';
import { loadSettings, tidyEnvFile } from './core/settings.js';
import { startUpdateChecks } from './core/updates.js';
import { clearStaleRematch } from './drafts/rematch.js';
import { collapseOpenReposts } from './drafts/rules.js';
import { purgeOffTargetDrafts, refreshDrafts } from './drafts/upkeep.js';
import { startRecruiterAudit } from './gmail/recruiter-audit.js';
import { startSubmissions } from './gmail/submissions/scanner.js';
import { startToldScanner } from './gmail/told/scanner.js';
import { startMailer } from './mail/mailer.js';
import { listResumeFiles } from './matching/resume-library.js';
import { startDiceWatcher } from './sources/dice/watcher.js';
import { pollOnce } from './sources/pipeline.js';
import { startServer } from './web/server.js';

const once = process.argv.includes('--once');

loadSettings();
tidyEnvFile();   // an older .env's settings are saved now, so they can leave the file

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
const stopMailer = startMailer();
const stopToldScanner = startToldScanner();
const stopRecruiterAudit = startRecruiterAudit();
const stopSubmissions = startSubmissions();
const stopDice = startDiceWatcher();
startUpdateChecks();

let timer;
let stopping = false;
const loop = async () => {
  // New postings are matched against your resumes as they are drafted. Drafts already waiting are never
  // re-matched on their own: that only happens when you click Rescan resumes.
  await pollOnce();
  const jitter = Math.floor(Math.random() * 3_000);
  timer = setTimeout(loop, config.pollSeconds * 1000 + jitter);
};
loop();

const stop = async () => {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer); stopToldScanner(); stopRecruiterAudit(); stopSubmissions(); stopDice();
  await stopMailer();
  logEvent('info', 'shutdown', null, 'Stopped'); db.close(); process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
