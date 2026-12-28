import { chunkFile } from './chunker/index.js';
import type { EmbeddingProvider } from './embeddings/index.js';
import { extractGraph } from './graph/index.js';
import { InMemoryGraphStore } from './graph/store.js';
import type { Language } from './language.js';
import { chunkId, InMemoryVectorStore } from './store/index.js';

const DIMENSIONS = 64;

/**
 * Deterministic bag-of-words embedder for tests: each word hashes to one of 64 buckets,
 * so texts that share words have a higher cosine similarity. No network, no model download.
 */
export class FakeEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'fake';
  readonly dimensions = DIMENSIONS;
  calls = 0;
  textsEmbedded = 0;

  async embed(texts: string[]): Promise<number[][]> {
    this.calls++;
    this.textsEmbedded += texts.length;
    return texts.map((text) => {
      const vector = new Array<number>(DIMENSIONS).fill(0);
      for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
        let hash = 0;
        for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % 9973;
        vector[hash % DIMENSIONS]! += 1;
      }
      return vector;
    });
  }
}

/** Chunks and links real source files, given as path to code, into in-memory stores. */
export async function indexSources(language: Language, files: Record<string, string>) {
  const store = new InMemoryVectorStore();
  await store.ensureCollection(2);
  const graph = new InMemoryGraphStore();
  for (const [path, code] of Object.entries(files)) {
    const chunks = await chunkFile(path, language, code);
    await store.upsert(chunks.map((chunk) => ({ id: chunkId(chunk), chunk, vector: [1, 0] })));
    await graph.replaceFile(path, path, await extractGraph(path, language, code));
  }
  return { store, graph };
}
