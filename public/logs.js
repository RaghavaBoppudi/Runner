// Log: All / Warnings / Errors is a filter on this page, not a new page. Clicking a tab swaps the rows in place
// and updates the address with history.replaceState — so it never pushes a new history entry. Back then goes
// straight to whatever page you were on before you opened the Log, instead of stepping back through each tab
// you tried along the way.
'use strict';
(() => {
  const wrap = document.getElementById('lg-wrap');
  const tabs = document.querySelector('.lvltabs');
  if (!wrap || !tabs) return;
  let ctl = null;
  tabs.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest('a') : null;
    if (!a || a.classList.contains('on') || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    const href = a.getAttribute('href');
    for (const t of tabs.querySelectorAll('a')) t.classList.toggle('on', t === a);
    ctl?.abort(); ctl = new AbortController();
    (async () => {
      try {
        const j = await (await fetch(href.replace('/logs', '/logs/rows'), { signal: ctl.signal })).json();
        wrap.innerHTML = j.body;
        history.replaceState(history.state, '', href);
        document.querySelector('[data-filter="#lg > .row"]')?.dispatchEvent(new Event('input', { bubbles: true }));
      } catch (err) { if (err.name !== 'AbortError') location.href = href; }
    })();
  });
})();
