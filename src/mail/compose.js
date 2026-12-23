// The email itself: your template filled in for one posting, the locked format (plain text, only C2C/H1B bold), and
// the checks every email passes before it can go out. Nothing here sends: that's send.js, paced by mailer.js.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, ROOT } from '../core/config.js';
import { cleanJd } from '../matching/matcher.js';
import { escapeRegExp } from '../text/patterns.js';
import { cityState, placeStrings, withoutPlace } from '../text/place.js';
import { isGreeting, roleTitle } from '../text/role.js';

// Your own wording lives in templates/email.txt (gitignored: it carries your name and details). Without one, the
// generic templates/email.example.txt is used; copy it to email.txt to make it yours.
function loadTemplate() {
  const own = join(ROOT, 'templates', 'email.txt');
  const raw = readFileSync(existsSync(own) ? own : join(ROOT, 'templates', 'email.example.txt'), 'utf8').replace(/\r/g, '');
  const [head, ...rest] = raw.split('\n---\n');
  const subject = /^Subject:\s*(.*)$/m.exec(head)?.[1] ?? '{title}';
  return { subject, body: rest.join('\n---\n') };
}

// {name} → vars.name; a name vars doesn't have fills in empty.
function fill(tpl, vars) {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '')
    .replace(/(?:\s+-){2,}/g, ' -')       // "Title -  - Resume" when a field is empty
    .replace(/[ \t]*\(\s*\)/g, '')         // "AI Engineer () – Name" when there's no place or job id
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n').trim();
}

// Only greet by name when it looks like a real name ("Maya"), not a mailbox handle ("jdoe24").
// Falls back to a first.last address ("maya.rao@…" → "Maya").
function firstName(name, email) {
  const w = (name ?? '').trim().split(/\s+/)[0]?.replace(/[^A-Za-z'-]/g, '');
  // "Maya", "maya" or "MAYA" → "Maya"; never a role word ("Hi Hr,", "Hi Team,").
  if (w && w.length > 1 && /^[A-Za-z]/.test(w) && !/^(?:hr|team|recruiter|recruiters|recruiting|recruitment|admin|info|jobs|careers|hiring|talent|sales|support|staffing|contact|hello|dear|mr|ms|mrs|company|logo|profile)$/i.test(w))
    return w[0].toUpperCase() + w.slice(1).toLowerCase();
  const m = /^([a-z]{3,12})[._]([a-z]{2,})@/i.exec(email ?? '');
  return m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : '';
}

// How skill names read in "I bring 10+ years of engineering experience across …".
const SPOKEN = {
  'LLM': 'LLMs', 'Agents': 'AI agents', 'Vector DB': 'vector databases', 'generative AI': 'Generative AI',
  'Deep learning': 'deep learning', 'Computer vision': 'computer vision',
  'Fine-tuning': 'fine-tuning', 'Prompt engineering': 'prompt engineering', 'Model serving': 'model serving',
  'Evaluation': 'model evaluation', 'Responsible AI': 'responsible AI', 'ETL': 'scalable ETL pipelines',
};
// "A and B" / "A, B, and C"; an item that itself holds a comma gets the Oxford comma too ("…, data quality frameworks, and collaborating …").
const joinAnd = (xs) => xs.length < 2 ? xs.join('') : xs.length === 2 && !xs[0].includes(',') ? `${xs[0]} and ${xs[1]}` : `${xs.slice(0, -1).join(', ')}, and ${xs.at(-1)}`;

// How the experience is described, by the kind of role.
function experienceKind(title) {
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
function clientName(jd) {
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
function articleFor(title) {
  const w = String(title ?? '').trim().split(/[\s/-]+/)[0] ?? '';
  if (/^[A-Z]{2,}/.test(w)) return /^[AEFHILMNORSX]/.test(w) ? 'an' : 'a';
  if (/^(?:uni|use|usu|eu|one|once)/i.test(w)) return 'a';
  if (/^(?:hour|honest|heir)/i.test(w)) return 'an';
  return /^[aeiou]/i.test(w) ? 'an' : 'a';
}

// `chosen` is one entry of the resume ranking ({ folder, path, matched, background, … }). The skills
// and background lines only name things found in BOTH the JD and that resume, so the email never claims
// what the resume doesn't show.
export function buildDraft(job, chosen, { thin = false } = {}) {
  const tpl = loadTemplate();
  const location = job.location_jd || job.location_listed || '';
  const jdText = cleanJd(job.jd_text ?? '');
  const jdHasAi = /\bA\.?I\.?\b|artificial intelligence/i.test(`${job.title}\n${jdText}`);
  const say = (k) => {
    if (/^machine learning$/i.test(k)) return jdHasAi ? 'AI/ML' : 'machine learning';
    if (k === 'Databricks' && /azure databricks/i.test(jdText)) return 'Azure Databricks';
    return SPOKEN[k] ?? k;
  };
  const background = chosen.background ?? [];
  const inBackground = (s) => background.some(b => b.toLowerCase().includes(s.toLowerCase()));
  // The skills sentence names tools and fields, not practices ("data quality", "data pipelines" belong in the
  // background line), and nothing the background line already says.
  const CONCEPT = /^(?:data (?:quality|governance|lineage|modeling|architecture|pipelines|migration|mesh|science|warehouse|lake|catalog)|metadata management|big data|batch processing|streaming|reconciliation|performance tuning|dimensional modeling|mdm|cdc|statistics|full-stack|distributed systems|microservices|unstructured data|information retrieval|model training|model deployment|model monitoring)$/i;
  const clean = (list) => {
    let out = [...new Set(list.filter(k => !CONCEPT.test(k)).map(say))].filter(s => !inBackground(s));   // Power BI named in the background line isn't repeated
    if (out.some(s => /^Azure \w/.test(s))) out = out.filter(s => s !== 'Azure'); // "Azure Databricks" already says Azure
    return out;
  };
  // Skills the JD asks for that the resume has (JD order); topped up from the resume's own core skills
  // (Python, SQL, …) when that gives fewer than 4. Every one is on the attached resume either way.
  const raw = [...(chosen.matched ?? [])];
  for (const k of chosen.core ?? []) {
    if (clean(raw).length >= 4) break;
    if (!raw.includes(k)) raw.push(k);
  }
  const skills = clean(raw).slice(0, 5);
  const title = withoutPlace(roleTitle(job), job);
  const kind = experienceKind(title);
  const client = clientName(jdText);
  const first = firstName(job.recruiter_name, job.recruiter_email);
  const years = config.senderYears;
  const sig = [config.senderName, config.senderPhone && `Phone: ${config.senderPhone}`, config.senderEmail && `Email: ${config.senderEmail}`, config.senderSignature]
    .filter(Boolean).join('\n');
  const vars = {
    title,
    // "an AI Developer", "a Senior AI Engineer", "an ML Engineer", "an FDE": the article said aloud before the role.
    a_title: `${articleFor(title)} ${title}`,
    // Locked: the job ID never appears in a recruiter email and the location never appears in the body, so
    // {job_id}, {location} and any other name not set here fill in empty. The one exception: "City, ST" in the
    // SUBJECT ("AI Engineer - Dallas, TX - Jane Doe"). Use {subject_place} only on the Subject line; the body check
    // (assertNoJobDetails) still blocks the location anywhere in the body.
    subject_place: (() => { const p = cityState(job); return p ? ` - ${p}` : ''; })(),
    greeting: first ? `Hi ${first},` : 'Hi,',
    recruiter_first: first,
    company: job.company ?? '',
    // "supporting Amex initiatives" for a company; "supporting NCDIT-T/NCDOT" for an agency acronym
    client_part: client ? ` supporting ${client}${/^[A-Z0-9&\/-]+$/.test(client) && /[\/-]/.test(client) ? '' : ' initiatives'}` : '',
    experience_line: skills.length ? `I bring ${years} years of ${kind.what} ${kind.prep} ${joinAnd(skills)}.` : `I bring ${years} years of ${kind.what}.`,
    background_line: background.length ? `My background includes ${joinAnd(background)}.` : '',
    // The neutral close is only for a draft with nothing specific to say.
    closing: thin && !skills.length && !background.length ? 'I would welcome the chance to discuss the opportunity. Resume attached.'
                  : 'My experience aligns closely with this role, and I would welcome the chance to discuss it. Resume attached.',
    sender_name: config.senderName,
    signature_block: sig,
    signature: config.senderSignature,
  };
  return { subject: fill(tpl.subject, vars), body: fill(tpl.body, vars), location };
}

// ── Locked email format ──────────────────────────────────────────────────────
// Only C2C and H1B are ever bold. Any other **markdown** in the text is stripped, so neither the
// template nor an edit in the dashboard can bold anything else.
const BOLD = /\b(C-?2-?C|H-?1-?B)\b/gi;
export const plainText = (body) => body.replace(/\*\*/g, '');
const escHtml = (s) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export function toHtml(body) {
  const html = escHtml(plainText(body)).replace(BOLD, '<b>$1</b>').replace(/\n/g, '<br>\n');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">${html}</div>`;
}

// The body as the recruiter saw it, for the dashboard: same text and bold as the HTML part, without its inline colours.
export function sentBodyHtml(body) {
  return escHtml(plainText(String(body ?? ''))).replace(BOLD, '<b>$1</b>');
}

// Never let the job board's name reach a recruiter.
export function assertNoSourceMention(...parts) {
  if (parts.some(p => /nvoids/i.test(p ?? ''))) throw new Error('This email mentions "nvoids". Remove it from the subject/body before sending.');
}

// Locked rule: no job ID anywhere, and no job location in the BODY (the subject may carry "City, ST").
// Checked on approve and again right before sending, so an edit in the dashboard can't put them back.
export function assertNoJobDetails(job, subject, body) {
  const role = String(subject ?? '').split(/\s+[–-]\s+/)[0];
  if (isGreeting(role)) throw new Error(`The subject starts with “${role}”, which is a greeting, not a job title. Put the role in the subject.`);
  const text = `${subject ?? ''}\n${body ?? ''}`;
  if (/\b(?:job|req(?:uisition)?)\s*(?:id|#|no\.?|number)\b/i.test(text)) throw new Error('This email mentions a job ID. Remove it before sending: job IDs never go in your emails.');
  const ids = [job?.id, job?.ref_id].filter(v => v && String(v).length >= 4).map(String);
  const id = ids.find(v => new RegExp(String.raw`(?<![\w-])${escapeRegExp(v)}(?![\w-])`).test(text));
  if (id) throw new Error(`This email contains the job number ${id}. Remove it before sending.`);
  const place = placeStrings(job).find(p => String(body ?? '').toLowerCase().includes(p.toLowerCase()));
  if (place) throw new Error(`The email body mentions the job location (“${place}”). Remove it before sending: the location only goes in the subject.`);
}
