// Updates from GitHub, for installs that are a git clone (the installer makes one). Settings → Updates checks for new
// commits on the branch you're on and, with one click, pulls them (fast-forward only), runs npm install if the
// dependencies changed, and restarts. It never overwrites your own changes: with local edits or commits of your own,
// it says so and leaves updating to you.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './config.js';
import { getState, setState, logEvent } from './db.js';

const run = promisify(execFile);
const git = async (...args) => (await run('git', args, { cwd: ROOT, timeout: 60_000 })).stdout.trim();
const CHECK_EVERY_MS = 6 * 3600_000;

export function updateStatus() {
  try { return JSON.parse(getState('update_status', 'null')) ?? { state: 'unknown' }; } catch { return { state: 'unknown' }; }
}

export async function checkForUpdate() {
  let status;
  try {
    if (!existsSync(join(ROOT, '.git'))) status = { state: 'not_git', note: 'Not a git clone, so Runner can’t update itself. Download the latest version from GitHub.' };
    else {
      await git('fetch', '--quiet', 'origin');
      const upstream = await git('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}').catch(() => '');
      if (!upstream) status = { state: 'no_upstream', note: 'This branch doesn’t follow one on GitHub.' };
      else {
        const [behind, ahead] = (await git('rev-list', '--left-right', '--count', `${upstream}...HEAD`)).split(/\s+/).map(Number);
        const dirty = Boolean(await git('status', '--porcelain', '--untracked-files=no'));
        const latest = behind ? await git('log', '-1', '--format=%s', upstream) : '';
        status = { state: behind ? (ahead || dirty ? 'blocked' : 'available') : 'current', behind, ahead, dirty, latest,
          note: behind && (ahead || dirty) ? 'There’s an update, but you have changes of your own here. Update with git yourself.' : '' };
      }
    }
  } catch (e) { status = { state: 'error', note: `Couldn’t check: ${e.message.split('\n')[0]}` }; }
  status.checked_at = new Date().toISOString();
  setState('update_status', JSON.stringify(status));
  return status;
}

export async function applyUpdate() {
  const s = await checkForUpdate();
  if (s.state !== 'available') throw new Error(s.note || 'No update to install');
  const before = await git('rev-parse', 'HEAD');
  await git('pull', '--ff-only', '--quiet');
  const changed = await git('diff', '--name-only', before, 'HEAD');
  if (/^package(-lock)?\.json$/m.test(changed)) await run('npm', ['install', '--no-audit', '--no-fund'], { cwd: ROOT, timeout: 600_000 });
  logEvent('info', 'updated', null, `Updated to the latest version (${s.behind} change${s.behind === 1 ? '' : 's'}). Restarting`);
  setState('update_status', JSON.stringify({ state: 'current', checked_at: new Date().toISOString() }));
  // The background service starts Runner again; with npm start, it has to be started by hand.
  setTimeout(() => process.kill(process.pid, 'SIGTERM'), 500);
  return { restarting: process.env.RUNNER_SERVICE === '1' };
}

// A quiet check a minute after start, then every 6 hours.
export function startUpdateChecks() {
  const due = () => Date.now() - Date.parse(updateStatus().checked_at ?? 0) > CHECK_EVERY_MS;
  const t1 = setTimeout(() => { if (due()) checkForUpdate(); }, 60_000);
  const t2 = setInterval(() => { if (due()) checkForUpdate(); }, 3600_000);
  t1.unref(); t2.unref();
}
