// The list of drafts in the drawer: its rows and groups, the filter, and the counts beside each group.
export const list = document.getElementById('draft-list');
export const filterBox = document.getElementById('draft-filter');

export const rowFor = (id) => list.querySelector(`.draft-item[data-id="${id}"]`);
export const visibleRows = () => [...list.querySelectorAll('.draft-item:not(.is-done)')].filter((row) => !row.hidden);
export const groupHead = (kind) => list.querySelector(`.draft-list__group[data-kind="${kind}"]`);
export const rowTitle = (row) => row?.querySelector('.draft-item__title')?.textContent ?? '';

/** The rows under a group heading, up to the next heading. */
export function rowsUnder(head) {
  const rows = [];
  for (let node = head.nextElementSibling; node && !node.matches('.draft-list__group'); node = node.nextElementSibling) {
    if (node.matches('.draft-item')) rows.push(node);
  }
  return rows;
}

// Counts include drafts beyond the first few hundred the server renders: the difference is kept per group.
for (const head of list.querySelectorAll('.draft-list__group')) {
  head.dataset.unrendered = String(Number(head.querySelector('.draft-list__count').textContent) - rowsUnder(head).length);
}
export function recount() {
  for (const head of list.querySelectorAll('.draft-list__group')) {
    const rendered = rowsUnder(head).filter((row) => !row.classList.contains('is-done')).length;
    head.querySelector('.draft-list__count').textContent = String(rendered + Number(head.dataset.unrendered || 0));
  }
}

export function applyFilter() {
  const query = filterBox.value.trim().toLowerCase();
  for (const row of list.querySelectorAll('.draft-item')) row.hidden = Boolean(query) && !row.dataset.search.includes(query);
  for (const head of list.querySelectorAll('.draft-list__group')) {
    const shown = rowsUnder(head).filter((row) => !row.hidden && !row.classList.contains('is-done')).length;
    if (query) head.querySelector('.draft-list__count').textContent = String(shown);
    head.hidden = (Boolean(query) && !shown) || (head.dataset.kind === 'hot' && !rowsUnder(head).some((r) => !r.classList.contains('is-done')));
  }
  if (!query) recount();
}
filterBox.addEventListener('input', applyFilter);
