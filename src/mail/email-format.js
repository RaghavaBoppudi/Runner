// The locked email format. Only C2C and H1B are ever bold: any other **markdown** in the text is stripped, so neither
// the template nor an edit in the dashboard can bold anything else.
import { escapeHtml } from '../text/patterns.js';

const BOLD = /\b(C-?2-?C|H-?1-?B)\b/gi;
export const plainText = (body) => body.replace(/\*\*/g, '');
export function toHtml(body) {
  const html = escapeHtml(plainText(body)).replace(BOLD, '<b>$1</b>').replace(/\n/g, '<br>\n');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">${html}</div>`;
}

// The body as the recruiter saw it, for the dashboard: same text and bold as the HTML part, without its inline colours.
export function sentBodyHtml(body) {
  return escapeHtml(plainText(String(body ?? ''))).replace(BOLD, '<b>$1</b>');
}
