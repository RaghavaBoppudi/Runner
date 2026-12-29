// Your template filled in for one posting. (email-format.js turns the text into the email's HTML, email-checks.js decides
// if it may go out, send.js sends it.)
import { existsSync, readFileSync } from 'node:fs';
import { config } from '../core/config.js';
import { EXAMPLE_TEMPLATE, TEMPLATE } from '../core/paths.js';
import { cityState, withoutPlace } from '../text/place.js';
import { cleanJd } from '../text/posting.js';
import { roleTitle } from '../text/role.js';
import { articleFor, clientName, experienceKind, firstName, joinAnd, SPOKEN } from './wording.js';

// Your own wording lives in templates/email.txt (gitignored: it carries your name and details). Without one, the
// generic templates/email.example.txt is used; copy it to email.txt to make it yours.
function loadTemplate() {
  const raw = readFileSync(existsSync(TEMPLATE) ? TEMPLATE : EXAMPLE_TEMPLATE, 'utf8').replace(/\r/g, '');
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
    client_part: client ? ` supporting ${client}${/^[A-Z0-9&/-]+$/.test(client) && /[/-]/.test(client) ? '' : ' initiatives'}` : '',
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
