// Which postings get a draft. Three tiers, checked in this order:
//   1. SKIP   (EXCLUDE_TITLE, OFF_LANE_TITLE, DATA_SCIENCE, EXCLUDE) — never drafted; the reason shows on the Postings page.
//   2. KEEP   AI/ML roles only: an AI/ML term in the title, or (for a generic technical title)
//             AI terms in the JD alone aren't enough. Everything else is skipped.
//   3. FLAG   (FLAGS) — still drafted, but the draft shows a warning so you read it before approving.
// Patterns ported from the Python nvoids-resume-mailer, which tuned them on ~6,000 real nvoids postings.
// Every entry is a case-insensitive regex; add or delete lines to widen or narrow what you get.

import { db } from '../core/db.js';
import { escapeRegExp } from '../text/patterns.js';
import { cleanJd } from './matcher.js';

// nvoids' own ads on the listing: skipped without fetching the job page.
const ADVERT = /resumes? for just|hrtech offerings|job board software/i;
export const isAdvert = (row) => ADVERT.test(row.title);

// ── 1a. Skip if the TITLE matches ────────────────────────────────────────────

const EXCLUDE_TITLE = [
  /hot[\s\-_.]*list/i,                                         // consultant hotlists
  /^\W*(?:updated\s+)?(?:resume|profile|cv)s?\s+(?:of|for)\b/i, // "Resume of …" = a consultant being marketed
  /\b(?:looking\s+for|open\s+to|seeking)\s+(?:a\s+)?(?:new\s+)?(?:project(?!\s+(?:manag|coordinat|lead|engineer|analyst|admin|director|owner|control|plan|office|portfolio|scheduler))s?|opportunit(?:y|ies)|assignment)s?\b/i,
  /\bin\s+response\s+(?:of|to)\s+your\b/i,
  // A consultant's profile as a title: "Saima _ Sr Data Scientist _ 7+ Years _ Green Card", "… | 14+ Years | Green".
  // Jobs ask for years ("10+ years"), but never follow them with the person's own work status.
  /\b\d{1,2}\s*\+?\s*(?:years?|yrs)\b\s*(?:of\s+exp\w*\s*)?[_|/,\-–]+\s*(?:green\s*card|green|gc(?:\s*-?\s*ead)?|usc|us\s*citizen|citizen|h-?1b|h4\s*-?\s*ead|l2\s*-?\s*ead|ead|stem\s*opt|opt|cpt|tn|e-?3)\b/i,
  /^\W*application\s*:/i,
  /\bbench\b/i, /consultants? available/i, /candidates? available/i, /available (?:consultants?|candidates?)/i,
  // not engineering roles, even when the JD name-drops an AI stack
  /business analyst/i, /product (?:manager|analyst)/i, /(?:project|program) manager/i, /scrum master/i,
  /product owner/i, /\bqa\b/i, /\btester\b/i, /\bsdet\b/i, /\bdesigner\b/i, /\bintern(?:ship)?\b/i, /test manager/i,
  /marketing\s+(?:specialist|manager|coordinator|associate)/i, /enablement coach/i, /\bpayroll\b/i,
  // package-specific roles (title only: a JD that merely integrates with SAP etc. is fine)
  /\bsap\b/i, /\bmainframes?\b/i, /\bcobol\b/i, /\bsalesforce\b/i, /\bpeoplesoft\b/i, /\bworkday\b/i,
  /\bservicenow\b/i, /\bguidewire\b/i, /\baem\b/i,
  // leadership/sales titles -- not an engineering track, even when the title also name-drops "AI"
  // ("Associate Vice President (AVP), Sales & Business Growth - Microsoft AI & IQ Solutions")
  /\b(?:avp|svp|evp)\b/i, /\bvice president\b/i, /\bchief\s+\w+\s+officer\b/i,
  /\bsales\b/i, /\baccount executive\b/i, /\brelationship manager\b/i, /\bbusiness growth\b/i,
  ADVERT,   // site ads
];

// ── 1b. Skip if the TITLE or JD matches ───────────────────────────────────────
const EXCLUDE = [
  // W2 / no C2C (you are doing C2C)
  /\bw-?2\s*only\b/i, /\bonly\s*w-?2\b/i, /\bw-?2 requirements?\b/i, /\bmust be w-?2\b/i, /\bw-?2 preferred\b/i,
  /\bw-?2 candidates\b/i, /\brequires w-?2\b/i, /\bw-?2\b role/i, /\bw-?2\b contract/i,
  /\bno\s*c-?2-?c\b/i, /\bc-?2-?c (?:is )?not (?:allowed|accepted|open|possible|considered)\b/i,
  /\bnot (?:open|accepting) (?:to|for) c-?2-?c\b/i, /\bno\s*corp[- ]to[- ]corp\b/i, /\bno\s*third[- ]part(?:y|ies)\b/i,
  /\bc2h only\b/i, /\bonly c2h\b/i, /\bcontract-?to-?hire only\b/i,
  // citizenship / visa / clearance
  /\b(?:usc|us citizens?|citizens?|gc)(?: and| or|\/|,)? ?(?:usc|gc|ead)? only\b/i, /\bgreen card only\b/i,
  /\bgc\/?usc only\b/i, /\bonly gc\/?usc\b/i, /\bno h-?1b\b/i, /\bh-?1b (?:is )?not\b/i,
  /\bnot (?:open|accepting) (?:to|for) h-?1b\b/i, /\bts\/sci\b/i, /\bsecret clearance\b/i, /\bclearance required\b/i,
  // consultant-marketing posts (someone advertising a candidate, not a job)
  /\bcandidate hotlist\b/i, /\bhotlist attached\b/i, /\bupdated hotlist\b/i,
  /\b(?:i|we) have an? [^.\n]{0,80}consultants? (?:is |are )?available\b/i,
  /resume\s+of\s+(?:my|our)\s+(?:consultants?|candidates?)\b/i,
  /\b(?:attach\w*|attaching|find|sharing|shared)\b[^.\n]{0,60}\b(?:resume|profile|cv)\b[^.\n]{0,30}\b(?:of|for)\s+(?:my|our|one\s+of\s+my)\s+(?:consultants?|candidates?)\b/i,
  /\bmy\s+(?:consultant|candidate)\s+(?:is|was|has|have|who|having|ready|available|can|would)\b/i,
  /\bmy\s+(?:consultant|candidate)'?s?\s+(?:resume|profile)\b/i,
  /\bdetails\s+of\s+my\s+(?:consultants?|candidates?)\b/i, /\bconsultant\s+submission\s+details\b/i,
  /\bavailable\s+for\s+(?:c2c|w2|contract|new)\s+opportunit/i,
  // "I would like to represent my candidate", "introduce my consultant", "representing my consultant resumes"
  /\b(?:represent|introduc|present|market)\w*\s+(?:my|our)\s+(?:candidates?|consultants?)\b/i,
];
// A candidate's resume sent as the post: "Please find attached Profile with this email.", "Please find the attached
// resume for your kind review", "Please find the profile attached". Checked against all 26,907 postings on
// 2026-12-02: every match was a consultant being marketed, none a job (one had slipped through and been emailed).
const CANDIDATE_ATTACHED = /\bplease\s+find\s+(?:the\s+|my\s+|our\s+)?(?:attached|enclosed)\s+(?:candidate'?s?\s+|consultant'?s?\s+|updated\s+)?(?:profiles?|resumes?|cvs?)\b|\bplease\s+find\s+(?:the\s+)?(?:candidate'?s?\s+|consultant'?s?\s+)?(?:profiles?|resumes?|cvs?)\s+(?:is\s+)?(?:attached|enclosed)\b/i;
// A candidate sheet: a "Name:" line followed later by Relocation / Visa / PP number / DOB lines.
const CANDIDATE_SHEET = /^\W*name\s*[:\-][\s\S]{0,1500}?^\W*(?:relocation|visa(?:\s*status)?|pp\s*(?:number|no)|dob)\s*[:\-]/im;

// ── 2. Keep only AI/ML roles ─────────────────────────────────────────────────
// Bare "AI" / "A.I." alone is too common to mean an AI/ML role by itself -- it's often just part of a
// division, product or company name sitting next to an unrelated title ("Microsoft AI & IQ Solutions",
// "AI HPC Storage Engineer"). Require it to sit near an actual role word, and never let that search cross
// a dash, colon or pipe -- those almost always separate the role from the company/division/product name.
const AI_ROLE_WORD = String.raw`(?:engineers?|developers?|programmers?|scientists?|researchers?|architects?|modelers?|leads?|specialists?|consultants?|experts?|smes?)`;
const AI_SEGMENT = String.raw`[^|/:\-–—]*`;
const BARE_AI_WITH_ROLE = new RegExp(
  String.raw`\b(?:ai|a\.i\.)\b${AI_SEGMENT}\b${AI_ROLE_WORD}\b|\b${AI_ROLE_WORD}\b${AI_SEGMENT}\b(?:ai|a\.i\.)\b`, 'i'
);

const AI_TITLE = [
  BARE_AI_WITH_ROLE, /\bai[\s/-]?ml\b/i, /\bml\b/i, /machine[\s-]?learning/i, /deep[\s-]?learning/i, /\bneural\b/i,
  /\bllms?\b/i, /gen(?:erative)?[\s-]?ai/i, /\bgenerative\b/i, /\bagentic\b/i, /\brag\b/i, /prompt engineer/i,
  /foundation model/i, /vector (?:database|search|db)/i, /\bopenai\b/i, /lang(?:chain|graph)/i, /hugging ?face/i,
  /forward[\s-]?deployed/i, /\bfde\b/i,
  /\bmlops\b/i, /\bllmops\b/i, /sagemaker/i, /\bbedrock\b/i, /vertex ai/i, /azure (?:ai|machine learning|openai)/i,
  /tensorflow|pytorch/i, /data[\s-]?scien/i, /applied[\s-]?scientist/i, /research[\s-]?(?:scientist|engineer)/i,
  /\bnlp\b/i, /natural language/i, /computer vision/i, /speech (?:recognition|ai)|voice ai/i, /conversational ai/i,
  /chat ?bots?/i, /recommend(?:ation|er) (?:system|engine)s?/i, /artificial intelligence/i,
];
// Deeper JD check for AI roles whose headline doesn't say so; needs several distinct hits.
const AI_JD_TERMS = [
  /\bLLMs?\b/i, /large language model/i, /generative ai|\bgenai\b|gen ai/i, /\bRAG\b|retrieval[- ]augmented/i,
  /langchain|llamaindex|langgraph/i, /vector (?:db|database|search|store)|pinecone|weaviate|faiss|chroma|pgvector/i,
  /machine learning/i, /deep learning/i, /pytorch|tensorflow|keras|\bjax\b/i, /hugging ?face|\btransformers\b/i,
  /\bmlops\b|mlflow|kubeflow|sagemaker|vertex ai|azure ml|bedrock|databricks ml/i,
  /fine[- ]?tun/i, /prompt engineering/i, /\bnlp\b|natural language processing/i, /computer vision|\bopencv\b/i,
  /\bagents?\b.*\b(?:ai|llm)|agentic|autogen|crewai/i, /openai|anthropic|claude|gpt-?4|gemini|llama/i,
  /scikit-learn|sklearn|xgboost|lightgbm/i, /model (?:training|serving|deployment|evaluation)/i,
  /\bembeddings?\b/i, /re-?rank/i, /(?:semantic|hybrid) search/i, /\bguardrails?\b/i, /multi[- ]agent/i,
  /model context protocol|\bMCP\b/, /\bllmops\b|llm (?:evaluation|orchestration|observability)/i,
  /\bvllm\b|\bkserve\b|\bragas\b|trulens/i, /feature stores?|(?:model|data) drift/i,
  /recommend(?:ation|er) (?:system|engine)s?|contextual bandits?/i, /foundation models?/i,
];

// ── 3. Flags: drafted, but with a warning ────────────────────────────────────
const FLAGS = [
  { where: 'body',  re: /^\s*hotlist\s*$/im, say: "nvoids tagged this post 'hotlist' (that group carries real jobs and consultant profiles): check it's a job" },
  { where: 'body',  re: /\bbench\s+sales\s+(?:recruiter|executive|manager|specialist|team)\b/i, say: 'Signed by a bench-sales recruiter: may be a consultant profile, not a requirement' },
  { where: 'any',   re: /\(\s*(?:no|need|avoid|only)\s*(?:and|or|,)?\s*\)|\bneed\s+or\b|\bonly\s+or\b|\bavoid\s+and\b/i, say: 'nvoids removed words from this post (a visa/work-authorization restriction may be hidden): read the posting before sending' },
  { where: 'title', re: /\b(?:h4\s*-?\s*ead|gc\s*-?\s*ead|opt|cpt|usc)\b/i, say: 'The title names a work-authorization status (H4 EAD / GC EAD / OPT / CPT / USC): check it fits you' },
  { where: 'any',   re: /only\s+local|locals?\s+only|local\s+(?:candidates?|profiles?)\s+only|must be local/i, say: 'Local candidates only: send only if you are local or can be on site' },
  { where: 'any',   re: /\bw-?2\b/i, say: 'Mentions W2 (not "W2 only"): check that C2C is accepted' },
];

const first = (list, text) => list.find(re => re.test(text));

// Face-to-face interviews: skipped (a remote/video interview for an onsite job is fine).
const F2F = [
  /\bf2f\b/i, /\bface[\s-]*to[\s-]*face\b/i, /\bin[\s-]*person\s+(?:final\s+)?interviews?\b/i,
  /\b(?:on[\s-]?site|onsite)\s+(?:final\s+)?interviews?\b/i, /\binterview(?:s)?\s*(?:will be|is|:)?\s*(?:in[\s-]*person|on[\s-]?site|onsite)\b/i,
];

// A title that only uses AI as an adjective ("AI-assisted testing", "AI-enabled analytics", "AI tools")
// is not an AI/ML role by title; such a posting must qualify through its JD instead.
const INCIDENTAL_AI = new RegExp([
  String.raw`\b(?:ai|ml|ai\/ml|aiml|genai|gen ai|llm)[\s-]+(?:assisted|enabled|native|powered|driven|based|augmented|infused|first|tools?|exposure|integration|experience|knowledge|skills?|literacy|awareness|adoption)\b`,
  String.raw`\bwith\s+(?:some\s+)?(?:ai|ml|ai\/ml|aiml|genai|gen ai|llm)\b(?:\s+(?:exposure|experience|knowledge|skills?))?`,
].join('|'), 'gi');

// ── 2b. Off-lane titles: the title is anchored to a non-AI stack, so "AI" in it is a qualifier
// ("Java Full Stack Lead (AI-LLM Integration)", ".NET Developer with AI", "AI Infra DevOps Engineer").
// Skipped even when the title also says AI. Delete a line to let that lane back in.
const OFF_LANE_TITLE = [
  /\bjava\b/i, /\bj2ee\b/i, /\bspring\b/i, /\.net\b|\bdot\s?net\b|\bc#/i,
  /\breact\b/i, /\bangular\b/i, /\bvue\b/i, /\bnode(?:\.?js)?\b/i, /front[\s-]?end/i, /\bui\b/i, /\bandroid\b/i,
  /(?<!\bai[\s-]{0,3})\bfull[\s-]?stack\b(?![\s-]*ai\b)/i,         // "AI Full Stack" / "Full Stack AI" stay in
  /dev[\s-]?(?:sec[\s-]?)?ops/i, /\binfra(?:structure)?\b/i, /\bsre\b/i, /site reliability/i, /kubernetes|\bk8s\b/i,
  /platform engineer/i, /cloud\s+(?:engineer|architect|admin|developer|ops)/i, /\bnetwork\b/i,
  /\bsecurity\b/i, /\bsiem\b/i, /log ingestion/i, /\bdba\b/i, /\betl\b/i, /data engineer/i,
  /\bhpc\b/i, /high[\s-]?performance comput\w*/i, /\bstorage\b/i,
  /governance|responsible ai|ai ethics|model risk|\bai risk\b|compliance/i,
  /\banalytics\b/i, /\banalyst\b/i,
];

// ── 2c. Data science titles: skipped, unless the title also names an AI/ML engineering role
// ("Data Scientist / ML Engineer", "AI Architect with Data Science Background"). AI as a topic isn't a role:
// "Data Scientist - Generative AI" and "AI Data Scientist" are skipped. Empty DATA_SCIENCE to let them all back in.
const DATA_SCIENCE = [/\bdata[\s-]?scien\w*/i];
// The whole data science role, cut out first so its own words ("Data Scientist Lead") don't count as a second role.
const DATA_SCIENCE_ROLE = /\b(?:(?:ai|ml)\s+)?data[\s-]?scien\w*(?:\s+(?:engineer|developer|architect|lead|consultant|specialist)s?\b)?/gi;
const ENGINEERING_ROLE = new RegExp([
  String.raw`\b(?:ai|a\.i\.|ml|a[il]ml|gen[\s-]?ai|machine[\s-]?learning|deep[\s-]?learning|llms?|nlp|agentic|mlops|computer vision)\b[^|/:,()\-–—]{0,40}\b(?:engineer|developer|architect|programmer|lead|consultant|specialist)s?\b`,
  String.raw`\bforward[\s-]?deployed\b|\bfde\b`,
].join('|'), 'i');
// "AI / Data Science Engineer" shares one role word: it is an AI Engineer title too.
const SHARED_ROLE = /\b(?:ai|ml|machine learning)\s*(?:\/|&|and)\s*data[\s-]?science\s+(?:engineer|developer|architect)/i;

const dataScienceOnly = (title) => Boolean(first(DATA_SCIENCE, title)) && !SHARED_ROLE.test(title)
  && !ENGINEERING_ROLE.test(title.replace(DATA_SCIENCE_ROLE, ' | '));

// Your Blocked list (Recruiters). A term matches the recruiter's email domain or address, the company
// name, or appears as a phrase in the JD (e.g. "acme systems" in a gmail posting's signature).
const blacklistTerms = () => db.prepare(`SELECT term FROM vendor_blacklist`).all().map(r => r.term);

// An address term (abc@cdf.com) blocks that address; a domain or name term (cdf.com, @cdf.com, cdf) blocks every
// address at a domain containing it.
function termBlocksAddress(term, address) {
  const t = term.toLowerCase().trim().replace(/^@/, '');
  if (!t) return false;
  return t.includes('@') ? address === t : (address.split('@')[1] ?? '').includes(t);
}

export function blacklistHit(job) {
  const terms = blacklistTerms();
  if (!terms.length) return '';
  const email = String(job.recruiter_email ?? job.to_email ?? '').toLowerCase().trim();
  const company = String(job.company ?? '').toLowerCase();
  const text = `${job.title ?? ''}\n${job.jd_text ?? ''}`.toLowerCase();
  for (const term of terms) {
    const t = term.toLowerCase().trim();
    if (!t) continue;
    if (termBlocksAddress(term, email)) return term;
    const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(t).replace(/\s+/g, '\\s*')}(?![a-z0-9])`, 'i');
    if (re.test(company) || re.test(text)) return term;
  }
  return '';
}

// The address-only check used at the last step (deliver) and for CC lists: an address term blocks that address;
// a domain or name term blocks every address at a matching domain.
export function blockedAddress(address) {
  const e = String(address ?? '').toLowerCase().trim();
  return blacklistTerms().find((term) => termBlocksAddress(term, e)) ?? '';
}

const HOTLIST = /\bhot[\s-]?list\b/i;
const consultantsAd = (said) => `a staffing firm advertising its consultants, not a job ("${said.trim()}")`;

// Why the title alone rules a posting out (a hotlist, a title you never want, a non-AI stack), or ''.
function titleOut(title) {
  const hot = HOTLIST.exec(title);
  if (hot) return consultantsAd(hot[0]);
  const t = first(EXCLUDE_TITLE, title);
  if (t) return `the title says "${title.match(t)[0].trim()}", which isn't one of your roles`;
  const off = first(OFF_LANE_TITLE, title);
  if (off) return `"${title.match(off)[0].trim()}" roles are outside AI/ML`;
  if (dataScienceOnly(title)) return `"${title.match(first(DATA_SCIENCE, title))[0].trim()}" roles aren't ones you apply for`;
  return '';
}

// The reason classify() would drop a posting on its title alone, whatever its description says, or ''. Lets the poll
// skip fetching the detail page of the ~90% of nvoids postings that aren't AI/ML roles: on a fresh install's 48h
// backfill that is thousands of page loads saved. Only checks that never look at the JD (or the recruiter) are used,
// so anything this rejects classify() would reject too.
export function titleReject(title = '') {
  const out = titleOut(title);
  if (out) return out;
  if (first(AI_TITLE, title.replace(INCIDENTAL_AI, ' '))) return '';
  return 'not an AI/ML role (the title names no AI/ML work)';
}

const drop = (reason) => ({ keep: false, reason, flags: [] });

export function classify(job) {
  const title = job.title ?? '';
  const jd = cleanJd(job.jd_text ?? '');   // without nvoids' auto "Keywords:" line, which names AI terms on non-AI posts
  const both = `${title}\n${jd}`;

  const bl = blacklistHit(job);
  if (bl) return drop(`the recruiter is on your Blocked list (“${bl}”)`);
  const out = titleOut(title);
  if (out) return drop(out);
  // Bench sales: consultants (job seekers) advertising themselves say "NOT FOR BENCH SALES" somewhere in the post.
  const bench = /\bnot\s+(?:meant\s+)?for\s+bench[\s-]*sales?\b/i.exec(both);
  if (bench) return drop(consultantsAd(bench[0]));
  const e = first(EXCLUDE, both);
  if (e) return drop(`the post says "${both.match(e)[0].trim()}"`);
  const f2f = first(F2F, both);
  if (f2f) return drop(`it needs a face-to-face interview ("${both.match(f2f)[0].trim()}")`);
  if (CANDIDATE_SHEET.test(jd.slice(0, 4000))) return drop('it is a consultant’s profile, not a job');
  const attached = CANDIDATE_ATTACHED.exec(both);
  if (attached) return drop(`it is a candidate’s profile, not a job ("${attached[0].trim()}")`);

  // The title must name AI/ML work ("Gen AI Engineer", "ML Engineer II", "AI/ML Lead"): AI terms in the JD alone
  // ("exposure to AI tools") pull in unrelated jobs. Their count is only for the reason shown.
  const jdHits = AI_JD_TERMS.filter(re => re.test(jd)).length;
  const aiTitle = title.replace(INCIDENTAL_AI, ' ');
  const titleHit = first(AI_TITLE, aiTitle);
  let reason;
  if (titleHit) reason = `AI/ML title ("${aiTitle.match(titleHit)[0].trim()}")`;
  else return drop(`not an AI/ML role (only ${jdHits} AI terms in the description)`);

  const flags = FLAGS.filter(f => {
    const text = f.where === 'title' ? title : f.where === 'body' ? jd : both;
    return f.re.test(text);
  }).map(f => f.say);
  return { keep: true, reason, flags };
}
