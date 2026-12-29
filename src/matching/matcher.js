// Weighted keyword matching between a JD and a resume — ported from the Python nvoids-resume-mailer.
//
//   score = share (0–100) of the JD's keyword WEIGHT that the resume also has
//
// A JD skill weighs more when it is in the job title (×2.5), in a "Required / Must have / Skills" section
// (×1.5), or repeated; skills everyone lists (Python, SQL, "AI", "machine learning"…) weigh half; a skill
// only in a "Preferred / Nice to have" section weighs a quarter. A resume with a closely related tool
// gets partial credit (PyTorch toward TensorFlow), and "AWS or Azure" in a JD is satisfied by either one.
// Terms outside the vocabulary count only when phrases.js reads them as a skill; filler and industry background don't.
// It is explainable: every point comes from a named, matched skill.
import { RELATED_PAIRS } from './vocab.js';

// Counted for scoring but never named in the email ("…experience across AI, …" reads oddly).
export const EMAIL_OMIT = new Set(['ai']);

const RELATED = new Map();
for (const [a, b, credit] of RELATED_PAIRS) {
  if (!RELATED.has(a)) RELATED.set(a, new Map());
  if (!RELATED.has(b)) RELATED.set(b, new Map());
  RELATED.get(a).set(b, credit);
  RELATED.get(b).set(a, credit);
}

// resumeTerms: Map skill → mentions in the resume.
export function matchOne(weights, resumeTerms, groups = []) {
  const grouped = new Set(groups.flatMap(g => [...g]));
  let total = 0, got = 0, depth = 0;
  const matched = [], missing = [], related = [];
  for (const [k, w] of weights) {
    if (grouped.has(k)) continue;
    total += w;
    if (resumeTerms.has(k)) { matched.push([k, w]); got += w; depth += w * Math.log(1 + resumeTerms.get(k)); continue; }
    missing.push([k, w]);
    const opts = RELATED.get(k);
    if (!opts) continue;
    let best = null;
    for (const [via, credit] of opts) if (resumeTerms.has(via) && (!best || credit > best[1])) best = [via, credit];
    if (best) { got += w * best[1]; related.push([k, best[0], w * best[1]]); }
  }
  for (const g of groups) {
    const members = [...g].filter(k => weights.has(k));
    if (!members.length) continue;
    const gw = members.reduce((s, k) => s + weights.get(k), 0);
    total += gw;
    const present = members.filter(k => resumeTerms.has(k));
    if (present.length) {
      const best = present.sort((a, b) => weights.get(b) - weights.get(a))[0];
      matched.push([best, gw]); got += gw; depth += gw * Math.log(1 + resumeTerms.get(best));
    } else {
      missing.push([members.sort((a, b) => weights.get(b) - weights.get(a))[0], gw]);
    }
  }
  matched.sort((a, b) => b[1] - a[1]);
  missing.sort((a, b) => b[1] - a[1]);
  return { score: total ? (100 * got) / total : 0, matched, missing, related, depth };
}
