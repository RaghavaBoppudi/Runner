// Settings → your mail provider: the login, a test email, and what Runner reads from your mail (Gmail only).
import { config, emailConfigured } from '../../../core/config.js';
import { parseLocal } from '../../../core/time.js';
import { sweepStatus } from '../../../gmail/told/scanner.js';
import { group, row } from '../../components/settings-list.js';
import { EL, esc, plural, toggle } from '../../html.js';
import { smallButton } from './controls.js';

const account = () => group({
  title: 'Account',
  body: row({ label: 'Login', ok: emailConfigured(),
    detail: emailConfigured() ? `${esc(config.mailUser)} <span id="verify-message" role="status"></span>` : 'Not set up: open /setup',
    control: emailConfigured() ? smallButton('Test Login', 'verifyLogin', EL) : '' })
    + row({ label: 'Test email', detail: 'Sends you a sample with a real resume.', control: smallButton('Send Test…', 'testSend', EL) }),
});

/** Where you told recruiters you live: read from your sent Gmail twice a day (src/gmail/told/). */
function locations() {
  const t = sweepStatus();
  const when = t.last ? parseLocal(t.last).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' }).replace(',', '') : '';
  const detail = t.running ? 'Reading your sent mail now…' : t.error ? esc(t.error)
    : `Read from your sent mail, so a draft can warn you when the job is in a different city. ${plural(t.recruiters, 'recruiter')} on file, ${t.last ? `last read ${esc(when)}` : 'not read yet'}.`;
  return row({ label: 'Locations you’ve mentioned', detail, ok: t.running || !t.error }) + (t.running ? '<span hidden data-reload-after="4000"></span>' : '');
}

/** Only with an ANTHROPIC_API_KEY in .env. */
const claude = () => (process.env.ANTHROPIC_API_KEY ? row({
  label: 'Claude reads RTRs', detail: config.submissionsAi ? 'The text of each RTR email goes to Claude, ID numbers removed, to fill gaps in Submissions.' : 'Off: only Runner’s own rules read them.',
  control: toggle({ on: config.submissionsAi, name: 'submissionsAi', label: 'Claude reads RTRs' }),
}) : '');

export const mailPane = () => account() + (config.mail.id === 'gmail' ? group({ title: 'Reading your mail', body: locations() + claude() }) : '');
