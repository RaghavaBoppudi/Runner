// The message box is as tall as its message, so it never scrolls inside the page. The stylesheet does this with
// field-sizing; this is for a browser that doesn't have it yet.
import { stage } from './stage.js';

const missing = !CSS.supports('field-sizing', 'content');

function fit() {
  const box = stage.querySelector('textarea[name=body]');
  if (!box) return;
  box.style.minHeight = '0';
  const { scrollHeight } = box;
  box.style.minHeight = `max(16rem, ${scrollHeight}px)`;
}

if (missing) {
  new MutationObserver(fit).observe(stage, { childList: true });
  stage.addEventListener('input', (event) => { if (event.target.matches('textarea')) fit(); });
  addEventListener('resize', fit);
  fit();
}
