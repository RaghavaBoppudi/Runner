// Light/dark theme for the dashboard: follows the time of day through macOS.
//
// By default the page follows the system appearance (prefers-color-scheme). With System Settings → Appearance set
// to Auto, macOS turns light at sunrise and dark at sundown, so the dashboard does too, live, without a reload.
// The toggle is a temporary override: it is stored in localStorage under "rv-theme" as {t, sys}, where sys is the
// system appearance at the moment you flipped it, and it lapses as soon as the system next switches (the next
// sunrise or sundown). Flipping back to what the system shows clears it. A one-line script in each page's <head>
// applies the same rule before the first paint, so pages never flash the wrong theme. Pages are served with
// <html data-theme="dark">; light removes the attribute. Buttons marked data-theme-toggle report the state through
// aria-pressed (pressed = dark).
(() => {
  'use strict';

  const STORE_KEY = 'rv-theme';
  const root = document.documentElement;
  const mq = matchMedia('(prefers-color-scheme: dark)');
  const system = () => (mq.matches ? 'dark' : 'light');

  function override() {
    try {
      const o = JSON.parse(localStorage.getItem(STORE_KEY));
      return o && (o.t === 'dark' || o.t === 'light') && o.sys === system() ? o : null;
    } catch { return null; }   // nothing stored, an old plain value, or storage blocked
  }
  const wanted = () => override()?.t ?? system();

  function apply() {
    const dark = wanted() === 'dark';
    if (dark) root.dataset.theme = 'dark';
    else delete root.dataset.theme;
    for (const m of document.querySelectorAll('meta[name="theme-color"]')) { m.removeAttribute('media'); m.content = dark ? '#171a1b' : '#eeede6'; }
    const manual = Boolean(override());
    const next = dark ? 'light' : 'dark';
    for (const b of document.querySelectorAll('[data-theme-toggle]')) {
      b.setAttribute('aria-pressed', String(dark));
      b.title = manual
        ? `Switched by you until your Mac next changes appearance. Click for ${next}.`
        : `Following your Mac: light by day, dark after sundown. Click for ${next} until it next changes.`;
    }
  }

  function flip() {
    const t = wanted() === 'dark' ? 'light' : 'dark';
    try {
      if (t === system()) localStorage.removeItem(STORE_KEY);   // back in step with the Mac: no override
      else localStorage.setItem(STORE_KEY, JSON.stringify({ t, sys: system() }));
    } catch { /* storage blocked: applies to this page only */ }
    if (t === 'dark') root.dataset.theme = 'dark'; else delete root.dataset.theme;
    apply();
  }

  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('[data-theme-toggle]') : null;
    if (b) flip();
  });

  // Sunrise or sundown (or a manual change in System Settings): any override lapses and the page follows.
  mq.addEventListener('change', () => {
    try { localStorage.removeItem(STORE_KEY); } catch { /* storage blocked */ }
    apply();
  });

  // Another tab flipped the theme: follow it.
  addEventListener('storage', (e) => { if (e.key === STORE_KEY) apply(); });

  apply();   // the toggle sits above this script in the page, so it exists already
})();
