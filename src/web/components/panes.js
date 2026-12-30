// A page of panes (Settings, Boards): their names on the left, the open one beside them. The
// address says which one is open (/settings#sending) and the stylesheet shows it, so links and Back work with no script
// (public/css/components/panes.css); public/js/ui/panes.js marks its name in the list.
import { esc } from '../html.js';
import { icon } from '../icons.js';
import { pageTitle, toolbar } from './toolbar.js';

/** list: { id, label, body (HTML), icon, count }. icon and count are optional; a count of 0 is not shown. tools: buttons beside the title (HTML). */
export const panes = ({ title, tools = '', list }) => `${toolbar(pageTitle(esc(title)), tools)}
<div class="panes">
<nav class="panes__nav" aria-label="${esc(title)}">${list.map((p) =>
    `<a class="panes__link" href="#${p.id}" data-pane-link>${p.icon ? icon(p.icon) : ''}<span>${esc(p.label)}</span>${p.count ? `<span class="panes__count">${p.count}</span>` : ''}</a>`).join('')}</nav>
<div class="panes__open">
${list.map((p) => `<section class="panes__pane" id="${p.id}" aria-label="${esc(p.label)}">${p.body}</section>`).join('\n')}
</div>
</div>`;
