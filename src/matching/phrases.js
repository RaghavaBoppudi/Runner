// Reads one phrase from a posting's skill list that isn't in the skill vocabulary, and says what it is:
//
//   skill      "Playwright", "event-driven architecture": something you know or have used; counts toward the match
//   industry   "life insurance", "reserving": the business the job is in; shown on the draft, never counted
//   null       "8+ years", "Strong hands-on development", "and experience": says nothing by itself
//
// It works on the words, not on a list of phrases. The wrapping comes off first ("and strong experience with X" is X).
// What's left is dropped when every word in it is filler or when it reads like part of a sentence.

const wordSet = (text) => new Set(text.trim().split(/\s+/));

// Words that name no skill, alone or together ("overall IT experience", "practical implementation experience").
const FILLER = wordSet(`
  a an and any or the of in on with for to as at by from etc e.g i.e
  ability able additional advanced applied area areas background basic candidate capabilities capability certification
  certifications core deep demonstrated desirable desired detailed education equivalent essential excellent exp expected experience
  experienced expert expertise exposure extensive familiarity field following good great hands-on hands important
  including job key knowledge level mandatory matrix description functional minimum modern multiple must-have must have need nice nice-to-have good-to-have
  overall plus practical practices preferred prior professional proficiency proficient proven qualification qualifications
  real-world related relevant required requirement requirements responsibilities role roles similar skill skills solid
  strong strongly structured regulated relational secure semantic vector technical technologies technology tool tools understanding various working years year yrs
  application applications approach best build building code data deliver delivery deploy deploying deployment design designing develop
  developer developers developing development engineer engineers engineering enterprise environment environments framework
  frameworks implement implementation implementing information it large-scale maintaining management platform platforms
  process processes processing production production-grade programming project projects scalable senior tested troubleshoot service services
  software solution solutions studies support system systems team teams tasks technique techniques work
  bachelor bachelors bachelor's bachelor’s master masters master's master’s degree phd computer science discipline disciplines
  domain domains industry industries sector vertical verticals
`);
// Two or three filler words that together do name something.
const NAMED = new Set(['software engineering', 'software development', 'data engineering', 'platform engineering', 'data platforms',
  'data processing', 'systems design', 'large-scale data processing', 'solution design', 'enterprise applications']);

// Business fields, by how their words start. One of these in a phrase makes it an industry requirement.
const INDUSTRY = new RegExp(`\\b(?:${[
  'insur', 'reinsur', 'annuit', 'actuar', 'reserving', 'underwrit', 'policyholder', 'bank', 'financ', 'fintech', 'lending', 'mortgage',
  'capital markets', 'wealth management', 'asset management', 'investment', 'trading', 'treasury', 'accounting', 'payroll', 'payments?\\b', 'credit',
  'healthcare', 'health ?tech', 'health (?:insurance|information|plans?|systems?|data|sciences?)', '(?:public|population) health', 'clinical', 'hospital', 'patient', 'medicaid', 'medicare', 'payer', 'pharma', 'life sciences?', 'biotech', 'medical',
  'retail\\b', 'e-?commerce', 'merchandis', 'fashion', 'consumer goods', 'cpg\\b', 'supply chain', 'logistics', 'procurement', 'manufactur',
  'automotive', 'aerospace', 'oil (?:and|&) gas', 'energy', 'utilities\\b', 'telecom', 'hospitality', 'hotel', 'airline',
  'government', 'public sector', 'real estate', 'media and entertainment',
].join('|')})`, 'i');
// A tool or an engineering practice that only mentions a field: "Azure Health Data Services", "payment APIs".
const TECHNICAL = /\b(?:apis?|sdk|cloud|database|software|agents?|health checks?|energy efficien\w+)\b/i;

const DURATION = /(?:\b(?:minimum|min|at least|over|more than)\s+(?:of\s+)?)?\b\d+(?:\s*(?:-|to)\s*\d+)?\s*\+?\s*(?:years?|yrs?|months?)\b\.?(?:\s+(?:of|in|with)\b)?/gi;
const LEAD = new RegExp(`^(?:${[
  'and', 'or', 'and/or', '&', '/', 'plus', 'also', 'etc\\.?', 'with', 'in', 'of', 'on', 'to', 'for', 'the', 'an?', 'any', 'one', 'other', 'another', 'more', 'both', 'using', 'particularly', 'especially', 'ideally', 'specifically', 'following', 'e\\.?g\\.?',
  'including', 'includes', 'like', 'such as', 'similar', 'comparable', 'related', 'relevant', 'equivalent', 'various', 'modern',
  'strong', 'solid', 'deep(?= (?:experience|expertise|knowledge|understanding|hands))', 'good', 'excellent', 'extensive', 'proven', 'demonstrated', '(?:prior|previous|recent)(?= (?:hands|experience|work))', 'practical', 'working', 'basic', 'advanced', 'overall', 'hands[- ]on', 'expert',
  'experience', 'experienced', 'expertise', 'proficiency', 'proficient', 'knowledge(?= (?:of|in|on|with|about))', 'understanding', 'familiarity', 'familiar', 'exposure', 'background', 'skilled', 'ability',
  'building', 'developing', 'designing', 'implementing', 'deploying', 'maintaining', 'managing', 'integrating', 'configuring', 'creating', 'leveraging', 'working',
].join('|')})(?=\\s|$)\\s*`, 'i');
const TAIL = /\s+(?:(?:is|are|would be|will be)\s+(?:an?\s+)?(?:plus|must|essential|desirable|desired|preferred|required|strongly preferred)|(?:strongly\s+)?(?:preferred|required|desired|desirable)|a plus|experience|expertise|knowledge|skills?|proficiency|etc|or|and|with|in|of|for|to|on|by|via|like|such as|including|covering|using|the|an?|e\.g|\(e)\.?$/i;

// Words that only turn up inside a sentence, never in the name of a skill.
const SENTENCE = /\b(?:is|are|was|were|be|been|will|would|can|could|should|must|has|have|had|we|you|your|our|us|their|they|them|its|this|these|that|those|which|who|whom|where|when|while|how|what|if|not|with|without|within|into|across|through|from|by|between|in|at|for|than|most|more|also|very)\b/i;
const DUTY = /^(?:ability|assist|build|collaborate|conduct|coordinate|create|define|deliver|deploy|develop|drive|enable|ensure|establish|evaluate|identify|implement|improve|integrate|keep|lead|leverage|maintain|manage|optimize|own|participate|partner|perform|possess|provide|review|support|troubleshoot|understand|use|work|write)s?\s/i;

// "Languages: Go" is Go, but "Location: Tampa" is only about the job.
const JOB_DETAIL = /\b(?:location|relocation|mode|duration|rate|visa|contact|e-?mail|phone|experience|exp|required|years?|e|type|positions?)\s*:/i;
const FIELD_TAIL = /\s+(?:domains?|industry|industries|sector|background|environments?|clients|customers)$/i;

const bare = (word) => word.toLowerCase().replace(/^[^\w]+|[^\w+#]+$/g, '');

function unwrap(text) {
  let phrase = text.replace(/[‐‑–—]/g, '-').replace(/[\u200b*⦁·•#"“”[\]]/g, ' ').replace(DURATION, ' ')
    .replace(/^.*\b(?:such as|including|e\.g\.?)\s+/i, '');   // "platforms such as Guidewire" is Guidewire
  if ((phrase.match(/\(/g) ?? []).length !== (phrase.match(/\)/g) ?? []).length) phrase = phrase.replace(/\s*\(.*$|\)/g, '');
  for (let before = null; phrase !== before;) {
    before = phrase;
    phrase = phrase.replace(/^(?:[\s,;:/&+-]|\.(?!net\b))+|[\s,;:/&.-]+$/gi, '').replace(LEAD, '').replace(TAIL, '');
  }
  return phrase.replace(/\s+/g, ' ');
}

/** What an unlisted phrase is, without its wrapping: { kind: 'skill' | 'industry', label }, or null for neither. */
export function readPhrase(text) {
  if (/@|https?:|www\./i.test(text) || JOB_DETAIL.test(text)) return null;
  const label = unwrap(text.replace(/^[^:()]*:\s+(?=\S)/, ''));
  const words = label.split(/[\s/]+/).map(bare).filter(Boolean);
  if (!words.length || words.length > 5 || !/[a-z]/i.test(label)) return null;
  const industry = INDUSTRY.test(label) || (/\b(?:domain|industry|sector)$/i.test(label) && !words.every((word) => FILLER.has(word)));
  if (industry && !TECHNICAL.test(label)) return SENTENCE.test(label) || DUTY.test(label) ? null : { kind: 'industry', label: label.replace(FIELD_TAIL, '') };
  if (NAMED.has(words.join(' '))) return { kind: 'skill', label };
  if (words.every((word) => FILLER.has(word) || /^\d+$/.test(word)) || SENTENCE.test(label) || DUTY.test(label)) return null;
  return { kind: 'skill', label };
}

/** A line of prose, not a list: its commas separate parts of a sentence. */
export const isProse = (line) => {
  const parts = line.split(/[,;|]/);
  return line.split(/\s+/).length / parts.length > 5 || /\b(?:will|we|you|your|our|must|should|who)\b/i.test(line);
};

/** Written like a name ("OpenTelemetry", "A2A", "Google ADK"): the only thing taken from the middle of a sentence. */
export const isName = (label) => /^(?:[A-Z][\w.+#-]*|\w*\d[\w.+#-]*)(?: (?:[A-Z][\w.+#-]*|\d[\w.]*)){0,2}$/.test(label);
