// Sent: the list on the left, the email you pick on the right, exactly as it went out. Typing in the search box
// refreshes the list in place (the query stays in the address, so a reload or Back keeps it). j/k move.
'use strict';
(() => {
  const box = document.getElementById('st-q'), list = document.getElementById('st'), count = document.getElementById('st-count'), pane = document.getElementById('spane');
  let timer = 0, ctl = null, current = null;
  const url = (q, id) => `/sent?${new URLSearchParams({ ...(q ? { q } : {}), ...(id ? { open: id } : {}) })}`.replace(/\?$/, '');

  async function open(row) {
    if (!row) return;
    current?.classList.remove('active'); row.classList.add('active'); current = row;
    row.scrollIntoView({ block: 'nearest' });
    history.replaceState(history.state, '', url(box.value.trim(), row.dataset.id));
    pane.innerHTML = '<div class="empty">Loading…</div>';
    try { const j = await (await fetch(`/api/card/${row.dataset.id}?view=sent`)).json(); if (current === row) pane.innerHTML = j.html; }
    catch { pane.innerHTML = '<div class="empty">Could not load this email.</div>'; }
  }
  list.addEventListener('click', (e) => { const r = e.target.closest('.srow'); if (r && !e.metaKey && !e.ctrlKey) { e.preventDefault(); open(r); showDetail(); } });
  document.addEventListener('keydown', (e) => {
    if (typingIn(e.target) || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
    const rows = [...list.querySelectorAll('.srow')], i = rows.indexOf(current);
    if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); open(rows[Math.min(rows.length - 1, i + 1)]); }
    else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); open(rows[Math.max(0, i - 1)]); }
    else if (e.key === '/') { e.preventDefault(); box.focus(); }
  });
  box.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = box.value.trim();
      ctl?.abort(); ctl = new AbortController();
      try {
        const j = await (await fetch(`/sent/rows?q=${encodeURIComponent(q)}`, { signal: ctl.signal })).json();
        list.innerHTML = j.list; count.textContent = j.count; current = null;
        history.replaceState(history.state, '', url(q));
      } catch (e) { if (e.name !== 'AbortError') count.textContent = 'Search failed'; }
    }, 180);
  });
  const want = new URLSearchParams(location.search).get('open');
  open((want && list.querySelector(`.srow[data-id="${want}"]`)) || list.querySelector('.srow'));
})();
