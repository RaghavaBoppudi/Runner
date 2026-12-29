// Small, dependency-free helpers for writing HTML on the server. Every value that came from outside (a job posting,
// an email, a file name) goes through esc() before it reaches markup.
//
// Controls never carry inline script. A button names what it does as data instead:
//   data-action='["approveCard", 12, "@el"]'   run on click
//   data-change='["saveTold", "@el"]'          run on change
// public/js/core/actions.js looks the name up in a registry of page functions and calls it with those arguments
// ("@el" is the control itself, "@event" the DOM event). JSON inside an attribute is only HTML-escaped, never parsed
// as script, so no value can break out into code and the Content-Security-Policy can forbid inline script entirely.

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c]);

/** The control itself, as an action argument. */
export const EL = '@el';
/** The DOM event, as an action argument. */
export const EVENT = '@event';

export const action = (name, ...args) => `data-action="${esc(JSON.stringify([name, ...args]))}"`;
export const onChange = (name, ...args) => `data-change="${esc(JSON.stringify([name, ...args]))}"`;

/** JSON for a <script type="application/json"> block: "<" is escaped so the text can never close the tag. */
export const jsonBlock = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

/**
 * A button label that can switch to a second label ("Refresh" / "Refreshing…") without the button changing size:
 * both labels share one grid cell, the inactive one hidden.
 */
export const swapLabel = (text, alt) => `<span class="swap-label" data-alt="${esc(alt)}"><span>${esc(text)}</span></span>`;

/** "1 email" / "3 emails". */
export const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/** Join the truthy parts with a separator; parts are used as given (escape them first). */
export const joinParts = (parts, sep = ' · ') => parts.filter(Boolean).join(sep);

/** An on/off switch: a native checkbox with the switch role. Its name is what Save sends (src/web/settings-form.js). */
export const toggle = ({ on, name, label }) =>
  `<label class="switch"><input type="checkbox" role="switch" autocomplete="off" ${on ? 'checked' : ''} data-setting="${esc(name)}" aria-label="${esc(label)}"><span aria-hidden="true"></span></label>`;

/** The <option>s of a menu. choices: { value: label }. */
export const options = (choices, current) => Object.entries(choices)
  .map(([value, label]) => `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(label)}</option>`).join('');
