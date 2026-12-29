// A resume lock (always send this recruiter or company the same resume): its row, and the resumes to choose from.
import { listResumeFiles } from '../../matching/resume-library.js';
import { lockLabel } from '../../recruiters/locks.js';
import { action, EL, esc } from '../html.js';
import { icon } from '../icons.js';
import { row } from './settings-list.js';

export const lockRow = (lock) => row({
  lead: icon('lock'), label: esc(lockLabel(lock)), detail: `${esc(lock.resume_folder)}${lock.reason ? ` · ${esc(lock.reason)}` : ''}`,
  control: `<button type="button" class="btn btn--small" ${action('post', `/api/locks/${lock.id}/delete`, {}, EL, 'Remove this lock?')}>Remove</button>`,
});

export const libraryOptions = (resumes = listResumeFiles()) => resumes.map((f) => `<option value="${esc(f.folder)}">${esc(f.name)}</option>`).join('');
