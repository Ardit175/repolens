import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type { Chunk } from './chunker/types.js';
import { findDuplicateCode } from './duplicates.js';
import { dropIndex, qdrantConnection } from './indexes.js';
import { chunkId } from './store/ids.js';
import { QdrantVectorStore } from './store/qdrant.js';

const url = process.env.QDRANT_URL;

function chunk(path: string, name: string, startLine: number): Chunk {
  return {
    path,
    language: 'typescript',
    name,
    kind: 'function',
    startLine,
    endLine: startLine + 2,
    content: `function ${name}() {}`,
    hash: `hash-${path}-${startLine}`,
  };
}

describe.skipIf(!url)('duplicate code (Qdrant integration)', () => {
  const conn = () => qdrantConnection(process.env);
  const created: string[] = [];

  afterAll(async () => {
    for (const name of created) await dropIndex(conn(), name);
  });

  it('groups near-duplicate chunks using only stored vectors', async () => {
    const name = `repolens-test-${randomUUID().slice(0, 8)}`;
    created.push(name);
    const store = new QdrantVectorStore({ ...conn(), collection: name });
    await store.ensureCollection(3);
    const items = [
      { chunk: chunk('src/a.ts', 'loadConfig', 3), vector: [1, 0, 0] },
      { chunk: chunk('src/b.ts', 'readConfig', 10), vector: [1, 0.1, 0] },
      { chunk: chunk('src/c.ts', 'getConfig', 1), vector: [1, 0.2, 0] },
      { chunk: chunk('lib/d.ts', 'outside', 1), vector: [1, 0.05, 0] },
      { chunk: chunk('src/e.ts', 'unrelated', 1), vector: [0, 0, 1] },
    ].map((item) => ({ ...item, id: chunkId(item.chunk) }));
    await store.upsert(items);

    const result = await findDuplicateCode(store, { pathPrefix: 'src', minScore: 0.95 });
    expect(result.scanned).toBe(4);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.members.map((m) => `${m.path}:${m.startLine}`)).toEqual([
      'src/a.ts:3',
      'src/b.ts:10',
      'src/c.ts:1',
    ]);
    expect(result.groups[0]).toMatchObject({ size: 3, topScore: 0.995, lowScore: 0.981 });
  });
});
