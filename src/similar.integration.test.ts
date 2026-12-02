import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type { Chunk } from './chunker/types.js';
import { dropIndex, qdrantConnection } from './indexes.js';
import { findSimilarCode } from './similar.js';
import { chunkId } from './store/ids.js';
import { QdrantVectorStore } from './store/qdrant.js';

const url = process.env.QDRANT_URL;

function chunk(path: string, name: string, startLine: number, language = 'typescript'): Chunk {
  return {
    path,
    language: language as Chunk['language'],
    name,
    kind: 'function',
    startLine,
    endLine: startLine + 2,
    content: `function ${name}() {}`,
    hash: `hash-${path}-${startLine}`,
  };
}

describe.skipIf(!url)('similar code (Qdrant integration)', () => {
  const conn = () => qdrantConnection(process.env);
  const created: string[] = [];

  afterAll(async () => {
    for (const name of created) await dropIndex(conn(), name);
  });

  it('ranks stored chunks by similarity using only stored vectors', async () => {
    const name = `repolens-test-${randomUUID().slice(0, 8)}`;
    created.push(name);
    const store = new QdrantVectorStore({ ...conn(), collection: name });
    await store.ensureCollection(3);
    const items = [
      { chunk: chunk('src/a.ts', 'loadConfig', 3), vector: [1, 0, 0] },
      { chunk: chunk('src/a.ts', 'helper', 20), vector: [0.9, 0.1, 0] },
      { chunk: chunk('src/b.ts', 'parseConfig', 10), vector: [1, 0.3, 0] },
      { chunk: chunk('lib/c.py', 'read_config', 1, 'python'), vector: [1, 0.6, 0] },
      { chunk: chunk('src/d.ts', 'unrelated', 1), vector: [0, 0, 1] },
    ].map((item) => ({ ...item, id: chunkId(item.chunk) }));
    await store.upsert(items);

    const result = await findSimilarCode(store, {
      path: 'src/a.ts',
      symbol: 'loadConfig',
      minScore: 0.5,
    });
    expect(result.sources).toBe(1);
    expect(result.matches.map((m) => `${m.path}:${m.startLine}`)).toEqual([
      'src/b.ts:10',
      'lib/c.py:1',
    ]);
    expect(result.matches.map((m) => m.score)).toEqual([0.958, 0.857]);
    expect(result.matches[0]?.similarTo).toEqual({ name: 'loadConfig', startLine: 3, endLine: 5 });

    const withSame = await findSimilarCode(store, {
      path: 'src/a.ts',
      symbol: 'loadConfig',
      minScore: 0.5,
      includeSameFile: true,
      language: 'typescript',
      scope: 'src/',
    });
    expect(withSame.matches.map((m) => `${m.path}:${m.startLine}`)).toEqual([
      'src/a.ts:20',
      'src/b.ts:10',
    ]);

    const whole = await findSimilarCode(store, { path: 'src/a.ts', minScore: 0.5 });
    expect(whole.sources).toBe(2);
    expect(whole.matches.map((m) => m.path)).toEqual(['src/b.ts', 'lib/c.py']);
  });
});
