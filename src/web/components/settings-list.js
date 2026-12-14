// Grouped settings rows, used by Settings and by a recruiter's page.
//
// No status dots: a row that is fine is plain; one that needs a look says so in its description, in red (broken) or
// yellow (check this). A switch you turned off is a choice, not a problem, so it is always plain.

/** A titled card of rows. title and aside are HTML. */
export const group = ({ title, aside = '', id = '', body }) =>
  `<section class="card settings-group"${id ? ` id="${id}"` : ''}>
  <h2 class="settings-group__title">${title}${aside !== '' ? ` <span class="settings-group__aside">${aside}</span>` : ''}</h2>
  ${body}
</section>`;

/**
 * One row: a label, a description under it, and a control on the right (all HTML).
 * ok: true = plain, false = broken (red), null = check this (yellow).
 */
export const row = ({ label, detail = '', ok = true, control = '', lead = '' }) => {
  const tone = ok === true ? '' : ok === false ? ' text-bad' : ' text-warn';
  return `<div class="setting">${lead}<span class="setting__text"><span>${label}</span>${detail !== '' ? `<span class="setting__detail${tone}">${detail}</span>` : ''}</span>${control}</div>`;
};

/** A sub-heading inside a group. */
export const subhead = (text) => `<h3 class="settings-group__subhead">${text}</h3>`;

/** Explanatory text at the end of a group. */
export const footnote = (html) => `<p class="settings-group__note">${html}</p>`;
