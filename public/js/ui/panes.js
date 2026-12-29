// A page of panes (Settings, Boards). The stylesheet shows the one the address names (/settings#sending); this marks its
// link in the list, and opens the pane a setting is in when Save finds something to fix there.
const links = [...document.querySelectorAll('[data-pane-link]')];
const paneOf = (link) => link.hash.slice(1);

function markOpen() {
  const open = links.find((link) => link.hash === location.hash) ?? links[0];
  for (const link of links) {
    if (link === open) link.setAttribute('aria-current', 'true'); else link.removeAttribute('aria-current');
  }
}
addEventListener('hashchange', markOpen);
markOpen();

const paneAround = (element) => element.closest('.panes__pane');

/** The name in the list of the pane this element is in. */
export const paneName = (element) => {
  const id = paneAround(element)?.id;
  return links.find((link) => paneOf(link) === id)?.textContent.trim() ?? '';
};

export function openPaneOf(element) {
  const pane = paneAround(element);
  if (pane?.id && pane.offsetParent === null) location.hash = pane.id;
}
