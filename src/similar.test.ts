import { describe, expect, it } from 'vitest';
import type { Chunk } from './chunker/types.js';
import { UnknownFileError } from './deps.js';
import { UnknownSymbolError } from './impact.js';
import {
  DEFAULT_MIN_SCORE,
  findSimilarCode,
  formatSimilarCode,
  MAX_SIMILAR_LIMIT,
  MAX_SOURCE_CHUNKS,
  type SimilarCode,
  type SimilarCodeInput,
} from './similar.js';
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
  // Chunks without a vector are stored under a different id, so their own id has no vector.
  const missing = items.filter((_, i) => skipVectorFor.includes(i));
  for (const i of missing) {
    const chunk = makeChunk(i.path, i.chunk);
    await store.upsert([{ ...stored({ ...chunk, hash: 'other' }, i.vector), chunk }]);
  }
  return store;
}

function similar(store: InMemoryVectorStore, input: Partial<SimilarCodeInput> = {}) {
  return findSimilarCode(store, { path: 'src/a.ts', minScore: 0, ...input });
}

const A_LOAD: Item = {
  path: 'src/a.ts',
  vector: [1, 0, 0],
  chunk: { name: 'loadConfig', startLine: 3, endLine: 18 },
};
const A_LOGIN: Item = {
  path: 'src/a.ts',
  vector: [0, 1, 0],
  chunk: { name: 'login', parent: 'AuthService', kind: 'method', startLine: 20, endLine: 30 },
};
const B_PARSE: Item = {
  path: 'src/b.ts',
  vector: [1, 0.3, 0],
  chunk: { name: 'parseConfig', startLine: 10, endLine: 24 },
};
const C_SIGN: Item = {
  path: 'lib/c.py',
  vector: [0.2, 1, 0],
  chunk: { name: 'sign_in', language: 'python', startLine: 1, endLine: 5 },
};
const D_OTHER: Item = {
  path: 'src/d.ts',
  vector: [0, 0, 1],
  chunk: { name: 'unrelated', startLine: 1, endLine: 2 },
};

describe('findSimilarCode', () => {
  it('compares every chunk of the file and ranks matches by score', async () => {
    const store = await setup([A_LOAD, A_LOGIN, B_PARSE, C_SIGN, D_OTHER]);
    const result = await similar(store);
    expect(result).toMatchObject({ path: 'src/a.ts', sources: 2, total: 3, truncated: false });
    expect(result.matches.map((m) => `${m.path}:${m.startLine}`)).toEqual([
      'lib/c.py:1',
      'src/b.ts:10',
      'src/d.ts:1',
    ]);
    expect(result.matches[0]).toEqual({
      path: 'lib/c.py',
      language: 'python',
      name: 'sign_in',
      kind: 'function',
      startLine: 1,
      endLine: 5,
      score: 0.981,
      similarTo: { name: 'login', parent: 'AuthService', startLine: 20, endLine: 30 },
    });
    expect(result.matches[1]?.similarTo).toEqual({ name: 'loadConfig', startLine: 3, endLine: 18 });
    expect(result.matches[1]?.score).toBe(0.958);
  });

  it('uses the default min score of 0.8', async () => {
    const store = await setup([A_LOAD, B_PARSE, D_OTHER]);
    const result = await findSimilarCode(store, { path: 'src/a.ts' });
    expect(result.minScore).toBe(DEFAULT_MIN_SCORE);
    expect(result.matches.map((m) => m.path)).toEqual(['src/b.ts']);
    expect(result.total).toBe(1);
  });

  it('cuts matches below the min score', async () => {
    const store = await setup([A_LOAD, B_PARSE, D_OTHER]);
    const result = await similar(store, { minScore: 0.96 });
    expect(result.matches).toEqual([]);
    expect(result.total).toBe(0);
    expect((await similar(store, { minScore: 0.95 })).matches).toHaveLength(1);
  });

  it('names a one-line match by its first symbol', async () => {
    const run = { name: 'run', parent: 'Base', kind: 'method', ordinal: 1 } as const;
    const store = await setup([
      A_LOAD,
      { path: 'src/z.ts', vector: [1, 0, 0], chunk: run },
      { path: 'src/z.ts', vector: [1, 0, 0], chunk: { name: 'Base', kind: 'class' } },
    ]);
    expect((await similar(store)).matches.map((m) => m.name)).toEqual(['Base']);
  });

  it('compares only one symbol in symbol mode', async () => {
    const store = await setup([A_LOAD, A_LOGIN, B_PARSE, C_SIGN]);
    const result = await similar(store, { symbol: 'loadConfig' });
    expect(result).toMatchObject({ symbol: 'loadConfig', sources: 1 });
    expect(result.matches.map((m) => m.path)).toEqual(['src/b.ts', 'lib/c.py']);
    expect(result.matches.every((m) => m.similarTo.name === 'loadConfig')).toBe(true);
  });

  it('accepts a bare method name and Parent.name', async () => {
    const store = await setup([A_LOAD, A_LOGIN, B_PARSE, C_SIGN]);
    const dotted = await similar(store, { symbol: 'AuthService.login' });
    expect(dotted.sources).toBe(1);
    expect(dotted.matches[0]?.path).toBe('lib/c.py');
    expect(await similar(store, { symbol: 'login' })).toEqual({
      ...dotted,
      symbol: 'login',
    });
  });

  it('drops matches in the source file unless includeSameFile is set', async () => {
    const sibling: Item = {
      path: 'src/a.ts',
      vector: [1, 0.1, 0],
      chunk: { name: 'sibling', startLine: 40, endLine: 50 },
    };
    const store = await setup([A_LOAD, sibling, B_PARSE]);
    expect((await similar(store, { symbol: 'loadConfig' })).matches.map((m) => m.path)).toEqual([
      'src/b.ts',
    ]);
    const included = await similar(store, { symbol: 'loadConfig', includeSameFile: true });
    expect(included.matches.map((m) => `${m.path}:${m.startLine}`)).toEqual([
      'src/a.ts:40',
      'src/b.ts:10',
    ]);
  });

  it('never returns a source chunk as its own match', async () => {
    const store = await setup([A_LOAD, A_LOGIN]);
    const result = await similar(store, { includeSameFile: true });
    expect(result.matches.map((m) => m.startLine)).toEqual([]);
  });

  it('filters by scope and language', async () => {
    const store = await setup([A_LOAD, B_PARSE, C_SIGN]);
    expect((await similar(store, { scope: 'lib/' })).matches.map((m) => m.path)).toEqual([
      'lib/c.py',
    ]);
    expect((await similar(store, { scope: './src/' })).matches.map((m) => m.path)).toEqual([
      'src/b.ts',
    ]);
    expect((await similar(store, { language: 'python' })).matches.map((m) => m.path)).toEqual([
      'lib/c.py',
    ]);
  });

  it('reads a scope without a trailing slash as a whole directory', async () => {
    const store = await setup([
      A_LOAD,
      { path: 'lib/x.ts', vector: [1, 0, 0] },
      { path: 'libx/y.ts', vector: [1, 0, 0] },
    ]);
    expect((await similar(store, { scope: 'lib' })).matches.map((m) => m.path)).toEqual([
      'lib/x.ts',
    ]);
  });

  it('finds matches outside the file when many other chunks of the file are closer', async () => {
    const crowd: Item[] = Array.from({ length: 40 }, (_, n) => ({
      path: 'src/a.ts',
      vector: [1, 0, 0],
      chunk: { name: `helper${n}`, startLine: 100 + n * 10 },
    }));
    const store = await setup([A_LOAD, ...crowd, { path: 'src/far.ts', vector: [1, 0.2, 0] }]);
    const result = await similar(store, { symbol: 'loadConfig', limit: 1 });
    expect(result.matches.map((m) => m.path)).toEqual(['src/far.ts']);
  });

  it('keeps the best score and the source it came from when sources share a target', async () => {
    const target: Item = {
      path: 'src/b.ts',
      vector: [0.1, 1, 0],
      chunk: { name: 'both', startLine: 5, endLine: 9 },
    };
    const store = await setup([A_LOAD, A_LOGIN, target]);
    const result = await similar(store);
    expect(result.total).toBe(1);
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]?.similarTo.name).toBe('login');
    expect(result.matches[0]?.score).toBe(0.995);
  });

  it('breaks score ties by path, then start line', async () => {
    const items: Item[] = [
      A_LOAD,
      { path: 'src/z.ts', vector: [1, 0, 0], chunk: { startLine: 1 } },
      { path: 'src/b.ts', vector: [1, 0, 0], chunk: { startLine: 9 } },
      { path: 'src/b.ts', vector: [1, 0, 0], chunk: { startLine: 2 } },
    ];
    const result = await similar(await setup(items));
    expect(result.matches.map((m) => `${m.path}:${m.startLine}`)).toEqual([
      'src/b.ts:2',
      'src/b.ts:9',
      'src/z.ts:1',
    ]);
  });

  it('cuts to the limit and reports the total and truncation', async () => {
    const targets: Item[] = [1, 2, 3, 4].map((n) => ({
      path: `src/t${n}.ts`,
      vector: [1, n / 10, 0],
    }));
    const store = await setup([A_LOAD, ...targets]);
    const result = await similar(store, { limit: 2 });
    expect(result.matches.map((m) => m.path)).toEqual(['src/t1.ts', 'src/t2.ts']);
    expect(result).toMatchObject({ total: 4, truncated: true });
    expect(await similar(store, { limit: 4 })).toMatchObject({ total: 4, truncated: false });
  });

  it('compares at most MAX_SOURCE_CHUNKS chunks and says so', async () => {
    const sources: Item[] = Array.from({ length: MAX_SOURCE_CHUNKS + 5 }, (_, i) => ({
      path: 'src/a.ts',
      vector: [1, 0, 0],
      chunk: { startLine: i + 1 },
    }));
    const store = await setup([...sources, B_PARSE]);
    const result = await similar(store);
    expect(result.sources).toBe(MAX_SOURCE_CHUNKS);
    expect(result.truncated).toBe(true);
    expect(result.matches).toHaveLength(1);
    const exact = await setup([...sources.slice(0, MAX_SOURCE_CHUNKS), B_PARSE]);
    expect((await similar(exact)).truncated).toBe(false);
  });

  it('skips source chunks that have no stored vector', async () => {
    const store = await setup([A_LOAD, A_LOGIN, B_PARSE, C_SIGN], [1]);
    const result = await similar(store);
    expect(result.sources).toBe(1);
    expect(result.matches.map((m) => m.path)).toEqual(['src/b.ts', 'lib/c.py']);
  });

  it('reports no sources when no source chunk has a vector', async () => {
    const store = await setup([A_LOAD, B_PARSE], [0]);
    expect(await similar(store)).toMatchObject({ sources: 0, matches: [], total: 0 });
  });

  it('throws UnknownFileError for a file that is not indexed', async () => {
    const store = await setup([A_LOAD]);
    await expect(similar(store, { path: 'src/none.ts' })).rejects.toThrow(UnknownFileError);
    await expect(similar(store, { path: 'src/none.ts' })).rejects.toThrow(
      'src/none.ts is not indexed',
    );
    await expect(similar(store, { path: '.' })).rejects.toThrow(UnknownFileError);
  });

  it('normalises the path', async () => {
    const store = await setup([A_LOAD, B_PARSE]);
    expect((await similar(store, { path: './src\\a.ts' })).path).toBe('src/a.ts');
  });

  it('throws UnknownSymbolError and lists the symbols of the file', async () => {
    const store = await setup([A_LOAD, A_LOGIN]);
    const error = await similar(store, { symbol: 'nothing' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnknownSymbolError);
    expect((error as Error).message).toBe(
      'Symbol "nothing" is not defined in src/a.ts. Symbols in this file: loadConfig, AuthService.login',
    );
    const fileOnly = await setup([
      { path: 'src/a.ts', vector: [1, 0, 0], chunk: { kind: 'file' } },
    ]);
    await expect(similar(fileOnly, { symbol: 'fn' })).rejects.toThrow('It has no symbol chunks.');
  });

  it('treats a blank symbol as no symbol', async () => {
    const store = await setup([A_LOAD, B_PARSE]);
    expect((await similar(store, { symbol: '  ' })).symbol).toBeUndefined();
  });

  it.each([0, 51, 1.5, Number.NaN])('rejects limit %s', async (limit) => {
    const store = await setup([A_LOAD]);
    await expect(similar(store, { limit })).rejects.toThrow(
      `limit must be an integer from 1 to ${MAX_SIMILAR_LIMIT}`,
    );
  });

  it.each([-0.1, 1.1, Number.NaN, Infinity])('rejects min score %s', async (minScore) => {
    const store = await setup([A_LOAD]);
    await expect(similar(store, { minScore })).rejects.toThrow('min_score must be a number');
  });

  it('checks the range before it looks at the index', async () => {
    const store = await setup([]);
    await expect(similar(store, { limit: 0 })).rejects.toThrow(RangeError);
  });
});

describe('formatSimilarCode', () => {
  const base: SimilarCode = {
    path: 'src/a.ts',
    sources: 2,
    matches: [],
    total: 0,
    truncated: false,
    minScore: 0.8,
  };

  it('lists the matches with the part of the file they resemble', () => {
    const text = formatSimilarCode({
      ...base,
      matches: [
        {
          path: 'src/b.ts',
          language: 'typescript',
          name: 'parseConfig',
          kind: 'function',
          startLine: 10,
          endLine: 24,
          score: 0.934,
          similarTo: { name: 'loadConfig', startLine: 3, endLine: 18 },
        },
        {
          path: 'src/c.ts',
          language: 'typescript',
          name: 'sign',
          kind: 'method',
          parent: 'Auth',
          startLine: 1,
          endLine: 2,
          score: 0.9,
          similarTo: { name: 'login', parent: 'AuthService', startLine: 20, endLine: 30 },
        },
      ],
      total: 2,
    });
    expect(text.split('\n')).toEqual([
      'Similar to src/a.ts: 2 chunks compared, min score 0.8',
      'Matches (2 of 2):',
      '  0.934  src/b.ts:10-24  function parseConfig (like loadConfig 3-18)',
      '  0.900  src/c.ts:1-2  method Auth.sign (like AuthService.login 20-30)',
      'Scores come from embeddings, so a high score means similar meaning, not a proven duplicate.',
    ]);
  });

  it('names the symbol in the header', () => {
    const text = formatSimilarCode({ ...base, sources: 1, symbol: 'AuthService.login' });
    expect(text.split('\n')[0]).toBe(
      'Similar to AuthService.login in src/a.ts: 1 chunk compared, min score 0.8',
    );
  });

  it('says clearly when nothing reaches the min score', () => {
    const text = formatSimilarCode(base);
    expect(text).toContain('Nothing else in the index reaches the min score of 0.8.');
    expect(text).not.toContain('Matches (');
  });

  it('says when there was nothing to compare', () => {
    expect(formatSimilarCode({ ...base, sources: 0 })).toContain('No stored vectors were found');
  });

  it('adds a truncation note', () => {
    const text = formatSimilarCode({ ...base, truncated: true });
    expect(text).toContain(`... truncated: at most ${MAX_SOURCE_CHUNKS} chunks`);
    expect(formatSimilarCode(base)).not.toContain('truncated');
  });
});
