// Where a job is, as "City, ST" for the subject line, and the checks that keep the location out of the body.
// Order: the JD's own location line → the posting title → the JD text → nvoids' location column (that one is
// often wrong — "Trenton, Utah" — so it is used only when the JD or title also names that city and state).
// Several locations → the first. A remote-first location → "Remote". Nothing found → '' (subject drops the part).
import { escapeRegExp } from '../core/text.js';
import { cleanJd } from '../matching/matcher.js';
import { AI_WORD, NAMES_ROLE } from './role.js';

export const US_STATES = { alabama:'AL', alaska:'AK', arizona:'AZ', arkansas:'AR', california:'CA', colorado:'CO', connecticut:'CT', delaware:'DE',
  'district of columbia':'DC', florida:'FL', georgia:'GA', hawaii:'HI', idaho:'ID', illinois:'IL', indiana:'IN', iowa:'IA', kansas:'KS',
  kentucky:'KY', louisiana:'LA', maine:'ME', maryland:'MD', massachusetts:'MA', michigan:'MI', minnesota:'MN', mississippi:'MS', missouri:'MO',
  montana:'MT', nebraska:'NE', nevada:'NV', 'new hampshire':'NH', 'new jersey':'NJ', 'new mexico':'NM', 'new york':'NY', 'north carolina':'NC',
  'north dakota':'ND', ohio:'OH', oklahoma:'OK', oregon:'OR', pennsylvania:'PA', 'rhode island':'RI', 'south carolina':'SC', 'south dakota':'SD',
  tennessee:'TN', texas:'TX', utah:'UT', vermont:'VT', virginia:'VA', washington:'WA', 'west virginia':'WV', wisconsin:'WI', wyoming:'WY' };
const US_CODES = new Set(Object.values(US_STATES));
const US_STATE_NAMES = Object.keys(US_STATES).sort((a, b) => b.length - a.length).join('|');
const CONNECT = /^(?:of|de|la|du|del|des|on|upon)$/;   // lowercase joiners only ("King of Prussia"); "Los", "San", "St." are city words
const NOT_CITY = /^(?:hybrid|onsite|on-?site|remote|location|locations?|local|locals|need|needs|urgent|position|role|only|job|work|based|out|in|at|for|the|and|or|day|days|candidates?|client|direct|contract|full|time|fte|w2|c2c|engineer|developer|lead|senior|sr\.?|state|office|from|near|with|preferred|must|be|is|a|an|to|interview|hiring|opening|opportunity|requirement|resume|any|visa|us|usa|united|states)$/i;
const titleCase = (w) => /[A-Z]/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1);
// The city: the run of words right before the state, after the last separator, without filler words.
function cityBefore(text, loose) {
  const seg = text.split(/\|\||[|/:;()\[\]•–—]|\s-+\s|\s-|-\s|\bat\b|\bin\b|\bfor\b|\bfrom\b|\bnear\b|\bto\b/i).pop() ?? '';
  const words = seg.trim().split(/\s+/).filter(Boolean);
  const out = [];
  for (let i = words.length - 1; i >= 0 && out.length < 4; i--) {
    const w = words[i].replace(/[^A-Za-z.'-]/g, '');
    if (!w) break;
    if (CONNECT.test(w) && out.length) { out.unshift(w.toLowerCase()); continue; }
    if (NOT_CITY.test(w) || !(loose || /^[A-Z]/.test(w))) break;
    out.unshift(titleCase(w));
  }
  while (out.length && CONNECT.test(out[0])) out.shift();
  const city = out.join(' ').replace(/\.$/, '');
  return city.length >= 3 ? city : '';
}
// First "City, ST" / "City, State" in a piece of text (loose = a location field, where "louisville KY" counts).
export function findCityState(text, loose = false) {
  const t = String(text ?? '').replace(/\s+/g, ' ');
  const re = new RegExp(String.raw`,\s*(${US_STATE_NAMES})\b|,\s*([A-Z]{2})\b(?![a-z])` + (loose ? String.raw`|\s([A-Z]{2})\b(?![a-z])` : ''), 'gi');
  for (const m of t.matchAll(re)) {
    const code = m[1] ? US_STATES[m[1].toLowerCase()] : (m[2] ?? m[3]);
    if (!US_CODES.has(code) || (!m[1] && code !== (m[2] ?? m[3]))) continue;   // codes must be capitals: "in", "or", "me" are words
    if (!m[1] && !/[A-Z]{2}/.test(m[2] ?? m[3])) continue;
    const city = cityBefore(t.slice(0, m.index), loose);
    const asState = US_STATES[city.toLowerCase()];   // "Virginia, MD" is two states; "New York, NY" / "Washington, DC" are cities
    if (city && (!asState || asState === code || (code === 'DC' && /^washington$/i.test(city)))) return `${city}, ${code}`;
  }
  return '';
}
export function cityState(job) {
  const loc = String(job.location_jd ?? '').trim();
  if (/^\W*(?:100\s*%\s*)?remote\b/i.test(loc)) return 'Remote';
  const jd = cleanJd(job.jd_text ?? '');
  const labelled = [...jd.matchAll(/(?:^|\n)\s*(?:job\s+|work\s+)?locations?\s*[:\-–]+\s*([^\n]{2,90})/gi)].map(m => m[1]);
  for (const [text, loose] of [[loc, true], ...labelled.map(l => [l, true]), [job.title, false], [jd.slice(0, 1500), false]]) {
    const hit = findCityState(text, loose);
    if (hit) return hit;
  }
  // nvoids' column ("Phoenix, Arizona, USA"): only if the posting itself names that city and state.
  const listed = /^\s*([^,]+),\s*([^,]+)/.exec(job.location_listed ?? '');
  if (listed) {
    const code = US_STATES[listed[2].trim().toLowerCase()] ?? (US_CODES.has(listed[2].trim()) ? listed[2].trim() : '');
    const city = listed[1].trim();
    const hay = `${job.title ?? ''}\n${jd}`;
    const named = (w) => new RegExp(String.raw`(?<![A-Za-z])${escapeRegExp(w)}(?![A-Za-z])`, 'i').test(hay);
    if (code && !/^remote$/i.test(city) && named(city) && (new RegExp(String.raw`\b${code}\b`).test(hay) || named(listed[2].trim()))) return `${city}, ${code}`;
  }
  if (/\b(?:100\s*%\s*)?remote\b/i.test(`${loc} ${job.title ?? ''}`)) return 'Remote';
  return '';
}

// Where the job is, as the pieces we look for: "Louisville KY" → ["Louisville, KY", "Louisville KY"].
export function placeStrings(job) {
  const out = new Set();
  for (const raw of [job?.location_jd, job?.location_listed]) {
    const p = String(raw ?? '').replace(/\s*[(|–-].*$/, '').replace(/,?\s*(?:USA|United States)$/i, '').trim();
    if (p.length < 4 || /^(?:remote|hybrid|onsite|on-site)\b/i.test(p)) continue;
    if (NAMES_ROLE(p) || AI_WORD.test(p)) continue;   // a mis-read "location" like "AI Engineer" is not a place
    const m = /^([A-Za-z .'-]{3,}?)\s*,?\s+([A-Za-z][A-Za-z ]+)$/.exec(p);
    out.add(p);
    if (m) { out.add(`${m[1]}, ${m[2]}`); out.add(`${m[1]} ${m[2]}`); }
  }
  return [...out];
}

// Cut the job's own location out of a role title ("AI Engineer Louisville KY" → "AI Engineer").
export function withoutPlace(title, job) {
  let t = title;
  for (const p of placeStrings(job)) {
    const re = new RegExp(String.raw`\s*(?:[-–|,:/]|\b(?:in|at|for)\b)?\s*\(?${escapeRegExp(p)}\)?`, 'ig');
    const next = t.replace(re, '').trim();
    if (next.length >= 3) t = next;
  }
  return t.replace(/\s*[-–|,:/(]+\s*$/, '').trim();
}
