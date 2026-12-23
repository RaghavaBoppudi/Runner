// New drafts join the list quietly.
import { getJSON } from '../core/api.js';
import { DRAFTED_EVENT } from '../ui/refresh.js';
import { applyFilter, groupHead, list, rowFor, rowsUnder, visibleRows } from './list.js';
import { current, openRow } from './stage.js';
import { whenSteady } from './steady.js';

// Every few seconds new drafts are added to the list (no flash, no counter). After the priority window they move
// down from New to Ready. The open email never changes under you.
const PRIORITY_MS = Number(list.dataset.priorityMs || 600_000);
const hotHead = groupHead('hot');
const readyHead = groupHead('ready');
let newestId = Math.max(0, ...[...list.querySelectorAll('.draft-item')].map((row) => Number(row.dataset.id)));

// New: best match first. Ready: newest listing first.
const byMatch = (a, b) => (Number(b.dataset.match || -1) - Number(a.dataset.match || -1)) || Number(b.dataset.id) - Number(a.dataset.id);
const byNewest = (a, b) => (Number(b.dataset.listed || 0) - Number(a.dataset.listed || 0)) || Number(b.dataset.id) - Number(a.dataset.id);

function sortGroup(head) {
  if (!head) return;
  const rows = rowsUnder(head).sort(head.dataset.kind === 'ready' ? byNewest : byMatch);
  head.after(...rows);
}

function demote() {
  whenSteady(() => {
    if (!hotHead || !readyHead) return;
    let moved = false;
    for (const row of rowsUnder(hotHead)) {
      if (Date.now() - Number(row.dataset.posted) < PRIORITY_MS) continue;
      row.dataset.kind = 'ready';
      readyHead.after(row);
      moved = true;
    }
    if (moved) { sortGroup(readyHead); applyFilter(); }
  });
}

function pullFresh() {
  whenSteady(async () => {
    if (!readyHead || document.hidden) return;
    let reply;
    try { reply = await getJSON(`/api/fresh?after=${newestId}`); } catch { return; }   // offline: next time
    if (!reply.ok || !reply.items.length) return;
    const template = document.createElement('template');
    for (const item of reply.items) {
      newestId = Math.max(newestId, item.id);
      if (rowFor(item.id)) continue;
      template.innerHTML = item.html;
      const row = template.content.firstElementChild;
      (item.kind === 'hot' && hotHead ? hotHead : readyHead).after(row);
      // A repost replaced an older draft of the same job: that row leaves, and if it was open, this one opens.
      for (const old of (item.replaces ?? []).map(rowFor).filter(Boolean)) {
        const wasOpen = old === current;
        old.remove();
        if (wasOpen) openRow(row);
      }
    }
    sortGroup(hotHead);
    sortGroup(readyHead);
    applyFilter();
    if (!current) openRow(visibleRows()[0]);
  });
}

setInterval(pullFresh, 8000);
setInterval(demote, 15000);
demote();
document.addEventListener(DRAFTED_EVENT, pullFresh);
