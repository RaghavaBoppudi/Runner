// The sidebar on every page: the Runner mark, the five sections, and at the foot Search, Settings and you.
// Each icon has its name under it, so nothing has to pop up over the page to say what it is.
import { config } from '../../core/config.js';
import { runnerImage, runnerKind } from '../../core/runner-art.js';
import { icon } from '../icons.js';
import { profileMenu } from './profile-menu.js';

/** The five sections, reachable from the home tiles and from the sidebar. */
export const SECTIONS = [
  { page: 'queue', href: '/queue', label: 'Drafts', icon: 'inbox' },
  { page: 'sent', href: '/sent', label: 'Sent', icon: 'send' },
  { page: 'boards', href: '/boards', label: 'Boards', icon: 'boards' },
  { page: 'recruiters', href: '/recruiters', label: 'Recruiters', icon: 'people' },
  { page: 'submissions', href: '/submissions', label: 'Submissions', icon: 'submissions' },
];
const SETTINGS = { page: 'settings', href: '/settings', label: 'Settings', icon: 'settings' };
/** Pages reached from Settings (they carry a Back link to it) keep Settings marked. */
const UNDER_SETTINGS = ['logs', 'scraped', 'history'];

/** The Runner logo, the same drawing as on Home, in the browser tab and in the app icons. */
const mark = () => `<img class="sidebar__mark" src="${runnerImage(runnerKind(config), 'runner.svg')}" alt="" width="26" height="30">`;

const link = (item, active) =>
  `<a class="sidebar__item sweep" href="${item.href}"${item.page === active ? ' aria-current="page"' : ''}>${icon(item.icon)}<span>${item.label}</span></a>`;

export function sidebar(page) {
  const active = UNDER_SETTINGS.includes(page) ? 'settings' : page;
  return `<header class="sidebar">
  <a class="sidebar__item sweep sidebar__home" href="/" aria-label="Home">${mark()}</a>
  <nav class="sidebar__group" aria-label="Sections">${SECTIONS.map((s) => link(s, active)).join('')}</nav>
  <div class="sidebar__group sidebar__foot">
    <button type="button" class="sidebar__item sweep" data-open-palette aria-keyshortcuts="Meta+K">${icon('search')}<span>Search</span></button>
    ${link(SETTINGS, active)}
    ${profileMenu()}
  </div>
</header>`;
}
