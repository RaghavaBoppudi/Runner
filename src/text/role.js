// The role a posting is for, read from its noisy headline and its text: "URGENT :: Sr AI Engineer - W2 - Dallas, TX"
// → "Sr AI Engineer". Used for the email's subject and wording, and by the recruiter audit to spot job emails.
import { familyForTitle } from '../matching/job-family.js';
import { cleanJd } from './posting.js';
import { US_CODES, US_STATES } from './us-states.js';

// Posting titles are stuffed with noise: "No - Need TX Locals - ML Ops AI Engineer II // Coppell, TX 75019 | 3-Days/W",
// "URGENT REQUIREMENT : AI APP Engineer-W2-Onsite.-Atlanta, GA", "Only :: Contract :: Senior AI Engineer :: Fort Worth, TX".
// The headline is split into pieces at its separators; pieces that are only noise (urgency, visa, W2/C2C, local-only,
// work mode, cities/states, pay, durations, ticket numbers) are dropped, and the piece that names the role is kept.
// Words that name a role. ROLE_NOUN also counts a few that only mark where a role ends inside a title ("Admin",
// "Product Owner"); NAMES_ROLE, which decides whether a line names a role at all, leaves those out.
const ROLE_WORDS = 'engineers?|engineering|developers?|architects?|scientists?|leads?|consultants?|analysts?|managers?|specialists?|programmers?|administrators?|fde|sre|devsecops|devops|experts?|directors?|researchers?';
const ROLE_NOUN = new RegExp(String.raw`\b(?:${ROLE_WORDS}|admins?|sme|designers?|testers?|owners?)\b`, 'gi');
export const AI_WORD = /\b(?:AI|A\.I\.|ML|GenAI|Gen AI|LLMs?|NLP|MLOps|LLMOps|RAG|Agentic)\b/;
const STATE_CODES = [...US_CODES, 'Fl'].join('|');
// State codes that are also everyday words in titles ("Engineer OR Developer") only count as a place after a comma.
const LOOSE_CODES = STATE_CODES.split('|').filter(c => !['OR', 'IN', 'ME', 'OK', 'HI', 'DE', 'ID'].includes(c)).join('|');
const STATE_NAMES = Object.keys(US_STATES).filter((name) => US_STATES[name] !== 'DC').map((name) => name.replace(/\b[a-z]/g, (c) => c.toUpperCase())).join('|');
const STATES = `${STATE_CODES}|${STATE_NAMES}`;
const CITY_STATE = (words) => `[A-Z][A-Za-z.]+(?: [A-Z][A-Za-z.]+){0,${words - 1}}\\s*,\\s*(?:${STATES})\\b`;

// A piece, a parenthesis, or what trails the role that carries no role — only logistics.
const NOISE = new RegExp([
  String.raw`^(?:no|yes|only|need(?:ed|s)?|urgent(?:ly)?|asap|immediate(?:ly)?|hiring|now hiring|job|jobs|opening|job opening|job opportunity|requirement|urgent requirement|urgent need|urgent hiring|new requirement|title|technology|position|role|contract|long[- ]?term|short[- ]?term|c2c|corp to corp|w-?2|1099|c2h|remote|hybrid|on-?site|onsite|f2f|in[- ]?person|local|locals|direct client|client|genuine)(?:\s+(?:only|needed|required|role|position|opening|requirement|interview|candidates?|profiles?|contract|basis))*$`,
  String.raw`\blocals?\b`, String.raw`\bvisa\b`, String.raw`\bw-?2\b`, String.raw`\bc-?2-?[ch]\b`, String.raw`\bf2f\b`, String.raw`\binterview\b`,
  String.raw`\$\s?\d`, String.raw`\/\s?hr\b`, String.raw`\b\d+\+?\s*(?:years?|yrs?|months?|mos?|days?)\b`, String.raw`\bdays?\s*\/\s*w`, String.raw`^\d{3,}$`,
  String.raw`\b(?:usa|united states|canada)\b`, String.raw`\blocation\b`, String.raw`^(?:remote|hybrid|on-?site|onsite)\b`, String.raw`\bwork from (?:office|home)\b`,
  String.raw`\b(?:gc|usc|h-?1b|h4|ead|opt|cpt)\b`, String.raw`\bwithin\s+\d+\s*miles\b`,
].join('|'), 'i');
const HAS_PLACE = new RegExp(String.raw`(?:^|[\s,/(])(?:${LOOSE_CODES})(?=$|[\s,/)\d])|,\s*(?:${STATE_CODES})\b|\b(?:${STATE_NAMES})\b`);
const isNoise = (p) => NOISE.test(p.trim()) || HAS_PLACE.test(p);
const NAMES_ROLE_RE = new RegExp(String.raw`\b(?:${ROLE_WORDS})\b`, 'i');
export const NAMES_ROLE = (s) => NAMES_ROLE_RE.test(s);
/** "Prompt Engineering and LLM Evaluation" is a heading inside a posting, not a role. */
const NAMES_PERSON = (s) => NAMES_ROLE(s.replace(/\bengineering\b/gi, ''));

function tidyPiece(p) {
  let s = p.trim()
    .replace(/^\s*(?:job\s*title|title|position|role|technology)\s*[:-]\s*/i, '')
    .replace(/\s*@.*$/, '')                                                                                       // "… @ Location - Louisville"
    .replace(/\s*\(([^()]*)\)/g, (m, inner) => (isNoise(inner) || /[|,]/.test(inner) || inner.length > 40 || !inner.trim()) ? '' : m)   // "(Hybrid)", "(GenAI | RAG | …)"
    .replace(new RegExp(String.raw`\s*(?:,|\bin\b|\bat\b)\s*${CITY_STATE(3)}.*$`), '')                              // " in Fort Worth, TX …"
    .replace(new RegExp(String.raw`\s*,?\s*${CITY_STATE(1)}.*$`), '')                                              // "AI Columbus, Ohio" → "AI"
    .replace(new RegExp(String.raw`\s+(?:in|at)\s+(?:[A-Z][a-z]+\s+){0,2}(?:${LOOSE_CODES})\b.*$`), '')           // " at NJ MA", " in St Louis MO …"
    .replace(new RegExp(String.raw`\s+[A-Z][a-z]+\s+(?:${LOOSE_CODES})\b.*$`), '')                                 // " Charlotte NC"
    .replace(new RegExp(String.raw`\s*/\s*(?:${STATE_CODES})\s*$`), '');                                          // "AI/ML Engineer/AZ"
  s = s.replace(/["“”]/g, '');
  for (let i = 0; i < 5; i++) {   // leading filler: "Hiring for", "We are looking for a", "Job opening for", "Contract role of"
    const next = s.replace(/^\s*(?:we\s+are|we're|i\s+am|urgent(?:ly)?|immediate(?:ly)?|hiring|required|need(?:ed)?|looking|requirement|job\s+openings?|openings?|only|for|of|an?|the|contract|role|position)\b[\s:,-]*/i, '');
    if (next === s) break;
    s = next;
  }
  return s.replace(/^[\s\-–:;,.|/_]+|[\s\-–:;,|/_]+$/g, '').trim();
}

// In the piece that names the role, drop logistics after the last role word: "Engineer-W2-Onsite.",
// "Engineer, Holmdel or Jersey City", "Engineer Genuine Visa Only".
function trimAfterRole(s) {
  const all = [...s.matchAll(ROLE_NOUN)];
  if (!all.length) return s;
  const last = all.at(-1);
  let cut = last.index + last[0].length;
  const keep = /^\s*(?:I{1,3}|IV|V|\d)\b|^\s*\([^()]{1,25}\)/.exec(s.slice(cut));   // "Engineer II", "Engineer (FDE)"
  if (keep) cut += keep[0].length;
  const rest = s.slice(cut);
  if (!rest.trim()) return s;
  if (isNoise(rest) || /^\s*[-–,]/.test(rest) || /[,.]\s*$/.test(rest) || rest.trim().split(/\s+/).length > 4) return s.slice(0, cut).trim();
  return s;
}

// "AI SOFTWARE ENGINEER" → "AI Software Engineer" (short acronyms stay upper case).
function fixShouting(s) {
  const long = s.match(/[A-Za-z]{5,}/g) ?? [];   // shouting = every 5+ letter word is upper case
  if (!long.length || long.some(w => w !== w.toUpperCase())) return s;
  return s.replace(/[A-Za-z][A-Za-z.]*/g, w => /^[A-Z]{2,4}$/.test(w) || /^(?:[A-Z]\.)+$/.test(w) ? w : w[0].toUpperCase() + w.slice(1).toLowerCase());
}

function cleanTitle(t) {
  let base = String(t ?? '').replace(/^[^\w(]*\(?\d{1,2}[.)][\s\u2060]*/, '')   // "1. AI Engineer", an item in a list of openings
    .replace(/\s*\(\s*/g, ' (').replace(/\s*\)\s*/g, ') ')   // "Intelligence(AI)consultant"
    .replace(/artificial intelligence\s*(?:\(\s*AI\s*\)|,\s*AI\b)\s*/i, 'AI ')          // "Artificial Intelligence (AI) Consultant" → "AI Consultant"
    .replace(/\bAI_ML\b/gi, 'AI/ML')
    .replace(/\s+/g, ' ').trim();
  // "Engineer, Machine Learning" / "Senior Scientist, Applied AI" → "Machine Learning Engineer" / "Senior Applied AI Scientist"
  base = base.replace(/^((?:(?:senior|sr\.?|staff|lead|principal|junior|jr\.?)\s+)*)(engineer|scientist|developer|architect)\s*,\s*([^,|()]{2,40}?)(?=\s*(?:$|[|(–—-]))/i,
    (m, lvl, noun, area) => area.split(/\s+/).length <= 4 && (AI_WORD.test(area) || /machine learning|deep learning|data science|computer vision|\bnlp\b|artificial intelligence/i.test(area)) ? `${lvl}${area.trim()} ${noun}` : m);
  base = base.replace(/\b([a-z])([a-z]+)\b/g, (w, a, b) => /^(?:consultant|engineer|architect|developer|scientist|lead|manager|analyst|specialist)$/.test(w) ? a.toUpperCase() + b : w);

  // Keep separators inside parentheses ("(GenAI | RAG)") out of the split; tidyPiece drops long parentheses anyway.
  const masked = base.replace(/\([^()]*\)/g, m => m.replace(/[|:]/g, '\u0001'));
  const pieces = masked
    .split(/\s*(?:\|\|?|::+;?|:;|\/\/|–|—|-{2,})\s*|\s+-+\s+|\s*_\s+|\s+:\s*|:\s+|-(?=(?:W2|C2C|Onsite|Remote|Hybrid|ONSITE|REMOTE|HYBRID)\b)/)
    .map(p => tidyPiece(p.replace(/\u0001/g, '|'))).filter(Boolean);

  const hasRole = (p) => (p.match(ROLE_NOUN) ?? []).length > 0;
  const i = pieces.findIndex(hasRole);
  let out;
  if (i >= 0) {
    out = trimAfterRole(pieces[i]);
    const next = pieces[i + 1];   // "Senior Architect - AI": a short AI qualifier right after the role stays
    if (next && !hasRole(next) && AI_WORD.test(next) && next.split(/\s+/).length <= 3 && !isNoise(next)) out = `${out} - ${next}`;
  } else {
    out = pieces.filter(p => !isNoise(p)).sort((a, b) => b.length - a.length)[0] ?? pieces[0] ?? base;
  }
  out = fixShouting(out).replace(/\s*,\s*/g, ', ').replace(/\s{2,}/g, ' ').replace(/[\s,.;:\-–]+$/, '').trim();
  return (out.length >= 3 ? out : base).slice(0, 90);
}

// A greeting or chatter line is never a job title: "Hi, folks", "Hello", "Dear Partner", "Hope you are doing well".
const GREETING = /^\W*(?:hi+|hello|hey|hii+|dear|greetings|good\s+(?:morning|afternoon|evening|day)|hope|i\s+hope|we\s+are|we're|please|kindly|thanks?|thank\s+you|namaste|folks|team|all|partners?|recruiters?|vendors?|my\s+name|this\s+is|i\s+am|i'm|urgent\s+requirement\s*$)\b/i;
export const isGreeting = (s) => {
  const t = String(s ?? '').trim();
  return !t || GREETING.test(t) || (/[,!]$/.test(t) && t.split(/\s+/).length <= 4);
};
// The fallback when nothing in the posting names a role: a neutral name for the kind of job.
const FAMILY_TITLE = { ai: 'AI/ML Engineer', ds: 'Data Scientist', java: 'Java Developer', cloud: 'Cloud Engineer', gov: 'AI Governance Consultant', po: 'Technical Product Owner' };

// The role, preferring what the JD itself calls it:
//   1. a labelled line: "Job Title:", "Role:", "Role name:", "Position:", "Title:"
//   2. the short line right above "Location:" ("AI/ML Engineer\nLocation: Phoenix, AZ")
//   3. the cleaned headline, if it names a role (never a greeting)
//   4. the first short line near the top of the JD that names a role
//   5. the cleaned headline if it is at least not a greeting
//   6. a labelled line without a role word ("Position: AI Operations Strategist"), then a role named in a sentence
//   7. a neutral name for the job's family
// "We're #Hiring: Lead AI Engineer" / "#Hiring – Lead AI Engineer" / "Now hiring for AI Engineer" → "Lead AI Engineer".
const HIRING_PREFIX = /^\W*(?:(?:we\s*(?:'|’)?\s*re|we\s+are|now|currently)\s+#?hiring|#hiring|hiring)\b\s*(?:for\s+(?:an?\s+)?)?[:!\-–—|]*\s*/i;
export const stripHiring = (s) => { const t = String(s ?? '').trim(); const r = t.replace(HIRING_PREFIX, ''); return r && r !== t && NAMES_ROLE(r) ? r : t };
// A JD field label, never a role: "Location: Houston, TX", "Hire Type: Contract", "Overall Exp: 9 years".
export const FIELD_LABEL = /^\W*(?:job\s+)?(?:location|work\s+location|hire\s+type|job\s+type|employment\s+type|type|duration|rate|pay\s*rate|salary|overall\s+exp(?:erience)?|exp(?:erience)?|visa|work\s+authori[sz]ation|client|end\s+client|start\s+date|mode|work\s+mode)\s*[:\-–]/i;

/** The first short line of a pasted posting that could be its headline, or ''. */
export function headline(jd) {
  return cleanJd(jd).split('\n').map((l) => stripHiring(l.replace(/\*{1,2}(?=\S)|(?<=\S)\*{1,2}/g, '').trim())).filter(Boolean).slice(0, 15).find((l) => l.length >= 3 && l.length <= 90 && !isGreeting(l) && !FIELD_LABEL.test(l)
    && !/^[•·-]|^\*\s|@|[.:?]$|\b(?:years?|candidates?)\b/i.test(l) && NAMES_PERSON(l)) ?? '';
}

// A greeting cut off the front of a title: "Hi Team, Urgent need of GenAI Developer" → "Urgent need of GenAI Developer".
const unGreet = (title) => String(title ?? '').replace(/^\W*(?:hi+|hello|hey|dear|greetings|good\s+(?:morning|afternoon|evening|day))\b(?:\s+(?:team|all|folks|everyone|there|partners?|recruiters?|vendors?))?\s*[,!:\-–]+\s*/i, '');
const postingText = (job) => cleanJd(job.jd_text ?? '').slice(0, 2500).split('\n').map(stripHiring).join('\n');

/**
 * The role a posting names, or '' when it names none: a labelled "Job Title:" line, the line above "Location:", the
 * title itself, or an early line that reads like a role. roleTitle falls back to a family name when this finds nothing;
 * the recruiter audit uses the '' to tell a job email from any other email.
 */
export function findRole(job) {
  job = { ...job, title: stripHiring(job.title) };
  const jd = postingText(job);
  const labelled = /^\s*(?:job\s*title|position(?:\s*(?:title|name))?|role(?:\s*(?:name|title))?|title|requirement)\s*[:\-–]+\s*(.{3,80})$/im.exec(jd)?.[1];
  if (labelled && NAMES_ROLE(labelled) && !isGreeting(labelled)) return cleanTitle(labelled.trim());
  const lines = jd.split('\n').map(l => l.trim());
  const li = lines.findIndex(l => /^(?:job\s+)?location\s*[:\-–]/i.test(l));
  if (li > 0) {
    const above = lines.slice(0, li).reverse().find(Boolean) ?? '';
    if (above.length <= 70 && above.split(/\s+/).length <= 8 && NAMES_ROLE(above) && !/[:.?!]$/.test(above) && !isGreeting(above)) return cleanTitle(above);
  }
  // The title, without a greeting, cleaned to the role.
  const unGreeted = unGreet(job.title);
  const head = cleanTitle(unGreeted);
  if (!isGreeting(unGreeted) && !isGreeting(head) && NAMES_ROLE(head)) return head;
  const roleLine = lines.slice(0, 30).find(l => l.length >= 4 && l.length <= 80 && l.split(/\s+/).length <= 10 && NAMES_PERSON(l)
    && !isGreeting(l) && !/@|https?:|[:.?]$/.test(l) && !/\b(?:experience|years|required|responsib|looking|seeking|hiring for)\b/i.test(l));
  if (roleLine) return cleanTitle(roleLine);
  return '';
}

// "Position: AI Operations Strategist": a label says it is the role, even without a word like Engineer in it.
const LABELLED = /^\s*(?:job\s*title|position(?:\s*(?:title|name))?|role(?:\s*(?:name|title))?)\s*[:\-–]+\s*(\S.{2,79})$/im;
function labelledTitle(jd) {
  const line = LABELLED.exec(jd)?.[1].trim() ?? '';
  const title = line.split(/\s+/).length <= 10 && !isGreeting(line) && !isNoise(line) ? cleanTitle(line) : '';
  return title.length >= 3 ? title : '';
}

// "Our client is hiring for a Lead AI Developer", "seeking an experienced Data Engineer to …": the role named in a sentence.
const IN_A_SENTENCE = /\b(?:looking for|seeking|hiring(?: for)?|opening for|requirement for|need(?:s|ed)? for)[ \t]+(?:an?[ \t]+|the[ \t]+)?((?:(?!(?:to|with|who|that|for|in|at|on|from)\b)[\w/&()+#.’'-]+[ \t]*){1,9})/gi;
const PRAISE = /^(?:(?:highly|very|strong|skilled|experienced|seasoned|talented|motivated|hands-on|dynamic|passionate)[\s,]+)+/i;
function titleInSentence(jd) {
  for (const [, words] of jd.matchAll(IN_A_SENTENCE)) {
    const last = [...words.replace(PRAISE, '').matchAll(ROLE_NOUN)].at(-1);
    if (last) return cleanTitle(words.replace(PRAISE, '').slice(0, last.index + last[0].length).replace(/\s*\([^)]*$/, ''));
  }
  return '';
}

export function roleTitle(job) {
  const found = findRole(job);
  if (found) return found;
  const title = stripHiring(job.title);
  const head = cleanTitle(unGreet(title));
  if (!isGreeting(title) && !isGreeting(head) && !FIELD_LABEL.test(title ?? '') && head.length >= 3) return head;
  const jd = postingText(job);
  return labelledTitle(jd) || titleInSentence(jd) || (FAMILY_TITLE[familyForTitle(`${title ?? ''} ${jd.slice(0, 400)}`)] ?? 'AI/ML Engineer');
}

/** The role a pasted posting is for: it has no title of its own, so its headline stands in for one. */
export const titleOf = (jd) => roleTitle({ title: headline(jd), jd_text: jd });
