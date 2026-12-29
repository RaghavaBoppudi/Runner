// Whether two postings are the same job: how many words their descriptions share, and whether they carry one title.
import { config } from '../core/config.js';

const NOISE = /https?:\/\/\S+|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\d+/gi;
const STOP = new Set(['the', 'and', 'for', 'with', 'you', 'will', 'this', 'that', 'from', 'are', 'job', 'role', 'opening',
  'position', 'please', 'send', 'resume', 'email', 'keywords', 'regards', 'thanks']);
// A draft's warning boxes compare its JD with dozens of earlier ones on every draw, and the same JDs come up again for
// the next draft, so each text's words are kept (the cache is emptied when it gets big). Callers never change a set.
const wordCache = new Map();
const MAX_WORDS = 400;
function coreWords(text) {
  const key = String(text ?? '');
  let set = wordCache.get(key);
  if (!set) {
    const words = (key.toLowerCase().replace(NOISE, ' ').match(/[a-z]{3,}/g) ?? []).filter(w => !STOP.has(w));
    set = new Set(words.slice(0, MAX_WORDS));
    if (wordCache.size >= 2000) wordCache.clear();
    wordCache.set(key, set);
  }
  return set;
}
// The core words two postings share, and how many each has.
function overlap(a, b) {
  const A = coreWords(a), B = coreWords(b);
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return { shared, sizeA: A.size, sizeB: B.size };
}
// Jaccard similarity of the two postings' core words (0–1).
export function similarity(a, b) {
  const { shared, sizeA, sizeB } = overlap(a, b);
  return sizeA && sizeB ? shared / (sizeA + sizeB - shared) : 0;
}
/** similarity(), or 0 when it is below `min`. Comparing one posting with hundreds, most are ruled out by length alone. */
export function similarityAtLeast(min, a, b) {
  const sizeA = coreWords(a).size, sizeB = coreWords(b).size;
  if (Math.min(sizeA, sizeB) < min * Math.max(sizeA, sizeB)) return 0;
  const s = similarity(a, b);
  return s >= min ? s : 0;
}
// How much of the shorter posting is inside the longer one (0–1). Catches the same job forwarded with a thread,
// a disclaimer or a candidate form wrapped around it, where similarity() drops because of the extra text.
function containment(a, b) {
  const { shared, sizeA, sizeB } = overlap(a, b);
  return sizeA && sizeB ? shared / Math.min(sizeA, sizeB) : 0;
}

// Title as a repost key: drop location/visa/contract noise so "AI Engineer - Dallas, TX" == "AI Engineer".
function normTitle(t) {
  return String(t ?? '').toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/\b(?:urgent(?:ly)?|immediate|hiring|need(?:ed)?|requirement|opening|for|job opportunity|looking for)\b/g, ' ')
    .replace(/\s*(?:[|:–-]|\bat\b|\bin\b)\s*(?:remote|hybrid|onsite|on-site|location|local|w2|c2c|contract|[a-z .]+,\s*[a-z]{2}\b).*$/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

// Same title AND the same posting underneath. A recruiter often has two different roles under one title ("AWS AI
// Engineer" for two clients), so the title alone never decides it. Returns '' (not the same job), 'text' (title and
// JD match) or 'title' (title matches and a JD is too short to compare, so the title is all there is to go on).
const MIN_WORDS = 30;
export function sameJob(titleA, jdA, titleB, jdB) {
  const nt = normTitle(titleA);
  if (!nt || normTitle(titleB) !== nt) return '';
  if (Math.min(coreWords(jdA).size, coreWords(jdB).size) < MIN_WORDS) return 'title';
  return containment(jdA, jdB) >= config.sameJobContainment ? 'text' : '';
}
export const sameJobWhy = (kind) => kind === 'title' ? 'same job title (the job description is too short to compare)' : 'same job title and job description';
