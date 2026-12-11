// Appearance: Light or Dark, chosen in Settings (a radio group) or from ⌘K. Nothing follows the system or the time of
// day; the choice stays until changed. Stored in localStorage under "rv-theme": "light" means Light, anything else
// (nothing, an old value, storage blocked) means Dark, the default.
//
// The inline script in every page's <head> (applySavedTheme in src/web/document.js) applies the same rule before the
// first paint. Keep the two in step.

const STORE_KEY = 'rv-theme';
const THEME_COLOR = { light: '#f5f5f7', dark: '#000000' };
const root = document.documentElement;

function savedMode() {
  try { return localStorage.getItem(STORE_KEY) === 'light' ? 'light' : 'dark'; }
  catch { return root.dataset.theme === 'light' ? 'light' : 'dark'; }   // storage blocked: keep this page's
}

function apply(mode) {
  root.dataset.theme = mode;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[mode]);
  for (const radio of document.querySelectorAll('input[data-theme-choice]')) radio.checked = radio.value === mode;
}

// One cross-fade of the whole page: html.is-theme-changing turns element transitions off so the new colours land on
// one frame, and a view transition (where supported) fades the old picture into the new.
function change(mode) {
  if (root.dataset.theme === mode || document.hidden) { apply(mode); return; }
  root.classList.add('is-theme-changing');
  const settle = () => requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('is-theme-changing')));
  if (typeof document.startViewTransition !== 'function') { apply(mode); settle(); return; }
  document.startViewTransition(() => apply(mode)).finished.finally(settle);
}

export function setTheme(mode) {
  if (mode !== 'light' && mode !== 'dark') return;
  try {
    if (mode === 'dark') localStorage.removeItem(STORE_KEY);
    else localStorage.setItem(STORE_KEY, mode);
  } catch { /* storage blocked: this page only */ }
  change(mode);
}

export const toggleTheme = () => setTheme(root.dataset.theme === 'light' ? 'dark' : 'light');

document.addEventListener('change', (event) => {
  const radio = event.target;
  if (radio instanceof HTMLInputElement && radio.matches('[data-theme-choice]') && radio.checked) setTheme(radio.value);
});
addEventListener('storage', (event) => { if (event.key === STORE_KEY) change(savedMode()); });   // another tab
apply(savedMode());
