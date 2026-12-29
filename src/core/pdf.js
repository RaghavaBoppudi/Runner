// The text inside a PDF, through unpdf (loaded only when a PDF turns up). '' for a scan: its page is a picture.
export async function pdfText(bytes) {
  let unpdf;
  try { unpdf = await import('unpdf'); }
  catch { throw new Error('Reading PDF resumes needs one more package: run npm install in the Runner folder'); }
  const { text } = await unpdf.extractText(await unpdf.getDocumentProxy(new Uint8Array(bytes)), { mergePages: true });
  return Array.isArray(text) ? text.join('\n') : text;
}
