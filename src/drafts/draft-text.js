// The email's text as Runner writes it for one resume, as the columns it is saved in. auto_subject and auto_body keep the
// text as written, so a subject or body that differs from them is one you edited.
import { buildDraft } from '../mail/compose.js';

export const bodyEdited = (app) => app.body !== app.auto_body;
/** auto_subject is empty on drafts made before it was kept: those count as not edited. */
export const subjectEdited = (app) => app.auto_subject != null && app.subject !== app.auto_subject;

/** entry: the resume's place in the ranking. thin: from the application's row. */
export function draftText(job, entry, { thin }) {
  const { subject, body } = buildDraft(job, entry, { thin: Boolean(thin) });
  return { subject, auto_subject: subject, body, auto_body: body };
}

/** The same, for a draft whose body you haven't edited: a subject you edited is kept. */
export function rewrittenText(app, job, entry, { thin } = app) {
  const text = draftText(job, entry, { thin });
  if (subjectEdited(app)) text.subject = app.subject;
  return text;
}
