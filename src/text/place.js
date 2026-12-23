// Where a job is, as "City, ST" for the subject line, and the checks that keep the location out of the body.
// Order: the JD's own location line → the posting title → the JD text → nvoids' location column (that one is
// often wrong — "Trenton, Utah" — so it is used only when the JD or title also names that city and state).
// Several locations → the first. A remote-first location → "Remote". Nothing found → '' (subject drops the part).
import { cleanJd } from '../matching/matcher.js';
import { escapeRegExp } from './patterns.js';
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
  const seg = text.split(/\|\||[|/:;,()\[\]•–—]|\s-+\s|\s-|-\s|\bat\b|\bin\b|\bfor\b|\bfrom\b|\bnear\b|\bto\b/i).pop() ?? '';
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
  const t = String(text ?? '').replace(/\s+/g, ' ')
    .replace(/\b(Corpus|Santa|San|Los|Las|Fort|New|El|Saint|Berkeley(?=, Heights)), (?=[A-Z][a-z])/g, '$1 ');   // a stray comma: "Corpus, Christi, TX"
  const re = new RegExp(String.raw`,\s*(${US_STATE_NAMES})\b|,\s*([A-Z]{2})\b(?![a-z])` + (loose ? String.raw`|\s([A-Z]{2})\b(?![a-z])` : ''), 'gi');
  for (const m of t.matchAll(re)) {
    const code = m[1] ? US_STATES[m[1].toLowerCase()] : (m[2] ?? m[3]);
    if (!US_CODES.has(code) || (!m[1] && code !== (m[2] ?? m[3]))) continue;   // codes must be capitals: "in", "or", "me" are words
    if (!m[1] && !/[A-Z]{2}/.test(m[2] ?? m[3])) continue;
    const rest = t.slice(m.index + m[0].length);
    if (m[2] === 'OR' && /^\s+[A-Z][A-Za-z. ]+,?\s+[A-Z]{2}\b/.test(rest)) continue;   // "Nashville, OR Tampa, FL": the word "or"
    if (/^(?:OR|IN)$/.test(m[3] ?? '') && /^\s+[A-Z]/.test(rest)) continue;             // "ON SITE IN DC"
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
  for (const [text, loose] of [[loc, true], ...labelled.map(l => [l, true]), [job.title, false]]) {
    const hit = findCityState(text, loose);
    if (hit) return listedBefore(text, hit) || hit;
  }
  const inText = findCityState(jd.slice(0, 1500), false);
  if (inText) return inText;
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

// ── Comparing places ─────────────────────────────────────────────────────────

// Cities postings name without a state ("NYC", "Las Vegas", "Plano/Atlanta").
const KNOWN_CITIES = { nyc: 'New York, NY', 'new york city': 'New York, NY', manhattan: 'New York, NY', brooklyn: 'New York, NY', 'jersey city': 'Jersey City, NJ',
  'las vegas': 'Las Vegas, NV', dallas: 'Dallas, TX', plano: 'Plano, TX', irving: 'Irving, TX', frisco: 'Frisco, TX', 'fort worth': 'Fort Worth, TX',
  austin: 'Austin, TX', houston: 'Houston, TX', 'san antonio': 'San Antonio, TX', atlanta: 'Atlanta, GA', alpharetta: 'Alpharetta, GA', chicago: 'Chicago, IL',
  charlotte: 'Charlotte, NC', raleigh: 'Raleigh, NC', boston: 'Boston, MA', seattle: 'Seattle, WA', phoenix: 'Phoenix, AZ', tempe: 'Tempe, AZ',
  scottsdale: 'Scottsdale, AZ', denver: 'Denver, CO', 'san francisco': 'San Francisco, CA', 'san jose': 'San Jose, CA', 'santa clara': 'Santa Clara, CA',
  sunnyvale: 'Sunnyvale, CA', 'mountain view': 'Mountain View, CA', 'los angeles': 'Los Angeles, CA', 'san diego': 'San Diego, CA', tampa: 'Tampa, FL',
  orlando: 'Orlando, FL', miami: 'Miami, FL', philadelphia: 'Philadelphia, PA', pittsburgh: 'Pittsburgh, PA', minneapolis: 'Minneapolis, MN',
  indianapolis: 'Indianapolis, IN', cincinnati: 'Cincinnati, OH', cleveland: 'Cleveland, OH', nashville: 'Nashville, TN', detroit: 'Detroit, MI',
  baltimore: 'Baltimore, MD', milwaukee: 'Milwaukee, WI', 'salt lake city': 'Salt Lake City, UT' };
const KNOWN_CITY_RE = new RegExp(String.raw`\b(?:${Object.keys(KNOWN_CITIES).sort((a, b) => b.length - a.length).join('|')})\b`, 'gi');
// The first of several listed cities, when it is a well-known one written without its own state before the "City, ST"
// that was read: "Nashville, OR Tampa, FL" → "Nashville, TN", "Charlotte, Atlanta, Irving TX" → "Charlotte, NC".
// It must stand alone in the list, so "Dallas Parkway, Plano, TX" stays Plano.
const LISTED_CITY_RE = new RegExp(String.raw`(?:^|[,/|;:(–-]|\b(?:in|at|to|or|and)\b)\s*(${KNOWN_CITY_RE.source.slice(2, -2)})\s*(?:[,/|;&]|\b(?:or|and)\b|[A-Z]{2}\b)`, 'i');
function listedBefore(text, hit) {
  const t = String(text ?? '').replace(/\s+/g, ' '), at = t.toLowerCase().indexOf(hit.split(',')[0].toLowerCase());
  const m = at > 0 ? LISTED_CITY_RE.exec(t.slice(0, at)) : null;
  return m ? KNOWN_CITIES[m[1].toLowerCase()] : '';
}
const STATE_WORD_RE = new RegExp(String.raw`\b(?:${US_STATE_NAMES})\b(?!\s+(?:city|university))|\b(?:${[...US_CODES].join('|')})\b`, 'gi');

// Every place a piece of text names, as "City, ST", or "ST" for a state on its own: "Plano/Atlanta" → both,
// "NY / NJ, Tempe, AZ" → New York, New Jersey and Tempe.
function placesIn(text, { codes = true } = {}) {
  const out = new Set();
  // "Phoenix (AZ)", "Austin-TX-78753" and "Austin, Tx" are written "City, ST" first.
  let t = String(text ?? '').replace(/[#*]/g, '').replace(/\s+/g, ' ')
    .replace(/([A-Za-z])\s*\(([A-Z]{2})\)/g, '$1, $2').replace(/([a-z])-([A-Z]{2})\b/g, '$1, $2')
    .replace(/,\s*([A-Z][a-z])\b/g, (m, st) => US_CODES.has(st.toUpperCase()) ? `, ${st.toUpperCase()}` : m);
  for (let hit = findCityState(t, true), i = 0; hit && i < 12; hit = findCityState(t, true), i++) {
    out.add(hit);
    // Take the pair out and look for the next one.
    const [city, st] = hit.split(', ');
    const names = Object.keys(US_STATES).filter((n) => US_STATES[n] === st).join('|');
    const next = t.replace(new RegExp(String.raw`${escapeRegExp(city)}\s*,?\s*(?:${names}|${st})\b`, 'i'), ' | ');
    if (next === t) break;
    t = next;
  }
  t = t.replace(KNOWN_CITY_RE, (m) => { out.add(KNOWN_CITIES[m.toLowerCase()]); return ' | '; });
  for (const [m] of t.matchAll(STATE_WORD_RE)) {
    if (m.length === 2 && (!codes || m !== m.toUpperCase())) continue;   // "in", "or", "me" are words
    if (/^(?:IN|OR|ME|OK|HI)$/.test(m)) continue;            // …and so they are in an all-capitals line
    out.add(US_STATES[m.toLowerCase()] ?? m);
  }
  return [...out];
}

// Every place a job names in its location and title. Empty when it can be done remotely or names nowhere.
export function jobPlaces(job) {
  const loc = String(job.location_jd ?? ''), title = String(job.title ?? '');
  const where = `${loc} ${title}`;
  if (/\bremote\b/i.test(where) && !/\b(?:no|not)\s+(?:a\s+)?remote|\bhybrid\b|\bon-?\s?site\b|\bin[\s-]office\b|\bdays?\b/i.test(where)) return [];
  const main = cityState(job);
  if (main === 'Remote') return [];
  return [...new Set([...(main ? [main] : []), ...placesIn(loc), ...placesIn(title, { codes: false })])];   // a title's bare codes are often not states: "MS Fabric", "DE Lead"
}

const stateOf = (p) => /,\s*([A-Z]{2})$/.exec(p)?.[1] ?? '';
const cityKey = (p) => String(p).split(',')[0].toLowerCase().replace(/[^a-z ]/g, '').replace(/\bsaint\b/g, 'st').replace(/^(?:new york city|nyc)$/, 'new york').trim();
// A state on its own ("Texas", "TX", "California, relocation works"): the same place as any city in that state.
function stateOnly(p) {
  const [head, tail = ''] = String(p).split(',').map((s) => s.trim());
  const code = US_STATES[head.toLowerCase()] ?? (US_CODES.has(head) ? head : '');
  return code && !US_CODES.has(tail) && !US_STATES[tail.toLowerCase()] ? code : '';
}
// One typo apart (a wrong, missing, extra or swapped letter): "San Fransisco" is San Francisco.
function oneTypo(a, b) {
  if (a.length < 6 || b.length < 6 || a[0] !== b[0] || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i)
    || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}
export function samePlace(a, b) {
  const sa = stateOnly(a), sb = stateOnly(b);
  if (sa || sb) return (sa || stateOf(a)) === (sb || stateOf(b));
  const ca = cityKey(a), cb = cityKey(b), ta = stateOf(a), tb = stateOf(b);
  if (ca === cb) return !ta || !tb || ta === tb;
  return Boolean(ta) && ta === tb && oneTypo(ca, cb);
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
