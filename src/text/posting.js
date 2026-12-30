// Reading a posting's text: who signed it, where it says the job is, and a fingerprint of its words.
import { createHash } from 'node:crypto';
import { SIGN_OFF } from './patterns.js';
import { US_STATES } from './us-states.js';

// Posts without a "From:" block are signed at the bottom: "Thanks & Regards\nMaya Rao\nTechnical Recruiter".
const NOT_A_NAME = /\b(?:company|logo|profile|photo|picture|image|icon|banner|linkedin|signature|verified|premium|view|follow)\b/i;
export function signatureName(jd) {
  const lines = jd.split('\n').map(l => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!SIGN_OFF.test(lines[i])) continue;
    // The name is the first name-shaped line after the sign-off. Pasted posts carry image captions there ("Company
    // Logo", "Profile Photo"), so lines with those words are passed over, up to three lines down.
    const next = lines.slice(i + 1).filter(Boolean).slice(0, 3).find(l => !NOT_A_NAME.test(l)) ?? '';
    if (/^[A-Z][a-z'-]+(?:\s+[A-Z][a-z'-]+){0,2}$/.test(next)) return next;
  }
  return '';
}

/** The lines above the recruiter's sign-off ("Thanks & Regards"): the signature below isn't about the job. */
export function beforeSignOff(text) {
  const lines = text.split('\n');
  const sign = lines.findIndex((l, i) => i > 3 && SIGN_OFF.test(l));
  return sign > 0 ? lines.slice(0, sign) : lines;
}

// Who sent it, copied along with the posting: nvoids' "From: … Reply to: …" lines, or a forwarded email's "From: / Date: /
// Subject: / To:". The first letter is sometimes missed when copying ("rom:").
const SENDER_BLOCK = /^\s*f?rom\s*:/i;
function withoutSender(lines) {
  if (!SENDER_BLOCK.test(lines.find((l) => l.trim()) ?? '')) return lines;
  const reply = lines.slice(0, 12).findIndex((l) => /^\s*reply[\s-]*to\s*:/i.test(l));
  if (reply >= 0) return lines.slice(reply + 1);
  const first = lines.findIndex((l) => l.trim());
  const blank = lines.findIndex((l, i) => i > first && !l.trim());
  return blank > 0 ? lines.slice(blank + 1) : lines;
}

/**
 * The JD as its recruiter wrote it, without what isn't about the job: the sender's lines copied above it, the signature ("Senior Technical Recruiter -
 * HealthTech"), lines that are only a link, and the "Keywords: …" line nvoids adds to almost every posting.
 */
export function cleanJd(jd) {
  return beforeSignOff(withoutSender(String(jd ?? '').replace(/\r/g, '').split('\n')).join('\n'))
    .filter(l => !/^\s*keywords\s*:/i.test(l))
    .filter(l => !/^\s*(?:https?:\/\/|www\.)\S+\s*$/i.test(l))
    .join('\n');
}

// nvoids' own location column is often wrong ("Rockville, Utah" for Rockville MD), so we also
// pull a location from the JD text and log both.
const withoutLabel = (s) => s.trim().replace(/^(?:job\s+|work\s+)?locations?\b(?!\s*,)\s*[:\-–]*\s*/i, '');
const NAMES_STATE = new RegExp(String.raw`,\s*(?:${Object.keys(US_STATES).join('|')}|canada)\b|,\s*(?:${Object.values(US_STATES).join('|')})$`, 'i');
export function extractLocation(jd) {
  const labelled = /(?:^|\n)\s*(?:Location|Job Location|Work Location)\s*[:\-–]\s*([^\n]{2,80})/i.exec(jd)?.[1];
  if (labelled) return withoutLabel(labelled);
  const cityState = /(?:^|\n)\s*([A-Z][A-Za-z .'-]{2,30},\s*(?:[A-Z]{2}|[A-Z][a-z]+(?: [A-Z][a-z]+)?))\s*(?:\(|\n|$)/.exec(jd.slice(0, 600))?.[1];
  if (cityState) {
    const place = withoutLabel(cityState);
    // "Maya,Northwind Consulting" has the same shape: only a real state makes it a place. Nothing is said about where
    // the job is then, not even "Remote", so the subject still gets its city from the title.
    return NAMES_STATE.test(place) ? place : /^remote\b/i.test(place) ? 'Remote' : '';
  }
  if (/\b(100%\s*)?remote\b/i.test(jd.slice(0, 800))) return 'Remote';
  return '';
}

/** The same for two copies of a job description that differ only in case, spacing or punctuation; null when it is empty. */
export function jdHash(text) {
  const norm = (text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 2000);
  return norm ? createHash('sha1').update(norm).digest('hex') : null;
}
