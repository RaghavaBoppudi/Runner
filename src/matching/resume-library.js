// Your resumes: every Word or PDF file directly in the resume folder is one resume, named by its file name. Each is read
// once and its text and embedding kept, in memory and on disk, until the file changes.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve as resolvePath } from 'node:path';
import { config } from '../core/config.js';
import { logEvent } from '../core/db.js';
import { chunk, embed } from './embeddings.js';
import { countTerms } from './matcher.js';
import { resumeText } from './resume-text.js';

const cache = new Map(); // path → parsed resume data for this process
const inFlight = new Map(); // path → shared promise, so concurrent jobs load a resume only once
const RESUME_CACHE_VERSION = 1;
const RESUME_CACHE_DIR = join(config.dataDir, 'resume-cache');

// Every .docx or .pdf directly in the resume folder is one resume, named by its filename. A .docx and .pdf with the same name
// are one resume: the .docx is used.
export function listResumeFiles() {
  if (!existsSync(config.resumesDir)) return [];
  const byName = new Map();
  for (const d of readdirSync(config.resumesDir, { withFileTypes: true })) {
    const ext = extname(d.name).toLowerCase();
    if (!d.isFile() || d.name.startsWith('~$') || (ext !== '.docx' && ext !== '.pdf')) continue;
    const name = basename(d.name, extname(d.name));
    if (byName.has(name) && ext === '.pdf') continue;
    byName.set(name, { folder: name, name, path: join(config.resumesDir, d.name) });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

// The resume names in the folder right now, for liveRanking.
export const libraryNames = () => new Set(listResumeFiles().map(f => f.folder));

// A ranking is saved when a job is matched (a draft's Resume menu, a Dice posting's pick), so it still lists a resume you
// have since deleted from the folder until a re-match reaches that job: Rescan resumes works through drafts in the
// background, and skips postings outside Recent listings only. Read rankings through this so a deleted resume never
// shows up again or gets picked. Uploaded resumes stay while their file does.
export function liveRanking(ranking, names = libraryNames()) {
  return (ranking ?? []).filter(r => (r.uploaded ? Boolean(r.path) && existsSync(r.path) : names.has(r.folder)));
}

export async function loadResume(info) {
  const { path } = info;
  const stat = statSync(path);
  const hit = cache.get(path);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit;
  if (inFlight.has(path)) return inFlight.get(path);
  const pending = loadResumeData(info, stat);
  inFlight.set(path, pending);
  try { return await pending; }
  finally { if (inFlight.get(path) === pending) inFlight.delete(path); }
}

function diskCachePath(path) {
  const key = createHash('sha256').update(resolvePath(path)).digest('hex');
  return join(RESUME_CACHE_DIR, `${key}.json`);
}

function makeResumeEntry({ folder, name, path }, stat, saved) {
  const text = saved.text;
  return {
    folder, name: name ?? folder, path, mtimeMs: stat.mtimeMs, size: stat.size,
    text, chunks: saved.chunks, vecs: saved.vecs ?? null, terms: countTerms(text),
  };
}

async function loadResumeData(info, stat) {
  const { folder, path } = info;
  const cachedPath = diskCachePath(path);
  try {
    if (existsSync(cachedPath)) {
      const saved = JSON.parse(readFileSync(cachedPath, 'utf8'));
      if (saved.version === RESUME_CACHE_VERSION && saved.mtimeMs === stat.mtimeMs && saved.size === stat.size && Array.isArray(saved.chunks) && typeof saved.text === 'string') {
        const entry = makeResumeEntry(info, stat, saved);
        cache.set(path, entry);
        logEvent('info', 'resume_cache_hit', null, `Reused cached resume ${info.name ?? folder}`, { path });
        return entry;
      }
    }
  } catch (e) {
    logEvent('warn', 'resume_cache_read_failed', null, `Could not reuse saved data for ${info.name ?? folder}; rebuilding it: ${e.message}`, { path: cachedPath });
  }

  const value = await resumeText(path);
  const text = value.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  const chunks = chunk(text);
  const vecs = await embed(chunks);
  const entry = makeResumeEntry(info, stat, { text, chunks, vecs });
  cache.set(path, entry);
  logEvent('info', 'resume_loaded', null, `Loaded resume ${folder} (${text.split(/\s+/).length} words)`, { path });
  try {
    mkdirSync(RESUME_CACHE_DIR, { recursive: true });
    const tempPath = `${cachedPath}.${process.pid}.tmp`;
    writeFileSync(tempPath, JSON.stringify({ version: RESUME_CACHE_VERSION, mtimeMs: stat.mtimeMs, size: stat.size, text, chunks, vecs }));
    renameSync(tempPath, cachedPath);
  } catch (e) {
    logEvent('warn', 'resume_cache_write_failed', null, `Could not save cached data for ${info.name ?? folder}: ${e.message}`, { path: cachedPath });
  }
  return entry;
}

export async function loadLibrary() {
  const files = listResumeFiles();
  const out = [];
  for (const f of files) {
    try { out.push(await loadResume(f)); }
    catch (e) { logEvent('error', 'resume_load_failed', null, `Could not read resume ${f.name}: ${e.message}`, { path: f.path }); }
  }
  return out;
}
