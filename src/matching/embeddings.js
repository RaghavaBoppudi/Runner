// The on-device embedding model (all-MiniLM-L6-v2): how close two texts are in meaning. Nothing leaves this Mac. If the
// model can't load, matching carries on with keywords only.
import { join } from 'node:path';
import { config } from '../core/config.js';
import { logEvent } from '../core/db.js';

let extractorPromise = null;
let embedDisabled = false;

async function getExtractor() {
  if (embedDisabled) return null;
  extractorPromise ??= (async () => {
    const { pipeline, env } = await import('@huggingface/transformers');
    env.cacheDir = join(config.dataDir, 'models');
    return pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { dtype: 'fp32' });
  })().catch(e => {
    embedDisabled = true;
    logEvent('warn', 'embedder_unavailable', null, `Local embedding model unavailable, using keyword-only matching: ${e.message}`);
    return null;
  });
  return extractorPromise;
}

export async function embed(texts) {
  const ex = await getExtractor();
  if (!ex || !texts.length) return null;
  const out = await ex(texts, { pooling: 'mean', normalize: true });
  return out.tolist();
}

// MiniLM reads ~256 tokens, so split long text into overlapping ~120-word windows.
export function chunk(text, size = 120, overlap = 30) {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= size) return [words.join(' ')];
  const out = [];
  for (let i = 0; i < words.length; i += size - overlap) {
    out.push(words.slice(i, i + size).join(' '));
    if (i + size >= words.length) break;
  }
  return out.slice(0, 40);
}

const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

// For each JD chunk, how well does the resume's best chunk cover it? Average that.
export function semanticScore(jdVecs, resumeVecs) {
  if (!jdVecs || !resumeVecs) return null;
  const best = jdVecs.map(j => Math.max(...resumeVecs.map(r => dot(j, r))));
  const mean = best.reduce((s, v) => s + v, 0) / best.length;
  // MiniLM cosine for related tech text sits ~0.2–0.8; stretch to 0..1.
  return Math.min(1, Math.max(0, (mean - 0.2) / 0.6));
}
