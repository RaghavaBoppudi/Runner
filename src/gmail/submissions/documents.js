// What you sent a recruiter, by a file's name or text and by your own words (DL, visa, I-94, passport, skill matrix…),
// what they asked for, and the Status line made from it. Text in, answer out: no Gmail and no database here.

// An email carries your documents unless all it carries is a resume (an application, not a submission): a lone .doc/.docx,
// or a file called resume/CV, with no word in its name that says ID, visa, licence or form. Pictures always count.
const DOC_WORD = /skill|matrix|\bsm\b|candidate|detail|form|\bdl\b|driv|licen|visa|i[\s_-]?94|\bead\b|\bgc\b|green|passport|h-?1b|i-?797|rtr|\bid\b|scan|document|stamp|approval/i;
export const isResume = (f) => !DOC_WORD.test(f.name) && (/\.docx?$/i.test(f.name) || (/\.pdf$/i.test(f.name) && /resume|\bcv\b/i.test(f.name)));
const isPicture = (f) => /^image\//i.test(f.type ?? '') || /\.(png|jpe?g|gif|heic|webp)$/i.test(f.name);
// A logo or signature picture ("image001.png", "linkedinlogo_<id>.png", a small inline image): not something you sent.
// Signature tools name their pictures with a long id, and quoting a vendor's email carries them into your reply.
const SIGNATURE_NAME = /signature|\blogo|logo[\W_]|linkedin|facebook|twitter|instagram|banner|powered_by|@2x|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
export const isSignatureImage = (f) => isPicture(f)
  ? SIGNATURE_NAME.test(f.name) || (/^(image|outlook)[\w-]*\.(png|jpe?g|gif)$/i.test(f.name) && (f.size ?? 0) < 120_000) || (f.size > 0 && f.size < 15_000)
  : false;
// A picture inside the email's text counts only when it reads as a document (a pasted DL photo); anything else there
// (a screenshot, someone's banner) isn't something you sent them.
export const isEmbeddedPicture = (f) => isPicture(f) && Boolean(f.inline);
export const carriesDocs = (files) => files.some((f) => !isResume(f) && !isSignatureImage(f) && !isEmbeddedPicture(f));

// I-94: their asking for it, their saying they can't pull it, and you sending a copy.
// "I-94", or the CBP site's own words for it ("travel history", "arrival record").
const I94_WORD = String.raw`(?:\bi[\s_-]?94\b|travel\s+history|arrival\s+record)`;
const I94 = new RegExp(I94_WORD, 'i');
export const I94_UNABLE = new RegExp(String.raw`(?:unable|not\s+able|couldn'?t|could\s+not|can'?t|cannot|cant|failed|not\s+getting|no\s+luck|issue|problem|trouble)[^.\n]{0,60}${I94_WORD}|${I94_WORD}[^.\n]{0,60}(?:not\s+(?:found|pulling|available|coming|showing|able|getting)|unable|no\s+record|doesn'?t\s+(?:show|exist|come)|error|issue|problem|mismatch)`, 'i');
// An I-94 record itself (the CBP printout, scanned or saved as PDF), not a form that merely mentions one.
export const I94_DOCUMENT = /most\s+recent\s+i-?94|arrival\s*\/\s*departure|i-?94\s+record\s+number|admission\s*\(?\s*i-?94\s*\)?\s*record|class\s+of\s+admission/i;
// Your email sends a copy: it talks about the I-94 and says it's attached ("Here's a copy I pulled").
const SENDS_COPY = /\b(?:attach\w*|enclos\w*|pfa|please\s+find|find\s+(?:the\s+)?(?:attached|below)|sharing|here'?s|here\s+(?:is|are)|a\s+copy|pulled)\b/i;
export const sendsI94 = (text) => I94.test(text) && SENDS_COPY.test(text);
// Your own details typed into the email (a filled-in candidate form): "Full Name: …", "DOB: …", "Visa: …".
const DETAIL_LABELS = /^\s*\W*(?:full\s+(?:legal\s+)?name|date\s+of\s+birth|dob|contact\s+(?:number|no)|cell\s+phone|phone|email|visa(?:\s+status)?|current\s+location|linkedin|last\s+4|ssn|passport|availability|rate|work\s+authori[sz]ation)\b[^:\n]{0,40}[:\-–]/gim;
export const hasDetails = (text) => (String(text).match(DETAIL_LABELS) ?? []).length >= 3;
// An ID typed into your own words: "Passport Number: P123…", "DOB: …", "Last 4 SSN", "DL No …". Your signature never has these.
const TYPED_ID = /\b(?:passport\s*(?:number|no\.?|#)|pp\s*(?:number|no\.?|#)|date\s+of\s+birth|d\.?o\.?b\b|ssn\b|last\s*4|(?:dl|driver'?s?\s+licen[cs]e)\s*(?:number|no\.?|#)|i-?94\s*(?:number|no\.?|#))\s*[:\-–#]?\s*\S/i;
export const typedIds = (text) => TYPED_ID.test(String(text ?? ''));
// Which IDs you typed out, for the Status column.
const TYPED_NAMES = { ppnumber: 'passport number', dob: 'date of birth', ssn: 'SSN', dlnumber: 'DL number', i94number: 'i94 number' };
const TYPED_KIND = {
  ppnumber: /\b(?:passport|pp)\s*(?:number|no\.?|#)\s*[:\-–#]?\s*[A-Z0-9]/i,
  dob: /\b(?:date\s+of\s+birth|d\.?o\.?b)\b\s*[:\-–]?\s*\S/i,
  ssn: /\b(?:ssn|last\s*4)\b/i,
  dlnumber: /\b(?:dl|driver'?s?\s+licen[cs]e)\s*(?:number|no\.?|#)\s*[:\-–#]?\s*[A-Z0-9]/i,
  i94number: /\bi-?94\s*(?:number|no\.?|#)\s*[:\-–#]?\s*[A-Z0-9]/i,
};
export const typedKinds = (text) => Object.keys(TYPED_KIND).filter((k) => TYPED_KIND[k].test(String(text ?? '')));
/** What their own words (quotes cut) say about the I-94: 'unable' | 'asked' | ''. */
export function i94Ask(text) {
  const t = String(text ?? '');
  return I94_UNABLE.test(t) ? 'unable' : I94.test(t) ? 'asked' : '';
}
const COPY_NAMES = { dl: 'DL', visa: 'visa', i94: 'i94', passport: 'passport', diploma: 'diploma' };
const andList = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a.at(-1)}` : a[0] ?? '');
/**
 * The Status column, in your sheet's words: "RTR sent - unable to pull i94 - PP number requested - DL, visa and i94
 * copy sent - skill matrix sent". kinds: what you sent, as kindByName and typedKinds name it.
 */
export function statusLine(ask, kinds = [], { pp = false, noRtr = false, files = [] } = {}) {
  const has = new Set(kinds);
  const copies = Object.keys(COPY_NAMES).filter((k) => has.has(k)).map((k) => COPY_NAMES[k]);
  const other = [...Object.keys(TYPED_NAMES).filter((k) => has.has(k)).map((k) => TYPED_NAMES[k]),
    has.has('matrix') && 'skill matrix', has.has('details') && 'details', has.has('resume') && 'resume'].filter(Boolean);
  // A file Runner couldn't place: its name, so you can see what went ("Offer Letter.pdf").
  if (has.has('other')) other.push(...(files.length ? files.map((f) => `"${f}"`) : ['documents']));
  return [noRtr ? 'No RTR' : 'RTR sent', ask === 'unable' ? 'unable to pull i94' : ask === 'asked' ? 'asked for i94' : '', pp ? 'PP number requested' : '',
    copies.length ? `${andList(copies)} copy sent` : '', other.length ? `${andList(other)} sent` : ''].filter(Boolean).join(' - ');
}
// What a file is, by its name: 'dl' | 'visa' | 'i94' | 'passport' | 'diploma' | 'matrix' | 'resume' | ''.
export function kindByName(name) {
  const n = String(name ?? '');
  if (/i[\s_-]?94|travel[\s_-]?history/i.test(n)) return 'i94';
  if (/(?:^|[^a-z])dl(?:[^a-z]|$)|driv|licen[cs]e/i.test(n)) return 'dl';
  if (/visa|h-?1b|i-?797|(?:^|[^a-z])(?:ead|gc)(?:[^a-z]|$)|green[\s_-]?card|approval/i.test(n)) return 'visa';
  if (/passport|(?:^|[^a-z])pp(?:[^a-z]|$)/i.test(n)) return 'passport';
  if (DIPLOMA_NAME.test(n) && !isResumeFile(n)) return 'diploma';
  if (/skill|matrix|(?:^|[^a-z])sm(?:[^a-z]|$)|candidate|form|detail|submission/i.test(n)) return 'matrix';
  if (isResumeFile(n)) return 'resume';
  return '';
}
// A visa or work permit, by its text: the I-797 approval notice, an EAD, a green card, the visa foil.
export const VISA_DOCUMENT = /i-?797|approval\s+notice|employment\s+authori[sz]ation\s+card|permanent\s+resident|petition\s+for\s+a\s+nonimmigrant|visa\s+type|annotation/i;
export const PASSPORT_DOCUMENT = /\bpassport\s+no|type\s*\/?\s*country\s+code|p<[a-z]{3}/i;
// A degree certificate or transcript (by its text, when the file name doesn't say), and their asking for your passport number.
export const DIPLOMA_DOCUMENT = /\bdiploma\b|bachelor\s+of|master\s+of|degree\s+of|has\s+conferred|conferred\s+upon|transcript\s+of\s+record/i;
const DIPLOMA_NAME = /diploma|degree|transcript|bachelor|master'?s|\bbtech\b|\bmtech\b|\bms\b|\bbs\b|graduation|certificate/i;
export const PP_ASK = /\bpassport\s*(?:number|no\.?|#)|\bPP\s*(?:number|no\.?|#)|passport\s+details/i;
const isResumeFile = (name) => /\.(?:docx?|pdf)$/i.test(name) && (/resume|\bcv\b/i.test(name) || (/\.docx?$/i.test(name) && !DOC_WORD.test(name)));
