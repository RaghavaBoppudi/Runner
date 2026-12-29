// Reading what is attached to an email. A form (.docx, .xlsx, a text PDF) can say where you told them you live; a scan
// is read with OCR (core/ocr.js: on this Mac only, nothing is uploaded) to see whether it is a licence, visa, I-94…
// Each attachment is read once and its result kept.
import { createHash } from 'node:crypto';
import mammoth from 'mammoth';
import { db } from '../../core/db.js';
import { OCR_TYPES, ocrText } from '../../core/ocr.js';
import { pdfText } from '../../core/pdf.js';
import { xlsxTables } from '../../core/xlsx.js';
import { downloadPart } from '../client.js';
import { findStatement } from '../told/statement.js';
import {
  carriesDocs, DIPLOMA_DOCUMENT, I94_DOCUMENT, isEmbeddedPicture, isSignatureImage, PASSPORT_DOCUMENT, VISA_DOCUMENT,
} from './documents.js';
import { licenseState } from './license.js';

db.exec(`
CREATE TABLE IF NOT EXISTS submission_files (
  key    TEXT PRIMARY KEY,                        -- <Message-ID>#<part>: one attachment already read
  result TEXT NOT NULL                            -- what it told, as JSON (readAttachment)
);
`);
const MAX_ATTACHMENT = 15 << 20;   // bytes; bigger files are listed but not read

/** A message's attachments from its bodyStructure: [{ part, name, type, size }]. */
export function attachmentsOf(node, out = []) {
  if (!node) return out;
  const name = node.dispositionParameters?.filename ?? node.parameters?.name ?? '';
  if (!node.childNodes?.length && (node.disposition === 'attachment' || (name && !/^text\//.test(node.type ?? ''))))
    out.push({ part: node.part ?? '1', name: name || 'attachment', type: node.type ?? '', size: node.size ?? 0,
      // Shown inside the email's text (a pasted picture, a signature's logo) rather than attached to it.
      inline: node.disposition === 'inline' || (node.disposition !== 'attachment' && Boolean(node.id)) || /^\d+\.\d/.test(String(node.part ?? '')) });
  for (const c of node.childNodes ?? []) attachmentsOf(c, out);
  return out;
}

// Files that read like a skill matrix or candidate form come first, a resume last: its location line is weaker.
export const formFirst = (a) => (/skill|matrix|\bsm\b|candidate|detail|form|submission/i.test(a.name) ? 0 : /resume|\bcv\b/i.test(a.name) ? 2 : 1);

const DOCUMENTS = { i94: I94_DOCUMENT, diploma: DIPLOMA_DOCUMENT, visa: VISA_DOCUMENT, passport: PASSPORT_DOCUMENT };

/**
 * What one attachment tells: { told: { place, quote } } from a form, { dl: { state, city } } from a licence scan,
 * { i94 | diploma | visa | passport: true } from one of those (a scan or a printed PDF).
 */
export async function readAttachment(name, bytes, { ocr = ocrText } = {}) {
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
  const out = {};
  let form = null, scan = false;
  if (ext === 'docx') {
    try {
      const [html, raw] = await Promise.all([mammoth.convertToHtml({ buffer: bytes }), mammoth.extractRawText({ buffer: bytes })]);
      form = { plain: raw.value, html: html.value };
    } catch { /* not a readable .docx */ }
  } else if (ext === 'xlsx') {
    form = xlsxTables(bytes);
  } else if (ext === 'pdf') {
    const text = await pdfText(bytes).catch(() => '');
    if (text.replace(/\s+/g, '').length > 40) form = { plain: text };
    else scan = true;                  // a scan: a picture inside a PDF
  } else if (OCR_TYPES.test(name)) {
    scan = true;
  }
  const text = form ? form.plain ?? '' : scan ? await ocr(bytes, name) : '';
  if (form) {
    const st = findStatement(form);
    if (st) out.told = st;
  }
  if (!out.told) {
    const dl = licenseState(text);   // a scan, or a licence saved as a text PDF
    if (dl) out.dl = dl;
  }
  // Then the other documents, the first that fits: an I-94 record also mentions a visa and a passport.
  if ((scan || ext === 'pdf') && !out.dl) {
    const kind = Object.keys(DOCUMENTS).find((k) => DOCUMENTS[k].test(text));
    if (kind) out[kind] = true;
  }
  return out;
}

/** What readAttachment recognised a file as, or ''. */
export const documentKind = (got) => ['dl', ...Object.keys(DOCUMENTS)].find((k) => got[k]) ?? '';

// carriesDocs, or a picture in the text that reads as a document. Reads those pictures (cached), so call it last.
export async function sendsDocs(client, m, files) {
  if (carriesDocs(files)) return true;
  for (const f of files.filter((x) => isEmbeddedPicture(x) && !isSignatureImage(x))) if (documentKind(await readCached(client, m, f))) return true;
  return false;
}

// What a picture says doesn't change when Runner's rules do, so it's kept by the file's bytes across a fresh read:
// reading a scan with Vision takes seconds, and a fresh read goes over every one again.
db.exec(`CREATE TABLE IF NOT EXISTS ocr_text (hash TEXT PRIMARY KEY, text TEXT NOT NULL)`);
const ocrHit = db.prepare(`SELECT text FROM ocr_text WHERE hash = ?`);
const ocrSave = db.prepare(`INSERT OR REPLACE INTO ocr_text (hash, text) VALUES (?, ?)`);
const cachedOcr = (read) => async (bytes, name) => {
  const hash = createHash('sha256').update(bytes).digest('hex');
  const hit = ocrHit.get(hash);
  if (hit) return hit.text;
  const text = await read(bytes, name);
  if (typeof text === 'string' && text) ocrSave.run(hash, text);
  return text;
};
// How pictures are read: core/ocr.js, or a stand-in in tests.
let ocrReader = cachedOcr(ocrText);
export const useOcr = (fn) => { ocrReader = fn ?? cachedOcr(ocrText); };

// One attachment's reading, kept so the re-checks over the next two weeks don't download and OCR it again.
const cachedRead = db.prepare(`SELECT result FROM submission_files WHERE key = ?`);
const saveRead = db.prepare(`INSERT OR REPLACE INTO submission_files (key, result) VALUES (?, ?)`);
export async function readCached(client, m, a) {
  const key = `${m.envelope?.messageId ?? `uid:${m.uid}`}#${a.part}`;
  const hit = cachedRead.get(key);
  if (hit) return JSON.parse(hit.result);
  let got = {};
  if (a.size <= MAX_ATTACHMENT) {
    try { got = await readAttachment(a.name, await downloadPart(client, m.uid, a.part), { ocr: ocrReader }); } catch { got = {}; }
  }
  saveRead.run(key, JSON.stringify(got));
  return got;
}
