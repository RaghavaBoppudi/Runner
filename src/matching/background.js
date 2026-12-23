// The sentence about your background in the email ("My background includes …"): which themes fit this job and resume.
import { SIGN_OFF } from '../text/patterns.js';

// A phrase is used only when its topic is in the JD AND in the resume being attached (every `cv` pattern
// must be found), so the email never claims experience the resume doesn't show.
// Picked: production work first, then at most one industry (`domain`), then whatever the JD stresses most.
// Mentions in a "Preferred / Nice to have" section count for little, so a preferred skill never beats a required one.
const FINANCE_JD = /fraud|payments?|cards?\b|transactions?|banking|\bbank\b|financial|fintech|amex|american express|credit/gi;
const THEMES = [
  { jd: /\b(?:lead|mentor|team leadership|technical lead)\b/gi,
    need: [/\bjava\b/i],
    cv: [/\bjava\b/i, /lead|mentor|team/i],
    say: 'leading Java full-stack delivery, mentoring engineers, and building secure, scalable microservices' },
  { jd: /\b(?:production|deploy\w*)\b[\s\S]{0,80}\bmodels?\b|\bmodels?\b[\s\S]{0,80}\b(?:production|deploy\w*)\b|predictive|classification/gi,
    cv: [/\bproduction\b/i, /\bmodels?\b/i], say: 'building production ML models', first: true },
  { jd: FINANCE_JD, cv: [/fraud/i, /payment/i], say: 'financial fraud and payment transaction pipelines', domain: true },
  { jd: FINANCE_JD, cv: [/fraud/i], say: 'fraud detection models', domain: true },
  { jd: /\bhealth\w*|clinical|patients?|medical/gi, cv: [/health|clinical|patient|medical/i], say: 'healthcare and clinical data platforms', domain: true },
  { jd: /insurance|underwrit\w*|\bclaims\b/gi, cv: [/insurance|underwrit/i], say: 'insurance claims and underwriting workflows', domain: true },
  { jd: /retail|e-?commerce|catalog\w*/gi, cv: [/retail|e-?commerce|catalog/i], say: 'retail and e-commerce data products', domain: true },
  { jd: /governance|metadata|lineage|data quality|data stewards?|master data|data catalog\w*/gi,
    cv: [/governance/i, /lineage|metadata|data quality|purview|unity catalog|collibra|data catalog/i],
    say: 'establishing data governance, metadata lineage, data quality frameworks' },
  // Two phrasings of collaboration; backgroundFor keeps only the first that applies.
  { jd: /\bpartner\w*|collaborat\w*|stakeholders?|cross-functional\w*/gi, need: [/power ?bi/i, /architect/i],
    cv: [/power ?bi/i, /architect/i], say: 'collaborating cross-functionally across architecture and Power BI reporting teams', collab: true },
  { jd: /\bpartner\w*|collaborat\w*|stakeholders?|cross-functional\w*/gi,
    cv: [/stakeholder|cross-functional|collaborat|partner/i], say: 'collaborating cross-functionally with business and engineering stakeholders', collab: true },
  { jd: /\bcloud\b|mlops|ci\/cd|kubernetes|\bdeploy\w*/gi, cv: [/mlops|kubernetes|docker|sagemaker|azure ml|vertex|mlflow|kubeflow|ci\/cd/i],
    say: 'deploying cloud-native architectures with MLOps' },
  { jd: /\betl\b|data pipelines?|ingestion|data integration/gi, cv: [/\betl\b|data pipelines?|ingestion/i], say: 'building scalable ETL and data pipelines' },
  { jd: /generative|gen ?ai\b|\bllms?\b|\brag\b|large language/gi, cv: [/\bllms?\b|\brag\b|generative|langchain/i], say: 'LLM and RAG applications' },
  { jd: /agentic|ai agents?|multi-agent/gi, cv: [/agentic|ai agents?|multi-agent|langgraph|crewai|autogen/i], say: 'agentic AI workflows' },
  { jd: /recommend\w*/gi, cv: [/recommend/i], say: 'recommendation systems' },
  { jd: /\bnlp\b|natural language/gi, cv: [/\bnlp\b|natural language/i], say: 'NLP solutions' },
  { jd: /computer vision|\bimages?\b|\bvideo\b/gi, cv: [/computer vision|image|video|opencv|yolo/i], say: 'computer vision models' },
  { jd: /forecast\w*|time[- ]series/gi, cv: [/forecast|time[- ]series/i], say: 'forecasting models' },
];

// Split the JD into what it requires and what it only prefers.
function jdSections(jd) {
  const lines = jd.split('\n');
  // Stop at the recruiter's sign-off: "Senior Technical Recruiter - HealthTech" is not about the job.
  const sign = lines.findIndex((l, i) => i > 3 && SIGN_OFF.test(l));
  if (sign > 0) lines.length = sign;
  let pref = false;
  const req = [], prefd = [];
  for (const l of lines) {
    if (/^\s*(?:preferred|nice[- ]to[- ]have|good[- ]to[- ]have|desired|bonus|plus)\b/i.test(l)) pref = true;
    else if (/^\s*(?:must[- ]have|required|requirements|responsibilities|qualifications|skills|job description|keywords)\b/i.test(l)) pref = false;
    if (/^\s*keywords\s*:/i.test(l)) continue;   // nvoids' auto-generated keyword line is noise
    (pref ? prefd : req).push(l);
  }
  return { req: req.join('\n'), pref: prefd.join('\n') };
}

const count = (re, text) => (text.match(re) || []).length;

export function backgroundFor(jd, resumeText) {
  const { req, pref } = jdSections(jd);
  const all = `${req}\n${pref}`;
  const hits = THEMES
    .map((t, i) => ({ ...t, i, weight: count(t.jd, req) + 0.25 * count(t.jd, pref) }))
    .filter(t => t.weight > 0 && (t.need ?? []).every(re => re.test(all)) && t.cv.every(re => re.test(resumeText)));
  const firstCollab = hits.find(t => t.collab);
  const usable = hits.filter(t => !t.collab || t === firstCollab);
  const first = usable.filter(t => t.first);
  const domain = usable.filter(t => t.domain).slice(0, 1);   // list order = most specific first
  const rest = usable.filter(t => !t.first && !t.domain).sort((a, b) => b.weight - a.weight || a.i - b.i);
  // A third topic only when the JD really stresses it, so the sentence stays focused.
  return [...first, ...domain, ...rest].filter((t, k) => k < 2 || (k === 2 && t.weight >= 2)).map(t => t.say);
}
