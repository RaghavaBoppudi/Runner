// The skills Runner knows (vocab.js), as patterns, and how often a text names them.
import { escapeRegExp } from '../text/patterns.js';
import { GENERIC, VOCAB } from './vocab.js';

const GENERIC_WEIGHT = 0.5;

const aliasPattern = (a) => a.split(/\s+/).map(escapeRegExp).join('[\\s\\-]+');

export const TERMS = new Map();   // key → { key, display, weight, re }
for (const [display, aliases] of VOCAB) {
  const key = display.toLowerCase();
  // A skill can be extended in a later vocabulary group. Merge spellings instead of
  // silently replacing earlier aliases (for example JavaScript / ECMAScript).
  const prior = TERMS.get(key);
  const spellings = [...new Set([key, ...(prior?.spellings ?? []), ...aliases.map(a => a.toLowerCase())])].sort((a, b) => b.length - a.length);
  TERMS.set(key, {
    key, display, spellings,
    weight: GENERIC.has(key) ? GENERIC_WEIGHT : 1,
    re: new RegExp(`(?<![a-z0-9])(?:${spellings.map(aliasPattern).join('|')})(?![a-z0-9])`, 'g'),
  });
}

export const normalize = (t) => String(t ?? '').toLowerCase().replace(/[–—]/g, '-').replace(/’/g, "'").replace(/ /g, ' ');

// Skill → number of mentions in the text.
export function countTerms(text) {
  const norm = normalize(text);
  const out = new Map();
  for (const t of TERMS.values()) {
    const n = (norm.match(t.re) || []).length;
    if (n) out.set(t.key, n);
  }
  return out;
}

export function literalTermPattern(term, flags = 'g') {
  const phrase = normalize(term).trim().split(/\s+/).map(escapeRegExp).join('[\\s-]+');
  return new RegExp(`(?<![a-z0-9])${phrase}(?![a-z0-9])`, flags);
}

export function countLiteralTerm(text, term) {
  return (normalize(text).match(literalTermPattern(term)) ?? []).length;
}

export const display = (key) => TERMS.get(key)?.display ?? key;
