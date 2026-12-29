// Where things are on disk. No Runner imports, so first-run setup can use it before there is a config.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ENV_PATH = join(ROOT, '.env');
/** Your own email wording, and the generic one used until there is one. */
export const TEMPLATE = join(ROOT, 'templates', 'email.txt');
export const EXAMPLE_TEMPLATE = join(ROOT, 'templates', 'email.example.txt');

/** "/Users/me/resumes/ml.docx" → "ml.docx". */
export const fileName = (path) => String(path ?? '').split(/[\\/]/).pop();

/** A typed path, with ~ as your home folder. */
export const expandHome = (path) => String(path ?? '').trim().replace(/^~(?=$|\/)/, homedir());

/** A .docx or .pdf, but not the "~$name.docx" Word leaves beside an open file. */
export const isResumeFile = (name) => /.\.(docx|pdf)$/i.test(name) && !name.startsWith('~$');

/** The resume files in a folder (~ allowed). Throws when the folder doesn't exist. */
export function resumeFolder(raw) {
  const dir = expandHome(raw);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`No folder at ${dir}`);
  return { dir, files: readdirSync(dir).filter(isResumeFile) };
}
