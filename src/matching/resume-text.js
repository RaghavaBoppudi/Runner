// A resume's plain text, for matching. Its own file (no Runner imports) so it can be tested on its own.
import mammoth from 'mammoth';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';

// A resume's plain text: .docx through mammoth, .pdf through unpdf (loaded only when a PDF turns up).
export async function resumeText(path) {
  if (extname(path).toLowerCase() !== '.pdf') return (await mammoth.extractRawText({ path })).value;
  let unpdf;
  try { unpdf = await import('unpdf'); }
  catch { throw new Error('Reading PDF resumes needs one more package: run npm install in the Runner folder'); }
  const pdf = await unpdf.getDocumentProxy(new Uint8Array(readFileSync(path)));
  const { text } = await unpdf.extractText(pdf, { mergePages: true });
  return Array.isArray(text) ? text.join('\n') : text;
}
