// The controls the Settings panes share: a small button, a small link, a field you type in, and a menu.
import { settingValue } from '../../../core/config.js';
import { row } from '../../components/settings-list.js';
import { action, esc, options } from '../../html.js';

export const smallButton = (label, ...act) => `<button type="button" class="btn btn--small" ${action(...act)}>${label}</button>`;
export const smallLink = (label, href) => `<a class="btn btn--small" href="${href}">${label}</a>`;

/** A setting you type. Nothing is saved until Save (public/js/pages/settings.js). The note under it also says what is wrong with a value. */
export function field({ key, label, detail = '', type = 'text', unit = '', attrs = '' }) {
  const value = settingValue(key), id = `set-${key}`;
  const shared = `id="${id}" data-setting="${key}" aria-describedby="${id}-note" autocomplete="off"${attrs}`;
  const input = type === 'lines' ? `<textarea class="input setting__input" rows="2" ${shared}>${esc(value)}</textarea>`
    : type === 'number' ? `<input type="number" class="setting__number" inputmode="numeric" step="1" value="${esc(value)}" ${shared}><span class="setting__unit">${unit}</span>`
      : `<input type="${type}" class="setting__input" value="${esc(value)}" ${shared}>`;
  return row({ label: `<label for="${id}">${label}</label>`, detail: `<span id="${id}-note" role="status">${detail}</span>`, control: input });
}

/** A setting you choose from a menu. choices: { value: label }. Saved, like a field, on Save. */
export function menu({ key, label, choices, detail = '', value = settingValue(key) }) {
  const id = `set-${key}`;
  return row({
    label: `<label for="${id}">${label}</label>`,
    detail: `<span id="${id}-note" role="status">${detail}</span>`,
    control: `<span class="select"><select id="${id}" data-setting="${key}" aria-describedby="${id}-note" autocomplete="off">${options(choices, value)}</select></span>`,
  });
}
