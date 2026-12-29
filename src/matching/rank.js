// Ranks your resumes for a job. Fully local (no API):
//   score = weighted keyword coverage (matcher.js: the share of the JD's skill weight the resume has),
//   adjusted for stack coverage and family fit (job-family.js, resume-lanes.json)
//   near-ties (within resume-lanes.json `tie_gap`) → the embedding model (embeddings.js) as a second opinion on
//   meaning. The top-scoring resume always wins.
import { cleanJd } from '../text/posting.js';
import { backgroundFor } from './background.js';
import { chunk, embed, semanticScore } from './embeddings.js';
import { altGroups, jdWeights, unlistedTerms } from './jd-skills.js';
import { clustersIn, damage, jobFamilies, lanes } from './job-family.js';
import { EMAIL_OMIT, matchOne } from './matcher.js';
import { loadLibrary } from './resume-library.js';
import { countLiteralTerm, display } from './terms.js';

// Skills from the resume itself, used to top up the skills line when the JD names few ("…, Python, and SQL").
// Only universal ones, so the line never drifts to tools the JD has nothing to do with.
const CORE_SKILLS = ['Java', 'Spring Boot', 'Microservices', 'REST APIs', 'SQL'];

// Everything about the JD that scoring needs, worked out once per job (the JD embedding is the slow part).
export async function jdContext(jdText, title) {
  const cfg = lanes();
  const weights = jdWeights(title, jdText);
  const { skills: extraSkills, industries } = unlistedTerms(jdText);
  for (const [key, skill] of extraSkills) weights.set(key, skill.weight);
  const groups = altGroups(title, jdText, extraSkills);
  const jdVecs = await embed(chunk(cleanJd(jdText)));
  const method = jdVecs ? 'weighted keywords + JD skill lists + AI tie-break' : 'weighted keywords + JD skill lists';
  const skillName = key => extraSkills.get(key)?.label ?? display(key);
  const jobFams = jobFamilies(title, cfg);
  return { cfg, jdText, title, weights, extraSkills, industries, groups, jdVecs, method, skillName, jobFams, jobFam: jobFams.join('+'), jdClusters: clustersIn(weights, cfg) };
}

// One resume's score against the JD. `familyKey` is what its family is read from (its ID, or an uploaded file's name).
export function scoreResume(r, ctx, familyKey = r.folder) {
  const { cfg, jdText, title, weights, extraSkills, industries, groups, jdVecs, skillName, jobFams, jdClusters } = ctx;
  const shown = (pairs) => pairs.map(([k]) => k).filter(k => !EMAIL_OMIT.has(k)).map(skillName);
  const resumeTerms = new Map(r.terms);
  for (const [key, skill] of extraSkills) {
    const count = countLiteralTerm(r.text, skill.label);
    if (count) resumeTerms.set(key, count);
  }
  const m = matchOne(weights, resumeTerms, groups);
  const sem = semanticScore(jdVecs, r.vecs);
  const final = damage({ base: m.score, folder: familyKey, jobFams, jdClusters, resumeTerms: r.terms, resumeText: r.text, title, cfg });
  return {
    folder: r.folder, name: r.name, path: r.path,
    score: Math.min(100, Math.round(final)), final, keyword: Math.round(m.score),
    semantic: sem === null ? null : Math.round(sem * 100), depth: m.depth,
    matched: shown(m.matched), missing: shown(m.missing),
    related: m.related.map(([k, via]) => `${display(k)} (via ${display(via)})`),
    industry: industries.filter(label => !countLiteralTerm(r.text, label)),   // asked for, not in this resume; not scored
    background: backgroundFor(jdText, r.text),
    core: CORE_SKILLS.filter(k => r.terms.has(k.toLowerCase())),
    why: '',
  };
}

// Returns every resume, the chosen one first, each with its score, the skills behind it and why it was chosen.
export async function rankResumes(jdText, title = '') {
  const library = await loadLibrary();
  if (!library.length) return { ranked: [], method: 'none', jdSkills: [] };

  const ctx = await jdContext(jdText, title);
  const { cfg, jobFam } = ctx;
  const ignored = new Set((cfg.ignore ?? []).map(String));   // e.g. a duplicate folder
  const scored = library.filter(r => !ignored.has(r.folder)).map(r => scoreResume(r, ctx))
    .sort((a, b) => b.final - a.final || b.depth - a.depth || a.folder.localeCompare(b.folder, undefined, { numeric: true, sensitivity: 'base' }));

  // Pick: the top scorer, with near-ties (within `tie_gap`) going to the higher AI similarity.
  const top = scored[0];
  const close = scored.filter(r => top.final - r.final <= cfg.tie_gap);
  const chosen = close.sort((a, b) => (b.semantic ?? 0) - (a.semantic ?? 0) || b.final - a.final)[0];
  chosen.why = close.length > 1 ? `near-tie with ${close.length - 1} other resume(s); decided by AI similarity` : 'best fit';
  if (jobFam) chosen.why += ` · ${jobFam.toUpperCase()} job`;

  const ranked = [chosen, ...scored.filter(r => r !== chosen)];
  return { ranked, method: `damage formula (${ctx.method})`, jdSkills: [...ctx.weights.keys()].map(ctx.skillName) };
}
