// Sent_History.md: a human-readable log of every email sent, appended right after each send and never read back by
// the program (the History page shows it as it is).
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../core/config.js';
import { now } from '../core/db.js';
import { ccFor } from './cc.js';

export const HISTORY_PATH = join(config.dataDir, 'Sent_History.md');

export function appendHistory(app, job) {
  const header = existsSync(HISTORY_PATH) ? '' : '# Sent History\n\nEvery email Runner actually sent, oldest first.\n\n---\n\n';
  const jd = (job.jd_text ?? '').replace(/```/g, "'''");
  const entry = `${header}## ${app.sent_at ?? now()} — ${job.title}

- **To:** ${app.to_email}${job.recruiter_name ? ` (${job.recruiter_name}${job.company ? `, ${job.company}` : ''})` : ''}${(() => { const cc = app.cc_emails === null || app.cc_emails === undefined ? ccFor(app.to_email) : app.cc_emails.split(',').filter(Boolean); return cc.length ? `\n- **CC:** ${cc.join(', ')}` : ''; })()}
- **Resume folder:** ${app.resume_folder} (${app.match_score ?? '?'}% match) — \`${app.resume_path}\`
- **Location:** ${app.location || job.location_listed || 'unknown'}
- **Approved:** ${app.approved_at ?? ''} · **Sent:** ${app.sent_at ?? ''}
- **Posting:** ${job.source === 'manual' ? `MANUAL #${job.id} (pasted by you${job.ref_id ? `, their job ID ${job.ref_id}` : ''})` : job.source === 'dice' ? `${job.url} (Dice #${job.id}${job.posted_utc ? `, posted ${job.posted_utc}` : ''})` : `${job.url} (nvoids #${job.id}, posted ${job.posted_raw ?? ''})`}
- **Subject:** ${app.subject}

\`\`\`
${app.body}
\`\`\`

<details><summary>Job description</summary>

\`\`\`
${jd}
\`\`\`

</details>

---

`;
  appendFileSync(HISTORY_PATH, entry, 'utf8');
}
