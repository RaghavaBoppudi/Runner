// How the email words things: the greeting name, the skills, the kind of experience, the client and the article.

// Only greet by name when it looks like a real name ("Maya"), not a mailbox handle ("jdoe24").
// Falls back to a first.last address ("maya.rao@…" → "Maya").
export function firstName(name, email) {
  const w = (name ?? '').trim().split(/\s+/)[0]?.replace(/[^A-Za-z'-]/g, '');
  // "Maya", "maya" or "MAYA" → "Maya"; never a role word ("Hi Hr,", "Hi Team,").
  if (w && w.length > 1 && /^[A-Za-z]/.test(w) && !/^(?:hr|team|recruiter|recruiters|recruiting|recruitment|admin|info|jobs|careers|hiring|talent|sales|support|staffing|contact|hello|dear|mr|ms|mrs|company|logo|profile)$/i.test(w))
    return w[0].toUpperCase() + w.slice(1).toLowerCase();
  const m = /^([a-z]{3,12})[._]([a-z]{2,})@/i.exec(email ?? '');
  return m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : '';
}

// How skill names read in "I bring 10+ years of engineering experience across …".
export const SPOKEN = {
  'LLM': 'LLMs', 'Agents': 'AI agents', 'Vector DB': 'vector databases', 'generative AI': 'Generative AI',
  'Deep learning': 'deep learning', 'Computer vision': 'computer vision',
  'Fine-tuning': 'fine-tuning', 'Prompt engineering': 'prompt engineering', 'Model serving': 'model serving',
  'Evaluation': 'model evaluation', 'Responsible AI': 'responsible AI', 'ETL': 'scalable ETL pipelines',
};
// "A and B" / "A, B, and C"; an item that itself holds a comma gets the Oxford comma too ("…, data quality frameworks, and collaborating …").
export const joinAnd = (xs) => xs.length < 2 ? xs.join('') : xs.length === 2 && !xs[0].includes(',') ? `${xs[0]} and ${xs[1]}` : `${xs.slice(0, -1).join(', ')}, and ${xs.at(-1)}`;

// How the experience is described, by the kind of role.
export function experienceKind(title) {
  const t = String(title);
  if (/data scien|applied scien|research scien|machine learning scien/i.test(t)) return { what: 'enterprise data science and engineering experience', prep: 'with' };
  if (/data engineer|etl|data architect|analytics engineer|data platform/i.test(t)) return { what: 'enterprise data engineering experience', prep: 'with' };
  if (/data analyst|bi\b|business intelligence|reporting/i.test(t)) return { what: 'data analytics and engineering experience', prep: 'with' };
  if (/governance|responsible ai|model risk|ai risk|ai review|ai ethics|compliance/i.test(t)) return { what: 'AI engineering and governance experience', prep: 'across' };
  if (/product owner/i.test(t)) return { what: 'technical product and engineering experience', prep: 'across' };
  return { what: 'engineering experience', prep: 'across' };
}

// The end client when the JD names one: "initiatives at Amex", "Prior Amex (American Express) experience",
// "Client: Acme Bank". Only proper names; "our client", "a Fortune 500" etc. are ignored.
const NOT_CLIENT = /^(?:our|the|a|an|this|that|client|direct|leading|fortune|global|major|top|large|confidential|us|usa|state|federal|company|team|enterprise)$/i;
// One or two capitalised words ("Amex", "Wells Fargo", "AT&T"), never running past a period.
const NAME = String.raw`([A-Z][A-Za-z&]*[A-Za-z&](?:\s(?!The\b|This\b|And\b|Is\b|In\b|To\b)[A-Z][A-Za-z&]*)?)`;
export function clientName(jd) {
  // "to support the NCDIT-T / NCDOT's rapid expansion" → "NCDIT-T/NCDOT" (agency-style acronyms, one or two).
  // Needs "the …", an "X / Y" pair or a possessive, so "to support RCM use cases" (a business area) doesn't count.
  const am = /\bsupport(?:ing)?\s+(the\s+)?([A-Z][A-Z0-9&-]{2,}(\s*\/\s*[A-Z][A-Z0-9&-]{2,})?)(['’]s)?\b/.exec(jd ?? '');
  if (am && (am[1] || am[3] || am[4])) return am[2].replace(/\s*\/\s*/g, '/');
  const pats = [
    new RegExp(String.raw`\b(?:initiatives|projects?|programs?)\s+(?:at|for)\s+${NAME}`),
    new RegExp(String.raw`\b[Pp]rior\s+${NAME}\s*(?:\([^)]*\)\s*)?experience`),
    new RegExp(String.raw`\b(?:[Ee]nd\s+)?[Cc]lient\s*[:\-–]\s*${NAME}`),
  ];
  for (const [k, re] of pats.entries()) {
    const c = re.exec(jd ?? '')?.[1]?.trim();
    // "initiatives for RCM" is a business area, not a client: short all-caps words only count when labelled.
    if (k === 0 && c && /^[A-Z]{2,4}$/.test(c)) continue;
    if (c && !NOT_CLIENT.test(c.split(/\s+/)[0]) && c.length <= 30) return c;
  }
  return '';
}

// The article for a role as it is spoken: vowel sound → "an". Acronyms go by their first letter's name
// (ML = "em-el" → an, FDE = "ef" → an, GenAI = "gen" → a).
export function articleFor(title) {
  const w = String(title ?? '').trim().split(/[\s/-]+/)[0] ?? '';
  if (/^[A-Z]{2,}/.test(w)) return /^[AEFHILMNORSX]/.test(w) ? 'an' : 'a';
  if (/^(?:uni|use|usu|eu|one|once)/i.test(w)) return 'a';
  if (/^(?:hour|honest|heir)/i.test(w)) return 'an';
  return /^[aeiou]/i.test(w) ? 'an' : 'a';
}
