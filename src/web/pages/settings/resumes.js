// Settings → Resumes: the folder, the lowest match that gets a draft, and resumes locked to a recruiter or company.
import { config } from '../../../core/config.js';
import { db } from '../../../core/db.js';
import { listResumeFiles } from '../../../matching/resume-library.js';
import { lockRow, libraryOptions } from '../../components/resume-lock.js';
import { footnote, group } from '../../components/settings-list.js';
import { action, EL } from '../../html.js';
import { field } from './controls.js';

const matching = (resumes) => group({
  title: 'Matching',
  body: field({ key: 'resumesDir', label: 'Resume folder', attrs: ' spellcheck="false"',
    detail: resumes.length ? 'Each .docx or .pdf in it is one resume.' : '<span class="text-bad">No .docx or .pdf found in this folder.</span>' })
    + field({ key: 'minMatchScore', label: 'Lowest match', type: 'number', unit: '%', detail: 'Below this, a posting gets no draft.', attrs: ' min="0" max="100"' }),
});

function locks(resumes) {
  const saved = db.prepare(`SELECT * FROM vendor_locks ORDER BY domain, local`).all();
  return group({
    title: 'Locked resumes', aside: saved.length || '',
    body: `${saved.length ? '' : footnote('Always send a recruiter or company the same resume, whatever the match.')}${saved.map(lockRow).join('')}<details class="disclosure"><summary>Add a lock…</summary>
  <div class="form-grid" id="lock-form">
    <label for="lock-domain">Domain</label><input id="lock-domain" type="text" name="domain" placeholder="company.com">
    <label for="lock-local">Recruiter</label><input id="lock-local" type="text" name="local" placeholder="Optional, the part before @">
    <label for="lock-resume">Resume</label><span class="select"><select id="lock-resume" name="resume_folder">${libraryOptions(resumes)}</select></span>
    <label for="lock-reason">Reason</label><input id="lock-reason" type="text" name="reason" placeholder="Submitted me to Acme">
    <span></span><div class="inline-actions"><span class="muted grow">Under ${config.minMatchScore}% match, the email is held for you.</span>
      <button type="button" class="btn btn--small btn--primary" ${action('addLock', EL)}>Add Lock</button></div>
  </div>
</details>`,
  });
}

export function resumesPane() {
  const resumes = listResumeFiles();
  return matching(resumes) + locks(resumes);
}
