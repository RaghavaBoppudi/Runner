// Appearance: Light or Dark, picked with the switch in Settings (or ⌘K).
//
// Light is the desert by day with dark text on frosted glass; Dark ("dunes" in code and storage) is the desert at
// night with white text. Nothing follows the Mac's appearance or the time of day: the choice stays until you change it.
// It's stored in localStorage under "rv-theme": "light" means Light; anything else (nothing, an older "dark" or
// "system", or storage blocked) means Dunes, the default.
//
// A one-line script in each page's <head> applies the same rule before the first paint and sets
// <html data-theme-mode="light|dunes">, so the switch's thumb is already in place on the first frame.
// Pages are served with <html data-theme="dunes">; Light removes the attribute.
(() => {
  'use strict';

  const STORE_KEY = 'rv-theme';
  const MODES = ['light', 'dunes'];
  const root = document.documentElement;

  function mode() {
    try { return localStorage.getItem(STORE_KEY) === 'light' ? 'light' : 'dunes'; }
    catch { return root.dataset.themeMode === 'light' ? 'light' : 'dunes'; }   // storage blocked: whatever this page was set to
  }

  function apply() {
    const m = mode();
    root.dataset.themeMode = m;
    if (m === 'dunes') root.dataset.theme = 'dunes'; else delete root.dataset.theme;
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.content = m === 'dunes' ? '#05080f' : '#99afcb';
    for (const b of document.querySelectorAll('[data-theme-set]')) {
      const on = b.dataset.themeSet === m;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;   // one tab stop for the group; arrows move inside it
    }
  }

  function set(m) {
    if (!MODES.includes(m)) return;
    try {
      if (m === 'dunes') localStorage.removeItem(STORE_KEY);
      else localStorage.setItem(STORE_KEY, m);
    } catch { root.dataset.themeMode = m; }   // storage blocked: this page only
    change();
  }

  // Light ↔ Dunes as one cross-fade of the whole page. html.rv-theming turns per-element transitions off, so the
  // new colours land on a single frame, and the View Transitions API fades the old picture into the new one.
  // Where it's missing the switch is simply instant: still one clean frame, never a stagger.
  let pending = 0;
  function change() {
    if (mode() === (root.dataset.theme === 'dunes' ? 'dunes' : 'light') || document.hidden) { apply(); return; }
    pending++;
    root.classList.add('rv-theming');
    const settle = () => requestAnimationFrame(() => requestAnimationFrame(() => {
      if (--pending === 0) root.classList.remove('rv-theming');
    }));
    if (typeof document.startViewTransition !== 'function') { apply(); settle(); return; }
    try { document.startViewTransition(apply).finished.finally(settle); }
    catch { apply(); settle(); }
  }

  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('[data-theme-set]') : null;
    if (b) set(b.dataset.themeSet);
  });
  // Arrow keys move along the switch, like any radio group.
  document.addEventListener('keydown', (e) => {
    const b = e.target instanceof Element ? e.target.closest('[data-theme-set]') : null;
    if (!b) return;
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!d && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const last = MODES.length - 1;
    const i = e.key === 'Home' ? 0 : e.key === 'End' ? last : Math.max(0, Math.min(last, MODES.indexOf(b.dataset.themeSet) + d));
    set(MODES[i]);
    b.parentElement.querySelector(`[data-theme-set="${MODES[i]}"]`)?.focus();
  });

  addEventListener('storage', (e) => { if (e.key === STORE_KEY) change(); });   // another tab changed it

  window.rvFlipTheme = () => set(mode() === 'dunes' ? 'light' : 'dunes');   // ⌘K
  window.rvSetTheme = set;
  apply();   // the switch sits above this script in the page, so it exists already
})();
