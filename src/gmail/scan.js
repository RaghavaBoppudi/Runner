// Scan Gmail, the button in the header: one scan that reads everything Runner takes from your mail. Where you told
// recruiters you live, the recruiters themselves and their phones, and Submissions. Each also runs on its own schedule.
import { config, emailConfigured } from '../core/config.js';
import { auditStatus, scanRecruiters } from './recruiter-audit.js';
import { scanSubmissions, submissionsStatus } from './submissions/scanner.js';
import { scanLocations, sweepStatus } from './told/scanner.js';

let scanning = null;

/** Starts a scan in the background, or joins the one under way. */
export function scanGmail() {
  if (config.mail.id !== 'gmail' || !emailConfigured()) throw new Error('Gmail isn\'t set up. Open Settings to connect it.');
  scanning ??= Promise.all([scanRecruiters(), scanSubmissions(), scanLocations()]).finally(() => { scanning = null; });
}

/** scanning: a scan you asked for is under way (not the scheduled reads). error: why one of the reads last failed, or ''. */
export const scanStatus = () => ({
  scanning: Boolean(scanning),
  error: sweepStatus().error || auditStatus().error || submissionsStatus().error,
});
