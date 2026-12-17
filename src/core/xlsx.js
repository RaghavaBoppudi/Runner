// The cells of an .xlsx file (a skill matrix), as HTML tables and tab-separated text, so the same form reader that
// reads a skill matrix pasted into an email can read an attached one. An .xlsx is a zip of XML files; this reads just
// enough of both formats for that, with Node's own zlib, so no spreadsheet package is needed.
import { inflateRawSync } from 'node:zlib';

/** The files in a zip, as Map(name → Buffer). Stored and deflated entries only (all an .xlsx or .docx uses). */
export function unzip(buf) {
  const out = new Map();
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) return out;
  let off = buf.readUInt32LE(eocd + 16);
  for (let i = buf.readUInt16LE(eocd + 10); i > 0 && buf.readUInt32LE(off) === 0x02014b50; i--) {
    const method = buf.readUInt16LE(off + 10), size = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28), extraLen = buf.readUInt16LE(off + 30), commentLen = buf.readUInt16LE(off + 32);
    const local = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    if (method === 0) out.set(name, data);
    else if (method === 8) { try { out.set(name, inflateRawSync(data)); } catch { /* a damaged entry: skip it */ } }
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const xmlText = (s) => String(s).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const column = (ref) => [...String(ref).replace(/\d+$/, '').toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** Every sheet's rows: { html: '<table>…</table>…', plain: 'Label\tValue\n…' }. Empty for a file that isn't an .xlsx. */
export function xlsxTables(buf) {
  let files;
  try { files = unzip(buf); } catch { return { html: '', plain: '' }; }
  const shared = [...String(files.get('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map(([, si]) => [...si.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => xmlText(t[1])).join(''));
  const sheets = [...files.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort();
  const tables = [], lines = [];
  for (const name of sheets) {
    const rows = [];
    for (const [, row] of String(files.get(name)).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const [, attrs, inner = ''] of row.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
        const type = /\bt="(\w+)"/.exec(attrs)?.[1];
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        const value = type === 's' ? shared[Number(v)] ?? '' : type === 'inlineStr' ? xmlText(/<is>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? '') : xmlText(v ?? '');
        cells[ref ? column(ref) : cells.length] = value.trim();
      }
      if (cells.some(Boolean)) rows.push(Array.from(cells, (c) => c ?? ''));
    }
    if (!rows.length) continue;
    tables.push(`<table>${rows.map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join('')}</tr>`).join('')}</table>`);
    lines.push(...rows.map((r) => r.filter(Boolean).join('\t')));
  }
  return { html: tables.join('\n'), plain: lines.join('\n') };
}
