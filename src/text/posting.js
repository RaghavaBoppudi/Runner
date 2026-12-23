// Who signed a posting, and where it says the job is.
import { SIGN_OFF } from './patterns.js';
import { US_STATES } from './place.js';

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
