// Tests run against a throwaway data folder, never your real one, and with no .env settings that matter.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR ||= mkdtempSync(join(tmpdir(), 'runner-test-'));
process.env.NVOIDS_UTC_OFFSET_MINUTES = '330';

export const load = (path) => import(new URL(`../src/${path}`, import.meta.url));
