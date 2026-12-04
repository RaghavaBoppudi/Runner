// Runner itself: dashboard + watchers (nvoids every POLL_SECONDS, Dice every DICE_POLL_MINUTES, with jitter) + paced mailer.
// Started by src/index.js once setup is done.
import { config, emailConfigured, ROOT } from './config.js';
import { db, logEvent, now, isDryRun } from './db.js';
import { pollOnce, backfillPhones, rereadOldJds } from './pipeline.js';
import { listResumeFiles } from './resumes.js';
import { startServer } from './server.js';
import { startMailer, stopIfNewDay } from './mailer.js';
import { startToldScanner } from './told.js';
import { startUpdateChecks } from './updates.js';
import { startDiceWatcher } from './dice.js';
import { refreshDrafts, clearStaleRematch, purgeOffTargetDrafts } from './actions.js';
import { collapseOpenReposts } from './rules.js';
import { watch } from 'node:fs';
import { join } from 'node:path';

const once = process.argv.includes('--once');

// A crash mid-send leaves a row in 'sending'; we can't know if Gmail accepted it.
const stuck = db.prepare(`UPDATE applications SET status = 'failed', error = 'Interrupted while sending — check your Gmail Sent folder before retrying', updated_at = ? WHERE status = 'sending'`).run(now());
if (stuck.changes) logEvent('warn', 'recovered', null, `${stuck.changes} send(s) were interrupted; marked failed for you to check`);

stopIfNewDay();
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
const stopDice = startDiceWatcher();
startUpdateChecks();

let timer;
const loop = async () => {
  await pollOnce();
  const jitter = Math.floor(Math.random() * 3_000);
  timer = setTimeout(loop, config.pollSeconds * 1000 + jitter);
};
loop();

const stop = async () => {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer); stopToldScanner(); stopDice();
  await stopMailer();
  logEvent('info', 'shutdown', null, 'Stopped'); db.close(); process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

// Running as the background service (tools/runner-service.sh): any change to the code, the page files, the email
// template or .env restarts Runner within a few seconds, so an edit is live without a commit, an editor or a Terminal.
// It exits cleanly (a send in progress finishes first) and launchd starts it again. npm start is left alone.
if (process.env.RUNNER_SERVICE === '1') {
  let pending;
  const changed = (where) => (_event, file) => {
    if (stopping || (file && /(^|\/)\.|~$|\.swp$/.test(String(file)))) return;   // editor scratch files
    clearTimeout(pending);
    pending = setTimeout(() => { logEvent('info', 'reload', null, `Changed: ${where}${file ? `/${file}` : ''}. Restarting`); stop(); }, 1500);
  };
  for (const dir of ['src', 'public', 'templates']) {
    try { watch(join(ROOT, dir), { recursive: true }, changed(dir)); } catch (e) { logEvent('warn', 'reload', null, `Can't watch ${dir}: ${e.message}`); }
  }
  // .env is watched through its folder: editors and sed save by replacing the file, which a watch on the file itself misses.
  try { watch(ROOT, (event, file) => { if (String(file) === '.env') changed('.env')(event, ''); }); } catch (e) { logEvent('warn', 'reload', null, `Can't watch .env: ${e.message}`); }
}
