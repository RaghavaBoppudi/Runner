// A resume's plain text, for matching. Its own file (no Runner config) so it can be tested on its own.
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import mammoth from 'mammoth';
import { pdfText } from '../core/pdf.js';

export async function resumeText(path) {
  if (extname(path).toLowerCase() === '.pdf') return pdfText(readFileSync(path));
  return (await mammoth.extractRawText({ path })).value;
}
