import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { load } from './helpers.js';

const { resumeText } = await load('matching/resume-text.js');
let hasUnpdf = true;
try { await import('unpdf'); } catch { hasUnpdf = false; }

test('reads the text of a PDF resume', { skip: !hasUnpdf && 'run npm install first' }, async () => {
  const text = await resumeText(fileURLToPath(new URL('./fixtures/resume.pdf', import.meta.url)));
  assert.match(text, /Senior ML Engineer/);
  assert.match(text, /PyTorch/);
});
