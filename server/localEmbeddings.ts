import path from 'node:path';
import { LOCAL_MODEL_ID } from './librarySearch.ts';

// Local, free, open-source embeddings: multilingual-e5-small (MIT) via transformers.js (Apache-2.0).
// The id itself lives in librarySearch.ts (browser-safe) so the on-device ranking uses the same value.
export const LOCAL_EMBEDDING_MODEL_ID = LOCAL_MODEL_ID;
const HF_MODEL = process.env.LOCAL_EMBEDDING_HF_MODEL?.trim() || 'Xenova/multilingual-e5-small';

type Extractor = (
  inputs: string[],
  opts: { pooling: 'mean'; normalize: boolean }
) => Promise<{ tolist(): number[][] }>;

let extractorPromise: Promise<Extractor> | null = null;

async function getExtractor(): Promise<Extractor> {
  if (!extractorPromise) {
    extractorPromise = (async () => {
      const { pipeline, env } = await import('@huggingface/transformers');
      env.cacheDir = process.env.HF_CACHE_DIR || path.resolve(process.cwd(), 'data', 'hf-cache');
      const p = await pipeline('feature-extraction', HF_MODEL, { dtype: 'q8' });
      return p as unknown as Extractor;
    })().catch((err) => {
      extractorPromise = null;
      throw err;
    });
  }
  return extractorPromise;
}

/** e5 needs "query: " / "passage: " prefixes; vectors are L2-normalised (384 dims). */
export async function embedLocal(texts: string[], kind: 'query' | 'passage'): Promise<number[][]> {
  if (texts.length === 0) return [];
  const extractor = await getExtractor();
  const out: number[][] = [];
  const batchSize = 16;
  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize).map((t) => `${kind}: ${t.slice(0, 1800)}`);
    const res = await extractor(batch, { pooling: 'mean', normalize: true });
    for (const v of res.tolist()) out.push(v.map((x) => Math.round(x * 1e5) / 1e5));
  }
  return out;
}
