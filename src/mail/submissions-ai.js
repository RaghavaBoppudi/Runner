// Optional: Claude reads an RTR's emails and says what the rules might miss. Off unless ANTHROPIC_API_KEY is set in .env
// (SUBMISSIONS_AI=off turns it off again; SUBMISSIONS_AI_MODEL picks the model, Claude Haiku 5.5 by default).
//
// What is sent: the text of three things only, the RTR, the email it replied to, and your replies, each cut to a few
// thousand characters, after redact() has taken out ID numbers (SSN, passport, licence, I-94, A-number, date of birth
// and any other long run of digits). Attachments are never sent: licences and visas are read on this Mac (core/ocr.js).
// Each answer is kept by a hash of what was sent, so the same emails are never sent twice, even after Runner re-reads
// your mail with new rules. The rules' own answers stay as the fallback, and as what the accuracy check compares against.
import { createHash } from 'node:crypto';
import { db, now } from '../core/db.js';

db.exec(`CREATE TABLE IF NOT EXISTS submission_ai (
  key    TEXT PRIMARY KEY,                        -- sha256 of model + what was sent
  result TEXT NOT NULL,                           -- Claude's answer, as JSON ('null' when it declined)
  at     TEXT NOT NULL
)`);

export const aiModel = () => process.env.SUBMISSIONS_AI_MODEL || 'claude-haiku-5-5';
export const aiWanted = () => Boolean(process.env.ANTHROPIC_API_KEY) && !/^(?:0|off|false|no)$/i.test(process.env.SUBMISSIONS_AI ?? '');

// ── Taking your numbers out first ──────────────────────────────────────────

// "SSN: …", "DOB - …", "Passport No: …", "DL #: …", "I-94 Record Number: …": the value after the label goes.
const SECRET_LABEL = /^([ \t>*]*(?:ssn|social\s+security(?:\s+(?:number|no\.?))?|last\s*4(?:\s+of\s+ssn)?|date\s+of\s+birth|d\.?o\.?b|birth\s*date|passport(?:\s*(?:number|no\.?|#))?|pp\s*(?:number|no\.?|#)|(?:dl|driver'?s?\s+licen[cs]e|licen[cs]e)\s*(?:number|no\.?|#)|i[\s-]?94(?:\s+record)?\s*(?:number|no\.?|#)|a[\s-]?(?:number|no\.?|#)|alien\s+(?:number|registration\s+number)|uscis\s*(?:number|no\.?|#)|receipt\s+(?:number|no\.?|#))\s*[:\-–#=]+[ \t]*)\S.*$/gim;

/** The text with ID numbers taken out: labelled values, SSNs, and any run of 7+ digits (an ID, never a phone written 469-555-0142). */
export function redact(text) {
  return String(text ?? '')
    .replace(SECRET_LABEL, '$1[removed]')
    .replace(/\b\d{3}[-\s]\d{2}[-\s]\d{4}\b/g, '[removed]')
    .replace(/\b[A-Z]{0,3}\d{7,}[A-Z0-9]*\b/gi, '[removed]');
}

// ── Asking ─────────────────────────────────────────────────────────────────

const SCHEMA = {
  type: 'object',
  properties: {
    role: { type: 'string', description: 'The job title the RTR is for, as the emails name it. Empty if none of them name one.' },
    role_location: { type: 'string', description: 'Where that job is (city/state, or "Remote"), as the emails say. Empty if not said.' },
    location_told: { type: 'string', description: 'Where the candidate said they live or are based, in their own replies only (e.g. "Florida, willing to relocate to Colorado"). Empty if they did not say.' },
    i94: { type: 'string', enum: ['asked', 'unable', ''], description: '"unable" if the recruiter said they could not pull/find the I-94 (travel history), "asked" if they only asked for it, else empty.' },
    passport_number_asked: { type: 'boolean', description: 'The recruiter asked for the passport number.' },
  },
  required: ['role', 'role_location', 'location_told', 'i94', 'passport_number_asked'],
  additionalProperties: false,
};

const SYSTEM = `You read emails between a job seeker and a staffing recruiter about an RTR (right to represent) and pull out facts.
Answer only from what the emails say. Never guess, and leave a field empty rather than invent it.
The role is the job title being submitted for, not the candidate's name, not the company, and not words like "RTR" or "Right to Represent". When the RTR itself doesn't name it, the email it replied to usually does (its subject or a "Job Title:" / "Position:" line).
Some numbers in the emails were replaced with [removed]; ignore them.`;

const cut = (s, n) => { const t = String(s ?? '').trim(); return t.length > n ? `${t.slice(0, n)}\n[…]` : t; };

/** What Claude is sent for one RTR: { rtr: {subject, text}, parent: {subject, text} | null, replies: [text] }. */
export function aiPrompt({ rtr, parent, replies = [] }) {
  return redact([
    `<rtr subject="${String(rtr.subject ?? '').replace(/"/g, "'")}">\n${cut(rtr.text, 6000)}\n</rtr>`,
    parent ? `<replied_to subject="${String(parent.subject ?? '').replace(/"/g, "'")}">\n${cut(parent.text, 4000)}\n</replied_to>` : '',
    ...replies.slice(0, 3).map((r) => `<candidate_reply>\n${cut(r, 1500)}\n</candidate_reply>`),
  ].filter(Boolean).join('\n\n'));
}

let client = null;
async function callClaude(model, prompt) {
  if (!client) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');   // in package.json; a missing install just leaves the rules
    client = new Anthropic();
  }
  const res = await client.messages.create({
    model, max_tokens: 4000, system: SYSTEM,
    messages: [{ role: 'user', content: prompt }],
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
  });
  if (res.stop_reason === 'refusal' || res.stop_reason === 'max_tokens') return null;
  const text = res.content.find((b) => b.type === 'text')?.text;
  return text ? JSON.parse(text) : null;
}

// How Claude is reached: the API, or a stand-in in tests.
let caller = callClaude;
export const useAiCaller = (fn) => { caller = fn ?? callClaude; };

const cached = db.prepare(`SELECT result FROM submission_ai WHERE key = ?`);
const save = db.prepare(`INSERT OR REPLACE INTO submission_ai (key, result, at) VALUES (?, ?, ?)`);

/**
 * Claude's reading of one RTR ({ role, role_location, location_told, i94, passport_number_asked }), or null when it's
 * off, failed, or declined. A failure isn't kept, so the next look tries again.
 */
export async function aiRead(input, { force = false } = {}) {
  if (!force && !aiWanted()) return null;
  const model = aiModel();
  const prompt = aiPrompt(input);
  const key = createHash('sha256').update(`${model}\n${prompt}`).digest('hex');
  const hit = cached.get(key);
  if (hit) return JSON.parse(hit.result);
  try {
    const got = await caller(model, prompt);
    save.run(key, JSON.stringify(got ?? null), now());
    return got ?? null;
  } catch { return null; }
}
