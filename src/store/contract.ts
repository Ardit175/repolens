import { beforeEach, describe, expect, it } from 'vitest';
import type { Chunk } from '../chunker/types.js';
import { chunkId } from './ids.js';
import type { StoredChunk, VectorStore } from './types.js';

export function makeChunk(path: string, overrides: Partial<Chunk> = {}): Chunk {
  return {
    path,
    language: 'typescript',
    name: 'fn',
    kind: 'function',
    startLine: 1,
    endLine: 3,
    content: `function fn() {}`,
    hash: `hash-${path}-${overrides.startLine ?? 1}`,
    ...overrides,
  };
}

export function stored(chunk: Chunk, vector: number[]): StoredChunk {
  return { id: chunkId(chunk), vector, chunk };
}

/** Behavior every VectorStore must share. `makeStore` must return an empty, fresh store. */
export function runVectorStoreContract(name: string, makeStore: () => Promise<VectorStore>): void {
  describe(`${name} VectorStore contract`, () => {
    let store: VectorStore;

    beforeEach(async () => {
      store = await makeStore();
      await store.ensureCollection(3);
    });

    it('starts empty', async () => {
      expect(await store.count()).toBe(0);
      expect(await store.listIdsByPath()).toEqual(new Map());
    });

    it('ensureCollection is idempotent and rejects other dimensions', async () => {
      await store.ensureCollection(3);
      await expect(store.ensureCollection(5)).rejects.toThrow();
    });

    it('reports dimensions after ensureCollection', async () => {
      const fresh = await makeStore();
      expect(await fresh.dimensions()).toBeUndefined();
      await fresh.ensureCollection(3);
      expect(await fresh.dimensions()).toBe(3);
    });

    it('ranks search hits by cosine similarity', async () => {
      const a = makeChunk('src/a.ts');
      const b = makeChunk('src/b.ts');
      const c = makeChunk('src/c.ts');
      await store.upsert([stored(a, [1, 0, 0]), stored(b, [1, 1, 0]), stored(c, [0, 0, 1])]);
      const hits = await store.search([1, 0, 0], 3);
      expect(hits.map((h) => h.chunk.path)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
      expect(hits[0]?.score).toBeCloseTo(1, 4);
      expect(hits[1]?.score).toBeCloseTo(Math.SQRT1_2, 4);
      expect(hits[0]?.chunk).toEqual(a);
    });

    it('respects the limit', async () => {
      await store.upsert([
        stored(makeChunk('a.ts'), [1, 0, 0]),
        stored(makeChunk('b.ts'), [0, 1, 0]),
      ]);
      expect(await store.search([1, 0, 0], 1)).toHaveLength(1);
    });

    it('replaces an item that has the same id', async () => {
      const chunk = makeChunk('src/a.ts');
      await store.upsert([stored(chunk, [1, 0, 0])]);
      await store.upsert([stored(chunk, [0, 1, 0])]);
      expect(await store.count()).toBe(1);
      const [hit] = await store.search([0, 1, 0], 1);
      expect(hit?.score).toBeCloseTo(1, 4);
    });

    it('filters by path prefix', async () => {
      await store.upsert([
        stored(makeChunk('src/a/x.ts'), [1, 0, 0]),
        stored(makeChunk('src/b/y.ts'), [1, 0, 0]),
        stored(makeChunk('lib/z.ts'), [1, 0, 0]),
      ]);
      const nested = await store.search([1, 0, 0], 10, { pathPrefix: 'src/a/' });
      expect(nested.map((h) => h.chunk.path)).toEqual(['src/a/x.ts']);
      const top = await store.search([1, 0, 0], 10, { pathPrefix: 'src/' });
      expect(top.map((h) => h.chunk.path).sort()).toEqual(['src/a/x.ts', 'src/b/y.ts']);
    });

    it('matches a path prefix by whole directories only', async () => {
      await store.upsert([
        stored(makeChunk('src/a.ts'), [1, 0, 0]),
        stored(makeChunk('srcx/b.ts'), [1, 0, 0]),
      ]);
      const dir = await store.search([1, 0, 0], 10, { pathPrefix: 'src/' });
      expect(dir.map((h) => h.chunk.path)).toEqual(['src/a.ts']);
      expect(await store.search([1, 0, 0], 10, { pathPrefix: 'src' })).toEqual([]);
      expect(await store.search([1, 0, 0], 10, { pathPrefix: 'sr' })).toEqual([]);
      expect(await store.findChunks({ pathPrefix: 'src' })).toEqual([]);
      const found = await store.findChunks({ pathPrefix: 'src/' });
      expect(found.map((c) => c.path)).toEqual(['src/a.ts']);
    });

    it('filters by language and combines filters', async () => {
      await store.upsert([
        stored(makeChunk('src/a.ts'), [1, 0, 0]),
        stored(makeChunk('src/b.py', { language: 'python' }), [1, 0, 0]),
        stored(makeChunk('lib/c.py', { language: 'python' }), [1, 0, 0]),
      ]);
      const py = await store.search([1, 0, 0], 10, { language: 'python' });
      expect(py.map((h) => h.chunk.path).sort()).toEqual(['lib/c.py', 'src/b.py']);
      const both = await store.search([1, 0, 0], 10, { language: 'python', pathPrefix: 'src/' });
      expect(both.map((h) => h.chunk.path)).toEqual(['src/b.py']);
    });

    it('deletes all chunks of a path only', async () => {
      await store.upsert([
        stored(makeChunk('src/a.ts', { startLine: 1 }), [1, 0, 0]),
        stored(makeChunk('src/a.ts', { startLine: 10 }), [0, 1, 0]),
        stored(makeChunk('src/b.ts'), [0, 0, 1]),
      ]);
      await store.deleteByPath('src/a.ts');
      expect(await store.count()).toBe(1);
      const hits = await store.search([0, 0, 1], 10);
      expect(hits.map((h) => h.chunk.path)).toEqual(['src/b.ts']);
    });

    it('lists chunk ids by path', async () => {
      const first = makeChunk('src/a.ts', { startLine: 1, hash: 'h1' });
      const second = makeChunk('src/a.ts', { startLine: 10, hash: 'h2' });
      const third = makeChunk('src/b.ts', { hash: 'h3' });
      const ids = [chunkId(first), chunkId(second)].sort();
      await store.upsert([
        stored(first, [1, 0, 0]),
        stored(second, [0, 1, 0]),
        stored(third, [0, 0, 1]),
      ]);
      const map = await store.listIdsByPath();
      expect([...map.keys()].sort()).toEqual(['src/a.ts', 'src/b.ts']);
      expect([...(map.get('src/a.ts') ?? [])].sort()).toEqual(ids);
      expect(map.get('src/b.ts')).toEqual([chunkId(third)]);
    });

    it('keeps symbols that share a line and returns them in source order', async () => {
      const type = makeChunk('src/a.ts', { name: 'Base', kind: 'class' });
      const methods = ['run', 'go'].map((name, i) =>
        makeChunk('src/a.ts', { name, kind: 'method', parent: 'Base', ordinal: i + 1 }),
      );
      const all = [type, ...methods];
      await store.upsert([...all].reverse().map((chunk) => stored(chunk, [1, 0, 0])));
      expect(await store.findChunks({ path: 'src/a.ts' })).toEqual(all);
      expect([...(await store.getVectors(all.map(chunkId))).keys()].sort()).toEqual(
        all.map(chunkId).sort(),
      );
    });

    it('finds chunks by path and by name, ordered by path then line', async () => {
      await store.upsert([
        stored(makeChunk('src/b.ts', { name: 'run', startLine: 20 }), [1, 0, 0]),
        stored(makeChunk('src/a.ts', { name: 'run', startLine: 30 }), [0, 1, 0]),
        stored(makeChunk('src/a.ts', { name: 'stop', startLine: 5 }), [0, 0, 1]),
      ]);
      const inFile = await store.findChunks({ path: 'src/a.ts' });
      expect(inFile.map((c) => c.name)).toEqual(['stop', 'run']);
      const byName = await store.findChunks({ name: 'run' });
      expect(byName.map((c) => c.path)).toEqual(['src/a.ts', 'src/b.ts']);
      const both = await store.findChunks({ name: 'run', path: 'src/b.ts' });
      expect(both).toHaveLength(1);
      expect(both[0]?.startLine).toBe(20);
      expect(await store.findChunks({ name: 'missing' })).toEqual([]);
      expect(await store.findChunks({ limit: 2 })).toHaveLength(2);
    });

    it('finds chunks by parent, path prefix and language', async () => {
      await store.upsert([
        stored(makeChunk('src/a/x.ts', { name: 'run', parent: 'A', startLine: 1 }), [1, 0, 0]),
        stored(makeChunk('src/a/x.ts', { name: 'run', parent: 'B', startLine: 9 }), [0, 1, 0]),
        stored(makeChunk('src/b/y.ts', { name: 'run' }), [0, 0, 1]),
        stored(makeChunk('lib/z.py', { name: 'run', language: 'python' }), [1, 1, 0]),
      ]);
      const byParent = await store.findChunks({ name: 'run', parent: 'B' });
      expect(byParent.map((c) => c.startLine)).toEqual([9]);
      const byPrefix = await store.findChunks({ name: 'run', pathPrefix: 'src/a/' });
      expect(byPrefix.map((c) => c.parent)).toEqual(['A', 'B']);
      const byLanguage = await store.findChunks({ name: 'run', language: 'python' });
      expect(byLanguage.map((c) => c.path)).toEqual(['lib/z.py']);
      const combined = await store.findChunks({
        name: 'run',
        pathPrefix: 'src/',
        language: 'typescript',
        parent: 'A',
      });
      expect(combined.map((c) => c.startLine)).toEqual([1]);
    });

    it('applies find filters before the limit', async () => {
      const crowd = [1, 2, 3, 4, 5].map((n) =>
        stored(makeChunk('a/f.ts', { name: 'run', startLine: n * 10 }), [1, 0, 0]),
      );
      await store.upsert([...crowd, stored(makeChunk('b/g.ts', { name: 'run' }), [0, 1, 0])]);
      const found = await store.findChunks({ name: 'run', pathPrefix: 'b/', limit: 2 });
      expect(found.map((c) => c.path)).toEqual(['b/g.ts']);
    });

    it('returns stored vectors by id and leaves out unknown ids', async () => {
      const a = stored(makeChunk('src/a.ts'), [1, 0, 0]);
      // Unit vectors, because Qdrant normalises vectors in a Cosine collection.
      const b = stored(makeChunk('src/b.ts'), [0, Math.SQRT1_2, Math.SQRT1_2]);
      await store.upsert([a, b]);
      const unknown = chunkId(makeChunk('src/missing.ts'));
      const vectors = await store.getVectors([b.id, unknown, a.id]);
      expect([...vectors.keys()].sort()).toEqual([a.id, b.id].sort());
      expect(vectors.get(a.id)?.[0]).toBeCloseTo(1, 4);
      expect(vectors.get(b.id)?.[1]).toBeCloseTo(Math.SQRT1_2, 3);
      expect(await store.getVectors([])).toEqual(new Map());
    });
  });
}
