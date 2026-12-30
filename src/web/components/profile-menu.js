// You, at the foot of the sidebar: the first letter of your name (Settings → General), opening who Runner sends as
// and the way to change your details.
import { config } from '../../core/config.js';
import { esc } from '../html.js';
import { icon } from '../icons.js';

const initial = (text) => ([...text.trim()][0] ?? '').toUpperCase();

export function profileMenu() {
  const name = config.senderName || config.mailUser || '';
  return `<button type="button" class="sidebar__item sweep" popovertarget="profile-menu" aria-label="Profile"><span class="sidebar__avatar" aria-hidden="true">${esc(initial(name)) || icon('people')}</span></button>
    <div class="menu" id="profile-menu" popover role="group" aria-label="Profile">
      <p class="menu__who"><b>${esc(name || 'No name yet')}</b>${config.senderName && config.mailUser ? `<span class="menu__detail">${esc(config.mailUser)}</span>` : ''}</p>
      <a class="menu__item" href="/settings#general">${icon('pen')}<span>Edit your details</span></a>
    </div>`;
}
