// Which kind of job this is (Java, AI, cloud, data…), and what a resume from another family loses for it. The families
// and their tuning are in resume-lanes.json.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../core/config.js';

// resume-lanes.json: family/cluster/resistance tuning for the match score, and the near-tie gap. Re-read whenever it
// changes, so edits apply without a restart. It's your own (gitignored); without one, the neutral
// resume-lanes.example.json that ships with Runner is used.
let lanesCache = { mtimeMs: -1, value: null };
const lanesPath = () => { const own = join(ROOT, 'resume-lanes.json'); return existsSync(own) ? own : join(ROOT, 'resume-lanes.example.json'); };
export function lanes() {
  const path = lanesPath();
  const fallback = { tie_gap: 3 };
  try {
    const { mtimeMs } = statSync(path);
    if (mtimeMs !== lanesCache.mtimeMs || path !== lanesCache.path) lanesCache = { mtimeMs, path, value: { ...fallback, ...JSON.parse(readFileSync(path, 'utf8')) } };
    return lanesCache.value;
  } catch { return fallback; }
}

const words = (s) => ` ${String(s ?? '').toLowerCase().replace(/[^a-z0-9+#]+/g, ' ').trim()} `;   // "AI/ML Engineer/AZ" → " ai ml engineer az " 

// ── Damage formula ───────────────────────────────────────────────────────────
//   final = Base × DmgType × Crit × Res × Def × RoleFit
//   Base    weighted JD skill coverage (0–100); remains the score's anchor.
//   DmgType stack evidence adjustment (0.90–1.00). Breadth can preserve the score, never inflate it.
//   Crit    small calibration factor (×1.02 for explicitly curated folders when Base ≥ 50).
//   Res     family mismatch penalty. Family is read from configured folders or inferred from resume skills.
//   RoleFit modestly rewards evidence aligned with senior/lead titles; others stay neutral.
//   The result never exceeds Base: the factors can only take away.

function familyOf(folder, cfg, resumeTerms = new Map()) {
  for (const [fam, folders] of Object.entries(cfg.families ?? {})) if (folders.map(String).includes(String(folder))) return [fam];
  // Most current resumes are named files, not numbered folders. Their curated filenames are much more
  // discriminative than body text, where broad keyword mentions otherwise make every resume look alike.
  const rawName = String(folder ?? '').toLowerCase();
  const name = rawName.replace(/[_-]+/g, ' ');
  const compactName = name.replace(/[^a-z0-9]/g, '');
  const named = [];
  if (/java|j2ee|spring|backend/.test(compactName)) named.push('java');
  if (/ai|ml|llm|genai|agentic|machinelearning/.test(compactName)) named.push('ai');
  if (/aws|azure|gcp|cloud|devops|sre|platform/.test(compactName)) named.push('cloud');
  if (/data|analytics|scientist|snowflake|databricks|spark/.test(compactName)) named.push('ds');
  if (named.length) return named;
  // Fallback for files without a meaningful specialty in their name.
  const has = (...keys) => keys.filter(k => resumeTerms.has(k)).length;
  const out = [];
  if (has('java', 'spring boot', 'j2ee', 'hibernate', 'spring') >= 3) out.push('java');
  if (has('llm', 'rag', 'agentic ai', 'generative ai', 'langchain', 'langgraph', 'pytorch', 'tensorflow', 'machine learning') >= 4) out.push('ai');
  if (has('aws', 'azure', 'gcp', 'kubernetes', 'terraform', 'docker', 'devops') >= 4) out.push('cloud');
  if (has('databricks', 'snowflake', 'spark', 'pyspark', 'airflow', 'data engineering') >= 4) out.push('ds');
  return out;
}

// Every family the title names, in the order of `job_families` ("Java Lead [AI driven]" → java + ai).
export function jobFamilies(title, cfg) {
  const t = words(title);
  const fams = (cfg.job_families ?? []).filter(([, phrases]) => phrases.some(p => t.includes(words(p)))).map(([fam]) => fam);
  // An `exclusive` family wins alone: "AI Governance Consultant" is a governance job, not also an AI one.
  const only = fams.find(f => (cfg.exclusive ?? []).includes(f));
  return only ? [only] : fams;
}

// Clusters the JD really spans: at least 2 of its skills, or 15% of its keyword weight.
export function clustersIn(weights, cfg) {
  const total = [...weights.values()].reduce((s, w) => s + w, 0) || 1;
  const out = [];
  for (const [name, keys] of Object.entries(cfg.clusters ?? {})) {
    const hit = keys.filter(k => weights.has(k));
    const w = hit.reduce((s, k) => s + weights.get(k), 0);
    if (hit.length >= 2 || w / total >= 0.15) out.push({ name, keys: hit, weight: w });
  }
  return out;
}

export function damage({ base, folder, jobFams, jdClusters, resumeTerms, resumeText, title, cfg }) {
  const uniqueClusterSkills = [...new Set(jdClusters.flatMap(c => c.keys))];
  const stackCoverage = uniqueClusterSkills.length
    ? uniqueClusterSkills.filter(k => resumeTerms.has(k)).length / uniqueClusterSkills.length
    : 1;
  const dmgType = 0.90 + 0.10 * stackCoverage;
  const crit = (cfg.custom ?? []).map(String).includes(String(folder)) && base >= 50 ? 1.02 : 1.0;
  const families = familyOf(folder, cfg, resumeTerms);
  const familyClashes = jobFams.flatMap(j => families.map(f => cfg.resistance?.[j]?.[f] ?? 0));
  const R = familyClashes.length ? Math.min(...familyClashes) : 0;
  const res = R >= 75 ? 100 / (4 * R + 100) : 1 - R / 100;
  const def = Number(cfg.seniority ?? 1) || 1;
  const leadRole = /\b(?:lead|team lead|technical lead)\b/i.test(title);
  const seniorRole = /\b(?:senior|sr\.?)\b/i.test(title);
  const leadershipEvidence = /\b(?:lead|led|mentor|mentoring|technical leadership|team of)\b/i.test(resumeText);
  const years = [...resumeText.matchAll(/\b(\d{1,2})\s*\+?\s*years?\b/gi)].map(m => Number(m[1]));
  const maxYears = Math.max(0, ...years);
  const roleFit = leadRole ? (leadershipEvidence ? 1.03 : 0.98)
    : seniorRole && maxYears >= 8 ? 1.02
    : 1.0;
  return Math.min(base, base * dmgType * crit * res * def * roleFit);
}

// The job family for a title, using resume-lanes.json (for neutral fallbacks elsewhere).
export const familyForTitle = (title) => jobFamilies(title, lanes())[0] ?? '';
