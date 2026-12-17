// Which state a driver's licence is from, read from its text (OCR of a scan: see core/ocr.js). The issuing state is
// printed across the top ("TEXAS", "California", "Commonwealth of Virginia"), and the holder's address ends with
// "CITY, ST 12345". Text that doesn't read like a licence (a visa, an I-797 that names a "Texas Service Center") gives null.
import { US_STATES } from './place.js';

const CODES = new Set(Object.values(US_STATES));
export const NAME_OF = Object.fromEntries(Object.entries(US_STATES).map(([n, c]) => [c, n.replace(/\b\w/g, (l) => l.toUpperCase())]));
const NAMES = Object.keys(US_STATES).sort((a, b) => b.length - a.length).map((n) => n.replace(/ /g, '\\s+'));
const STATE_NAME = new RegExp(`\\b(${NAMES.join('|')})\\b`, 'i');
const LICENCE = /driver|licen[cs]e|identification\s+card|\bID\s+card\b|\bDLN?\s*(?:no\.?|#|:)|real\s*id/i;
const NOT_LICENCE = /service\s+center|homeland\s+security|immigration|passport|visa\b|employment\s+authori[sz]ation|approval\s+notice/i;
const ADDRESS = /([A-Za-z][A-Za-z .'-]{1,40}?),?\s+([A-Z]{2})\s+\d{5}(?:-\d{4})?\b/;
const titleCase = (s) => s.toLowerCase().replace(/\b[a-z]/g, (l) => l.toUpperCase());

/** { state: 'TX', stateName: 'Texas', city: 'Dallas', quote } (city '' when the address can't be read), or null. */
export function licenseState(text) {
  const t = String(text ?? '').replace(/united\s+states(?:\s+of\s+america)?/gi, ' ');
  if (!LICENCE.test(t) || NOT_LICENCE.test(t)) return null;
  const lines = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let state = '', header = '', address = '';
  // The header: a state's name on one of the first lines, or on the line that says "Driver License".
  for (const line of [...lines.slice(0, 6), ...lines.filter((l) => LICENCE.test(l))]) {
    const m = STATE_NAME.exec(line);
    if (m) { state = US_STATES[m[1].toLowerCase().replace(/\s+/g, ' ')]; header = line; break; }
  }
  let city = '';
  for (const line of lines) {
    const m = ADDRESS.exec(line);
    if (!m || !CODES.has(m[2]) || (state && m[2] !== state)) continue;
    state ||= m[2];
    const words = m[1].replace(/^\W+|\W+$/g, '').split(/\s+/);
    city = titleCase((words.length > 3 ? words.slice(-2) : words).join(' '));
    address = line;
    break;
  }
  // quote: the lines it was read from, so you can check it on the page.
  return state ? { state, stateName: NAME_OF[state], city, quote: [header, address].filter(Boolean).join(' / ') } : null;
}
