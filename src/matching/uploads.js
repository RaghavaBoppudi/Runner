// A resume you upload for one email (Queue → Resume → Upload). It lives in DATA_DIR/uploads/<email id>/, outside
// the resume folder, so it is scored against that one job only and never competes for any other. Its ID starts with
// UPLOAD_PREFIX, so it can't clash with a library resume of the same file name.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { config } from '../core/config.js';
import { jdContext, scoreResume } from './rank.js';
import { loadResume } from './resume-library.js';

export const UPLOAD_PREFIX = 'upload:';
const UPLOAD_TYPES = new Set(['.docx', '.pdf']);
export const UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const isUploadId = (folder) => String(folder ?? '').startsWith(UPLOAD_PREFIX);
const uploadsDir = (appId) => join(config.dataDir, 'uploads', String(Number(appId)));

// A safe file name: letters, digits, spaces, dots, dashes and underscores only, no path, the extension kept.
export function safeUploadName(original) {
  const raw = basename(String(original ?? '').replace(/\\/g, '/'));
  const ext = extname(raw).toLowerCase();
  if (!UPLOAD_TYPES.has(ext)) throw new Error('Upload a .docx or .pdf resume.');
  const stem = basename(raw, extname(raw)).replace(/[^\w .-]+/g, '_').replace(/^[.\s]+/, '').trim().slice(0, 80) || 'resume';
  return `${stem}${ext}`;
}

// Save an uploaded file for one email and score it against that email's job. Returns its ranking entry.
export async function scoreUploadedResume({ appId, fileName, bytes, jdText, title }) {
  const name = safeUploadName(fileName);
  if (!bytes?.length) throw new Error('The uploaded file is empty.');
  if (bytes.length > UPLOAD_MAX_BYTES) throw new Error(`That file is over ${UPLOAD_MAX_BYTES / 1024 / 1024} MB.`);
  const dir = uploadsDir(appId);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, bytes);
  renameSync(temp, path);
  try { return await scoreUploadAt(path, jdText, title); }
  catch (e) { throw new Error(`Could not read ${name}: ${e.message}`); }
}

// Score (or re-score, for Re-match) an uploaded resume already on disk.
export async function scoreUploadAt(path, jdText, title = '') {
  const name = basename(path, extname(path));
  const info = { folder: `${UPLOAD_PREFIX}${basename(path)}`, name, path };
  const r = await loadResume(info);
  if (!r.text) throw new Error('no text found in it');
  const ctx = await jdContext(jdText, title);
  // The ID and name come from `info`: the in-memory cache is keyed by path, so a cached entry may carry an older label.
  const entry = scoreResume({ ...r, folder: info.folder, name: info.name }, ctx, name);
  return { ...entry, uploaded: true, why: 'uploaded by you for this job' };
}
