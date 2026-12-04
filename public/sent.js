// Sent: every email lives in one card that stays folded until you open it. Click an email to open it in place,
// exactly as it went out; click it again (or Esc) to fold it. Typing in the search box opens the card and refreshes
// the list in place (the query stays in the address, so a reload or Back keeps it). j/k move, / searches.
'use strict';
(() => {
  const box = document.getElementById('st-q'), list = document.getElementById('st'), count = document.getElementById('st-count');
  const card = document.getElementById('st-card'), label = card.querySelector('.ft');
  let timer = 0, ctl = null, current = null, detail = null;
  const url = (q, id) => `/sent?${new URLSearchParams({ ...(q ? { q } : {}), ...(id ? { open: id } : {}) })}`.replace(/\?$/, '');

  // animate: fold the open email away (clicking it again, Esc). Moving to another email (j/k, another row) swaps
  // at once, so the list never shifts while you're reading down it.
  function close(animate) {
    const d = detail;
    current?.classList.remove('active');
    if (d) { if (animate) Motion.collapse(d, () => d.remove()); else d.remove(); }
    current = null; detail = null;
    history.replaceState(history.state, '', url(box.value.trim()));
  }
  async function open(row, scroll) {
    if (!row) return;
    if (row === current) { close(true); return; }
    close();
    card.open = true;
    row.classList.add('active'); current = row;
    const mine = detail = document.createElement('div');
    mine.className = 'sdetail'; mine.innerHTML = '<div class="empty small">Loading…</div>';
    row.after(mine);
    history.replaceState(history.state, '', url(box.value.trim(), row.dataset.id));
    if (scroll) row.scrollIntoView({ block: scroll });
    try {
      const j = await (await fetch(`/api/card/${row.dataset.id}?view=sent`)).json();
      if (detail === mine) { const h0 = mine.getBoundingClientRect().height; mine.innerHTML = j.html; Motion.grow(mine, h0); }
    }
    catch { if (detail === mine) mine.innerHTML = '<div class="empty small">Could not load this email.</div>'; }
  }
  list.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;   // Stop and Edit on a waiting email: its own action, not open/fold
    const r = e.target.closest('.srow'); if (r && !e.metaKey && !e.ctrlKey) { e.preventDefault(); open(r); }
  });
  card.addEventListener('toggle', () => { if (!card.open) close(); });
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape') { if (typingIn(e.target)) e.target.blur(); else if (current) close(true); return; }
    if (typingIn(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key.length === 1 && !rvKeys()) return;   // single-key shortcuts are off (Settings); arrows still move
    const rows = [...list.querySelectorAll('.srow')], i = rows.indexOf(current);
    if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); open(rows[Math.min(rows.length - 1, i + 1)], 'nearest'); }
    else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); open(rows[Math.max(0, i - 1)], 'nearest'); }
    else if (e.key === '/') { e.preventDefault(); box.focus(); }
  });
  box.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      timer = 0;
      const q = box.value.trim();
      ctl?.abort(); ctl = new AbortController();
      try {
        const j = await (await fetch(`/sent/rows?q=${encodeURIComponent(q)}`, { signal: ctl.signal })).json();
        current = null; detail = null;
        list.innerHTML = j.list; count.textContent = j.count; label.textContent = q ? 'Results' : 'All sent emails';
        if (q) card.open = true;
        history.replaceState(history.state, '', url(q));
      } catch (e) { if (e.name !== 'AbortError') count.textContent = 'Search failed'; }
    }, 180);
  });
  // Sends keep happening while the page is open: every 15 s (and on coming back to the tab) the Today / This week
  // cards, the count and the list catch up. The list isn't redrawn while an email is open or a search is being typed,
  // so nothing moves under you while you read.
  async function refresh() {
    if (document.visibilityState !== 'visible' || timer) return;
    const q = box.value.trim();
    let j; try { j = await (await fetch(`/sent/rows?q=${encodeURIComponent(q)}`)).json(); } catch { return; }
    if (q !== box.value.trim()) return;   // typed meanwhile: the search answers instead
    const sc = document.getElementById('sc');
    if (sc && j.stats) sc.outerHTML = j.stats;
    count.textContent = j.count;
    if (!current && j.list !== lastList) { list.innerHTML = j.list; lastList = j.list; }
  }
  let lastList = '';
  setInterval(refresh, 15_000);
  document.addEventListener('visibilitychange', refresh);
  // A link to one email (?open=id, e.g. from a warning on a draft) opens the card at that email.
  // A link to one email (?open=id) arrives with it already open (drawn by the server): adopt it, don't redraw it.
  const want = new URLSearchParams(location.search).get('open');
  const drawn = want && list.querySelector(`.sdetail[data-for="${want}"]`);
  if (drawn) { current = drawn.previousElementSibling; detail = drawn; drawn.style.animation = 'none'; current.scrollIntoView({ block: 'start' }); }
  else if (want) open(list.querySelector(`.srow[data-id="${want}"]`), 'start');
})();
