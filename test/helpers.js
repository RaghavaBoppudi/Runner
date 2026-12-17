// Tests run against a throwaway data folder, never your real one, and with no .env settings that matter.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR ||= mkdtempSync(join(tmpdir(), 'runner-test-'));
process.env.NVOIDS_UTC_OFFSET_MINUTES = '330';

// A resume folder holding (empty) files with these names, for tests that approve a draft: approving checks the
// draft's resume is still in the folder. Call it before loading any src module.
export function resumeFolder(...files) {
  process.env.RESUMES_DIR = join(process.env.DATA_DIR, 'resumes');
  mkdirSync(process.env.RESUMES_DIR, { recursive: true });
  for (const f of files) writeFileSync(join(process.env.RESUMES_DIR, f), '');
}

export const load = (path) => import(new URL(`../src/${path}`, import.meta.url));
