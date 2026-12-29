// Reading where you live from a bare answer: they ask "Visa location ??" and you write back "H1B and Dallas, TX".
// Nothing in your own line says it is where you live; their question, quoted under your reply, does. So a line counts
// only when they asked, and when it holds nothing but the place and other short answers ("H1B", "open to relocate"):
// "Interested in the Plano, TX role" is not an answer. Text in, place out, like statement.js.
import { findCityState, knownCity } from '../../text/place.js';
import { ownText } from '../messages.js';

const ASKED = /\b(?:locations?|located|where\s+(?:are|do)\s+you|based|residing|city)\b/i;
// What else such a line may hold: a greeting, visa status, availability to move or start.
const OTHER_ANSWERS = new Set(`i im i'm am i've have has my is it's its a an and on in at with the currently now right here sure yes yeah ok okay
  visa status work authorization permit h1 h1b h-1b h1-b h4 ead h4ead gc green card gcead usc us citizen opt cpt stem tn l2 e3
  open to relocate relocation willing relocating anywhere location current onsite hybrid remote also thanks thank you`.split(/\s+/));

// The email a reply answers, as its writer's own words: the first level of ">" lines, without what they quoted in turn.
function askedText(plain) {
  const lines = String(plain ?? '').replace(/\r/g, '').split('\n');
  const from = lines.findIndex((l) => /^\s*>/.test(l));
  return from < 0 ? '' : ownText(lines.slice(from).filter((l) => /^\s*>/.test(l)).map((l) => l.replace(/^\s*> ?/, '')).join('\n'));
}

// findCityState takes the capitalised words before the state, so "H1B Dallas, TX" and "Not Edison, NJ" need a second look.
function placeOf(text) {
  const read = findCityState(text, true), known = knownCity(text);
  if (!read || (known && known.slice(-2) === read.slice(-2))) return known;
  const words = read.split(',')[0].split(' ');
  while (words.length && (OTHER_ANSWERS.has(words[0].toLowerCase()) || /^hb?$/i.test(words[0]))) words.shift();
  return words.length && !/^(?:not?|never|near|outside|except)$/i.test(words[0]) ? `${words.join(' ')}${read.slice(-4)}` : '';
}

function placeAlone(line) {
  const text = line.trim().replace(/^(?:hi|hello|hey|dear)\b[^,:!-]{0,40}[,:!-]\s*/i, '');   // "Hi Pallavi, "
  if (!text || text.length > 120) return '';
  const place = placeOf(text);
  if (!place) return '';
  const inPlace = new Set(place.toLowerCase().split(/[\s,]+/));
  // The state may be written out ("Texas"): the word right after the city's.
  const rest = text.replace(new RegExp(String.raw`(${place.split(',')[0].replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')})\s*,?\s*(?:new|north|south|west|rhode)?\s*[a-z]+(?:\s+\d{5})?`, 'i'),
    (all, city) => (findCityState(all, true) ? ' ' : all.replace(city, ' ')));
  const words = rest.toLowerCase().replace(/’/g, "'").split(/[^a-z0-9'-]+/).filter((w) => w && w !== '-');
  return words.every((w) => OTHER_ANSWERS.has(w) || inPlace.has(w)) ? place : '';
}

/** { place, quote } when this reply is a bare answer to "where are you?", or null. plain: the email's plain text. */
export function findAnswer(plain) {
  if (!ASKED.test(askedText(plain))) return null;
  for (const line of ownText(plain).split('\n')) {
    const place = placeAlone(line);
    if (place) return { place, quote: line.trim().slice(0, 240) };
  }
  return null;
}
