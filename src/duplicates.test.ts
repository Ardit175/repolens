import { describe, expect, it } from 'vitest';
import type { Chunk } from './chunker/types.js';
import {
  DEFAULT_DUPLICATE_MIN_SCORE,
  findDuplicateCode,
  formatDuplicateCode,
  MAX_DUPLICATE_GROUPS,
  MAX_GROUP_MEMBERS,
  MAX_SCANNED_CHUNKS,
  type DuplicateCode,
  type DuplicateCodeInput,
} from './duplicates.js';
import { makeChunk, stored } from './store/contract.js';
import { InMemoryVectorStore } from './store/memory.js';

interface Item {
  path: string;
  vector: number[];
  chunk?: Partial<Chunk>;
}

/** A store holding the items. Items listed in `skipVectorFor` are searchable but have no vector under their own id. */
async function setup(items: Item[], skipVectorFor: number[] = []): Promise<InMemoryVectorStore> {
  const store = new InMemoryVectorStore();
  await store.ensureCollection(3);
  const withVectors = items.filter((_, i) => !skipVectorFor.includes(i));
  await store.upsert(withVectors.map((i) => stored(makeChunk(i.path, i.chunk), i.vector)));
  const missing = items.filter((_, i) => skipVectorFor.includes(i));
  for (const i of missing) {
    const chunk = makeChunk(i.path, i.chunk);
    await store.upsert([{ ...stored({ ...chunk, hash: 'other' }, i.vector), chunk }]);
  }
  return store;
}

function duplicates(store: InMemoryVectorStore, input: Partial<DuplicateCodeInput> = {}) {
  return findDuplicateCode(store, { minScore: 0.9, ...input });
}

function locations(result: DuplicateCode): string[][] {
  return result.groups.map((g) => g.members.map((m) => `${m.path}:${m.startLine}`));
}

const A: Item = {
  path: 'src/a.ts',
  vector: [1, 0, 0],
  chunk: { name: 'loadConfig', startLine: 3 },
};
const B: Item = {
  path: 'src/b.ts',
  vector: [1, 0.1, 0],
  chunk: { name: 'readConfig', startLine: 10 },
};
const C: Item = {
  path: 'lib/c.ts',
  vector: [1, 0.2, 0],
  chunk: { name: 'getConfig', startLine: 1 },
};
const X: Item = { path: 'src/x.ts', vector: [0, 1, 0], chunk: { name: 'login', startLine: 1 } };
const Y: Item = {
  path: 'src/y.ts',
  vector: [0, 1, 0.05],
  chunk: { name: 'signIn', parent: 'Auth', kind: 'method', startLine: 4 },
};
const FAR: Item = { path: 'src/far.ts', vector: [0, 0, 1], chunk: { name: 'unrelated' } };

describe('findDuplicateCode', () => {
  it('groups a cluster of near-duplicates with its top and low score', async () => {
    const result = await duplicates(await setup([A, B, C, FAR]));
    expect(locations(result)).toEqual([['lib/c.ts:1', 'src/a.ts:3', 'src/b.ts:10']]);
    expect(result.groups[0]).toMatchObject({ size: 3, topScore: 0.995, lowScore: 0.981 });
    expect(result).toMatchObject({ total: 1, pairs: 3, scanned: 4, truncated: false });
    expect(result.groups[0]?.members[1]).toEqual({
      path: 'src/a.ts',
      language: 'typescript',
      name: 'loadConfig',
      kind: 'function',
      startLine: 3,
      endLine: 3,
    });
  });

  it('keeps a chain together even when its ends are weaker than the min score', async () => {
    const chain: Item[] = [
      { path: 'src/p.ts', vector: [1, 0, 0] },
      { path: 'src/q.ts', vector: [1, 0.3, 0] },
      { path: 'src/r.ts', vector: [1, 0.6, 0] },
    ];
    const result = await duplicates(await setup(chain), { minScore: 0.95 });
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.size).toBe(3);
    expect(result.pairs).toBe(2);
    expect(result.groups[0]?.lowScore).toBeGreaterThanOrEqual(0.95);
  });

  it('keeps separate clusters apart and orders them by top score', async () => {
    const result = await duplicates(await setup([A, B, X, Y, FAR]));
    expect(locations(result)).toEqual([
      ['src/x.ts:1', 'src/y.ts:4'],
      ['src/a.ts:3', 'src/b.ts:10'],
    ]);
    expect(result.groups.map((g) => g.topScore)).toEqual([0.999, 0.995]);
    expect(result.total).toBe(2);
    expect(result.groups[0]?.members[1]).toMatchObject({ parent: 'Auth', kind: 'method' });
  });

  it('breaks score ties by size, then first member', async () => {
    const items: Item[] = [
      { path: 'src/z1.ts', vector: [1, 0, 0] },
      { path: 'src/z2.ts', vector: [1, 0, 0] },
      { path: 'src/m1.ts', vector: [0, 1, 0] },
      { path: 'src/m2.ts', vector: [0, 1, 0] },
      { path: 'src/m3.ts', vector: [0, 1, 0] },
      { path: 'src/k1.ts', vector: [0, 0, 1] },
      { path: 'src/k2.ts', vector: [0, 0, 1] },
    ];
    const result = await duplicates(await setup(items));
    expect(locations(result).map((g) => g[0])).toEqual([
      'src/m1.ts:1',
      'src/k1.ts:1',
      'src/z1.ts:1',
    ]);
  });

  it('does not call a one-line class a duplicate of its own method', async () => {
    const oneLine = (path: string): Item[] => [
      { path, vector: [1, 0, 0], chunk: { name: 'Base', kind: 'class' } },
      { path, vector: [1, 0, 0], chunk: { name: 'run', parent: 'Base', ordinal: 1 } },
    ];
    expect((await duplicates(await setup(oneLine('src/a.ts')))).groups).toEqual([]);
    const copied = await duplicates(await setup([...oneLine('src/a.ts'), ...oneLine('src/b.ts')]));
    expect(locations(copied)).toEqual([['src/a.ts:1', 'src/b.ts:1']]);
  });

  it('uses the default min score of 0.95', async () => {
    const store = await setup([A, { path: 'src/e.ts', vector: [1, 0.4, 0] }]);
    const result = await findDuplicateCode(store, {});
    expect(result.minScore).toBe(DEFAULT_DUPLICATE_MIN_SCORE);
    expect(result.groups).toEqual([]);
    expect((await findDuplicateCode(store, { minScore: 0.9 })).groups).toHaveLength(1);
  });

  it('cuts pairs below the min score', async () => {
    const store = await setup([A, B]);
    expect((await duplicates(store, { minScore: 0.995 })).total).toBe(1);
    expect((await duplicates(store, { minScore: 0.996 })).total).toBe(0);
  });

  it('keeps pairs inside one file', async () => {
    const same: Item[] = [
      { path: 'src/a.ts', vector: [1, 0, 0], chunk: { startLine: 1 } },
      { path: 'src/a.ts', vector: [1, 0, 0], chunk: { startLine: 20 } },
    ];
    expect(locations(await duplicates(await setup(same)))).toEqual([['src/a.ts:1', 'src/a.ts:20']]);
  });

  it('reads a path prefix without a trailing slash as a whole directory', async () => {
    const store = await setup([
      A,
      B,
      C,
      { path: 'srcx/d.ts', vector: [1, 0, 0] },
      { path: 'src/sub/e.ts', vector: [1, 0.05, 0] },
    ]);
    const result = await duplicates(store, { pathPrefix: 'src' });
    expect(locations(result)).toEqual([['src/a.ts:3', 'src/b.ts:10', 'src/sub/e.ts:1']]);
    expect(result.scanned).toBe(3);
    expect((await duplicates(store, { pathPrefix: './src/' })).scanned).toBe(3);
    expect((await duplicates(store, { pathPrefix: '' })).scanned).toBe(5);
  });

  it('filters by language', async () => {
    const py: Item = { path: 'lib/d.py', vector: [1, 0, 0], chunk: { language: 'python' } };
    const py2: Item = { path: 'lib/e.py', vector: [1, 0, 0], chunk: { language: 'python' } };
    const store = await setup([A, B, py, py2]);
    expect(locations(await duplicates(store, { language: 'python' }))).toEqual([
      ['lib/d.py:1', 'lib/e.py:1'],
    ]);
    expect(locations(await duplicates(store, { language: 'typescript' }))).toEqual([
      ['src/a.ts:3', 'src/b.ts:10'],
    ]);
  });

  it('skips test files unless includeTests is set', async () => {
    const test: Item = { path: 'src/a.test.ts', vector: [1, 0, 0], chunk: { name: 'copy' } };
    const store = await setup([A, test, FAR]);
    const skipped = await duplicates(store);
    expect(skipped).toMatchObject({ groups: [], scanned: 2 });
    const included = await duplicates(store, { includeTests: true });
    expect(locations(included)).toEqual([['src/a.test.ts:1', 'src/a.ts:3']]);
  });

  it('ignores whole-file fallback chunks', async () => {
    const file = (path: string): Item => ({ path, vector: [1, 0, 0], chunk: { kind: 'file' } });
    const store = await setup([file('config/a.json'), file('config/b.json'), A]);
    expect(await duplicates(store)).toMatchObject({ groups: [], scanned: 1, pairs: 0 });
  });

  it('skips chunks that have no stored vector', async () => {
    const store = await setup([A, B, C], [1]);
    const result = await duplicates(store);
    expect(result.scanned).toBe(2);
    expect(locations(result)).toEqual([['lib/c.ts:1', 'src/a.ts:3']]);
  });

  it('cuts to the limit and reports the total and truncation', async () => {
    const store = await setup([A, B, X, Y]);
    const result = await duplicates(store, { limit: 1 });
    expect(result.groups).toHaveLength(1);
    expect(result).toMatchObject({ total: 2, truncated: true });
    expect(await duplicates(store, { limit: 2 })).toMatchObject({ total: 2, truncated: false });
  });

  it('shows at most MAX_GROUP_MEMBERS members and keeps the real size', async () => {
    const crowd: Item[] = Array.from({ length: MAX_GROUP_MEMBERS + 3 }, (_, n) => ({
      path: `src/f${String(n).padStart(2, '0')}.ts`,
      vector: [1, 0, 0],
    }));
    const group = (await duplicates(await setup(crowd))).groups[0];
    expect(group?.members).toHaveLength(MAX_GROUP_MEMBERS);
    expect(group?.size).toBe(MAX_GROUP_MEMBERS + 3);
  });

  it('compares at most MAX_SCANNED_CHUNKS chunks and says so', async () => {
    const store = new InMemoryVectorStore();
    await store.ensureCollection(3);
    const items = Array.from({ length: MAX_SCANNED_CHUNKS + 5 }, (_, n) =>
      stored(makeChunk(`src/f${String(n).padStart(4, '0')}.ts`), [1, n / 1e6, 0]),
    );
    await store.upsert(items);
    const result = await duplicates(store, { limit: 1 });
    expect(result.scanned).toBe(MAX_SCANNED_CHUNKS);
    expect(result.truncated).toBe(true);
    const exact = new InMemoryVectorStore();
    await exact.ensureCollection(3);
    await exact.upsert(items.slice(0, MAX_SCANNED_CHUNKS));
    const full = await duplicates(exact, { limit: 50 });
    expect(full.scanned).toBe(MAX_SCANNED_CHUNKS);
    expect(full.truncated).toBe(false);
    // Two scans of the full cap are slow with coverage on a busy CI runner.
  }, 30_000);

  it('joins a long chain of pairs into one group', async () => {
    // Neighbours are close to each other, while the two ends are not.
    const chain: Item[] = Array.from({ length: 200 }, (_, n) => ({
      path: `src/f${String(n).padStart(3, '0')}.ts`,
      vector: [Math.cos(n / 100), Math.sin(n / 100), 0],
    }));
    const result = await duplicates(await setup(chain));
    expect(result.groups.map((group) => group.size)).toEqual([200]);
  });

  it('returns nothing for an empty index', async () => {
    expect(await duplicates(await setup([]))).toMatchObject({ groups: [], scanned: 0, total: 0 });
  });

  it.each([0, 51, 1.5, Number.NaN])('rejects limit %s', async (limit) => {
    await expect(duplicates(await setup([A]), { limit })).rejects.toThrow(
      `limit must be an integer from 1 to ${MAX_DUPLICATE_GROUPS}`,
    );
  });

  it.each([-0.1, 1.1, Number.NaN, Infinity])('rejects min score %s', async (minScore) => {
    await expect(duplicates(await setup([A]), { minScore })).rejects.toThrow(
      'min_score must be a number from 0 to 1',
    );
  });

  it('checks the range before it looks at the index', async () => {
    await expect(duplicates(await setup([]), { limit: 0 })).rejects.toThrow(RangeError);
  });
});

describe('formatDuplicateCode', () => {
  const base: DuplicateCode = {
    groups: [],
    total: 0,
    pairs: 0,
    scanned: 40,
    truncated: false,
    minScore: 0.95,
  };
  const member = (path: string, startLine: number, name?: string, parent?: string) => ({
    path,
    language: 'typescript' as const,
    ...(name === undefined ? {} : { name }),
    kind: parent === undefined ? ('function' as const) : ('method' as const),
    ...(parent === undefined ? {} : { parent }),
    startLine,
    endLine: startLine + 6,
  });

  it('lists each group with its score range and members', () => {
    const text = formatDuplicateCode({
      ...base,
      total: 2,
      pairs: 3,
      groups: [
        {
          members: [member('src/a.ts', 3, 'loadConfig'), member('src/b.ts', 10, 'read', 'Cfg')],
          size: 2,
          topScore: 0.998,
          lowScore: 0.991,
        },
        {
          members: [member('src/c.ts', 1), member('src/d.ts', 2)],
          size: 2,
          topScore: 0.97,
          lowScore: 0.97,
        },
      ],
    });
    expect(text.split('\n')).toEqual([
      'Duplicate code: 2 groups (3 pairs) among 40 chunks, min score 0.95',
      'Group 1: 2 chunks, score 0.991-0.998',
      '  src/a.ts:3-9  function loadConfig',
      '  src/b.ts:10-16  method Cfg.read',
      'Group 2: 2 chunks, score 0.970',
      '  src/c.ts:1-7  function',
      '  src/d.ts:2-8  function',
      'Scores come from embeddings, so a high score means near-identical meaning; read both before merging them.',
    ]);
  });

  it('says how many members are not shown', () => {
    const text = formatDuplicateCode({
      ...base,
      total: 1,
      pairs: 1,
      groups: [{ members: [member('src/a.ts', 1)], size: 4, topScore: 0.99, lowScore: 0.96 }],
    });
    expect(text).toContain('  ... and 3 more');
  });

  it('says when there was nothing to compare', () => {
    const text = formatDuplicateCode({ ...base, scanned: 0 });
    expect(text).toContain(
      'No chunks with stored vectors matched the filter, so nothing could be compared.',
    );
  });

  it('says clearly when no pair reaches the min score', () => {
    const text = formatDuplicateCode(base);
    expect(text).toContain('No pair of chunks reaches the min score of 0.95.');
    expect(text).not.toContain('Group 1');
  });

  it('uses singular nouns and adds a truncation note', () => {
    const text = formatDuplicateCode({ ...base, total: 1, pairs: 1, truncated: true });
    expect(text).toContain('1 group (1 pair)');
    expect(text).toContain(`... truncated: at most ${MAX_SCANNED_CHUNKS} chunks are compared`);
    expect(formatDuplicateCode(base)).not.toContain('truncated');
  });
});
