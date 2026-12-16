// The two things Runner asks macOS to do: open a page in Firefox and show a file in Finder.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

function needMac(what) {
  if (process.platform !== 'darwin') throw new Error(`${what} needs macOS`);
}

export async function openInFirefox(url) {
  needMac('Opening in Firefox');
  try { await run('open', ['-a', 'Firefox', url], { timeout: 10_000 }); }
  catch { throw new Error('Could not open Firefox. Is it installed in Applications?'); }
}

export async function revealInFinder(file) {
  needMac('Showing files in Finder');
  await run('open', ['-R', file], { timeout: 10_000 });
}
