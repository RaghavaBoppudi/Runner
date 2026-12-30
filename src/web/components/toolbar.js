// The first row of a page: its title (or a Back link), then its buttons, one grid column each, and New Email at the
// right end, in the same place on every page. Style: public/css/components/toolbar.css.
import { icon } from '../icons.js';

/** A new email from a job description. */
export const newEmail = () =>
  `<button type="button" class="btn new-email sweep" data-open-paste title="New email from a job description (or paste one anywhere)">${icon('pen')}<span>New email</span></button>`;

/** lead: the title or the Back link; tools: the buttons and the status line. All HTML. */
export const toolbar = (lead, tools = '') => `<div class="toolbar">${lead}${tools}${newEmail()}</div>`;

export const pageTitle = (title) => `<h1 class="page-title">${title}</h1>`;
