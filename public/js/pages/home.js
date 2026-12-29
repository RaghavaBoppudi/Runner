// Home is often left open for hours. Coming back to it after a while draws it again, so the greeting and the counts are
// the current ones.
const STALE_AFTER = 10 * 60_000;
const drawn = Date.now();

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && Date.now() - drawn > STALE_AFTER && !document.querySelector('dialog[open]')) location.reload();
});
