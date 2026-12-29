// Choosing something in the profile menu closes it. The menu is a native popover (src/web/components/profile-menu.js).
import { closest } from '../core/dom.js';

document.addEventListener('click', (event) => closest(event.target, '.menu__item')?.closest('.menu').hidePopover());
