// Scan Gmail, the button on Recruiters and Submissions: one scan that reads everything Runner takes from your mail. Where you told
// recruiters you live, the recruiters themselves and their phones, and Submissions. Each also runs on its own schedule.
import { config, emailConfigured } from '../core/config.js';
import { auditStatus, scanRecruiters } from './recruiter-audit.js';
import { scanSubmissions, submissionsStatus, submissionsToCheck } from './submissions/scanner.js';
import { scanLocations, sweepStatus } from './told/scanner.js';

let scanning = null;
const unfinished = new Set();   // the parts of this scan still being read
let toCheck = 0;                // RTRs this scan looks at

const part = (name, done) => { unfinished.add(name); return done.finally(() => unfinished.delete(name)); };

/** Starts a scan in the background, or joins the one under way. */
export function scanGmail() {
  if (config.mail.id !== 'gmail' || !emailConfigured()) throw new Error('Gmail isn\'t set up. Open Settings to connect it.');
  if (scanning) return;
  unfinished.clear();
  toCheck = 0;
  scanning = Promise.all([part('locations', scanLocations()), part('recruiters', scanRecruiters()), part('submissions', scanSubmissions())])
    .finally(() => { scanning = null; });
}

/** What is still being read, for the status line: "Scanning Gmail: submissions 5/14". '' when no scan is under way. */
function progress() {
  if (!scanning) return '';
  const left = submissionsToCheck();
  toCheck = Math.max(toCheck, left);
  const parts = [...unfinished].map((name) => (name === 'submissions' && toCheck ? `submissions ${toCheck - left}/${toCheck}` : name));
  return parts.length ? `Scanning Gmail: ${parts.join(', ')}` : 'Scanning Gmail…';
}

/** scanning: a scan you asked for is under way (not the scheduled reads). error: why one of the reads last failed, or ''. */
export const scanStatus = () => ({
  scanning: Boolean(scanning),
  progress: progress(),
  error: sweepStatus().error || auditStatus().error || submissionsStatus().error,
});
