// Local embeddings via transformers.js — free, no API key, runs in Node.
import type { FeatureExtractionPipeline } from "@huggingface/transformers";

const MODEL = "Xenova/all-MiniLM-L6-v2";
export const EMBEDDING_DIM = 384;

let extractor: FeatureExtractionPipeline | null = null;
let extractorPromise: Promise<FeatureExtractionPipeline> | null = null;

async function getExtractor() {
  if (extractor) return extractor;
  if (!extractorPromise) {
    extractorPromise = (async () => {
      // Hide require from Next.js Webpack to load the native CJS module directly.
      // Next.js ESM loader breaks named exports for onnxruntime CJS modules,
      // so we MUST load the CJS version of transformers.js via Node's require.
      // @ts-expect-error Webpack globals
      const req = typeof __webpack_require__ !== 'undefined' ? __non_webpack_require__ : require;
      const mod = req("@huggingface/transformers");
      const { pipeline, env } = mod;

      // Disable multithreading to avoid Web Worker / blob: URL errors in Node.js
      env.backends.onnx.wasm.numThreads = 1;
      env.backends.onnx.wasm.proxy = false;
      env.allowLocalModels = false;

      return await pipeline("feature-extraction", MODEL, { dtype: "q8", device: "cpu" });
    })();
  }
  extractor = await extractorPromise;
  return extractor;
}

export async function embed(texts: string[]): Promise<number[][]> {
  const ext = await getExtractor();
  const output = await ext(texts, { pooling: "mean", normalize: true });
  return output.tolist() as number[][];
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}
