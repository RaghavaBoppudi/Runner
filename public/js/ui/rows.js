// Rows of the grid. What stands beside something else (a draft's warnings beside its fields, a setting beside its group's
// name, a sheet's rows) ends on the same lines as its neighbour: when its text needs more than whole rows, it is given
// the rest of the last one. CSS can't round a height that comes from its content, so this does.
//
// A plain script in <head>, not a module: it must fit each piece of the page as the browser reads it, before it is first
// painted, or the page would jump into place. Others ask for a fit with a "fitrows" event (ui/motion.js).
{
  const ROWS = [
    '.field:not(.draft .field--message)', '.check__item', '.fold', '.job-header', '.recruiter__head', '.stats', '.page > .chips', '.page > .filters',
    '.setting:not(.rows > *)', '.settings-group__title', '.settings-group__note', '.settings-exports', '.chip-field', '.data-sheet tr',
  ].join(',');

  const pixels = (value) => parseFloat(value) || 0;
  const rowHeight = () => pixels(getComputedStyle(document.documentElement).getPropertyValue('--row')) * pixels(getComputedStyle(document.documentElement).fontSize);

  const height = (element) => element.getBoundingClientRect().height;
  const setHeight = (element, value) => { element.style[element.matches('tr') ? 'height' : 'minHeight'] = value; };

  /**
   * What to fit in a row: the row itself or, when it folds, its line, then what it shows open. The line is fitted alone, so
   * it is as tall open as closed and nothing in it moves; the border under the row counts as the end of both.
   */
  function parts(row) {
    const details = row.matches('details') ? row : row.querySelector(':scope > details');
    if (!details) return [{ part: row, extra: 0 }];
    const border = pixels(getComputedStyle(row).borderBottomWidth);
    const line = { part: details.querySelector(':scope > summary'), extra: border };
    const shown = details.open && details.querySelector(':scope > :not(summary, script)');
    if (!shown) return line.part ? [line] : [];
    const { marginTop, marginBottom } = getComputedStyle(shown);
    return [line, { part: shown, extra: pixels(marginTop) + pixels(marginBottom) }];
  }

  /** Fits every row in these elements (themselves included) to whole rows. All are measured before any is changed. */
  function fitRows(elements) {
    const rows = new Set(elements.flatMap((el) => [...(el.matches(ROWS) ? [el] : []), ...el.querySelectorAll(ROWS)]));
    const found = [...rows].filter((row) => row.offsetHeight && row.closest('.app-main')).flatMap(parts);
    if (!found.length) return;
    const step = rowHeight();
    for (const { part } of found) setHeight(part, '');
    const fitted = found.map(({ part, extra }) => {
      const own = height(part);
      const whole = Math.ceil((own + extra - 0.5) / step) * step - extra;
      return whole - own > 0.5 ? `${whole}px` : '';
    });
    found.forEach(({ part }, i) => { if (fitted[i]) setHeight(part, fitted[i]); });
  }

  /** The rows a change can have altered: the row it happened in, or what was added. */
  function changed({ type, target, addedNodes }) {
    const row = target.closest(ROWS);
    return row || type === 'attributes' ? [row ?? target] : [...addedNodes].filter((node) => node instanceof Element);
  }

  const fitPage = () => fitRows([document.body]);

  new MutationObserver((records) => {
    fitRows(records.flatMap(changed).filter((element) => element.isConnected));
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
  document.addEventListener('fitrows', (event) => fitRows([event.target]));

  let frame = 0;
  addEventListener('resize', () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fitPage); });
  for (const event of ['DOMContentLoaded', 'hashchange']) addEventListener(event, fitPage);   // the pane the address names
}
