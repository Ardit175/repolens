import { describe, expect, it } from 'vitest';
import type { Chunk, SymbolKind } from './chunker/types.js';
import {
  formatSymbolContext,
  getSymbolContext,
  MAX_CALLEE_DEFINITIONS,
  type SymbolContext,
  type SymbolContextInput,
} from './context.js';
import { AmbiguousSymbolError, SymbolNotFoundError } from './symbols.js';
import { InMemoryGraphStore } from './graph/store.js';
import type { GraphEdge } from './graph/types.js';
import { loadFileLinks } from './map/links.js';
import { chunkId, InMemoryVectorStore } from './store/index.js';

interface SymbolSpec {
  name: string;
  kind?: SymbolKind;
  start: number;
  end: number;
  parent?: string;
}

interface CallSpec {
  path: string;
  target: string;
  line: number;
  from?: string;
  fromParent?: string;
}

interface Layout {
  /** Indexed files: path to its symbols (a file chunk is added when the list is empty). */
  files: Record<string, SymbolSpec[]>;
  /** Imports as [path, module]. */
  imports?: Array<[string, string]>;
  calls?: CallSpec[];
}

const sym = (name: string, start = 5, end = 10, extra: Partial<SymbolSpec> = {}): SymbolSpec => ({
  name,
  start,
  end,
  ...extra,
});

async function setup(layout: Layout) {
  const store = new InMemoryVectorStore();
  await store.ensureCollection(2);
  for (const [path, symbols] of Object.entries(layout.files)) {
    const chunks: Chunk[] =
      symbols.length === 0
        ? [
            {
              path,
              language: 'unknown',
              name: path,
              kind: 'file',
              startLine: 1,
              endLine: 50,
              content: 'whole file',
              hash: path,
            },
          ]
        : symbols.map((s) => ({
            path,
            language: path.endsWith('.go') ? 'go' : 'typescript',
            name: s.name,
            kind: s.kind ?? 'function',
            ...(s.parent !== undefined ? { parent: s.parent } : {}),
            startLine: s.start,
            endLine: s.end,
            content: `code of ${s.parent ?? ''}.${s.name}`,
            hash: `${path}:${s.parent ?? ''}.${s.name}:${s.start}`,
          }));
    await store.upsert(chunks.map((chunk) => ({ id: chunkId(chunk), chunk, vector: [1, 0] })));
  }
  const graph = new InMemoryGraphStore();
  const byPath = new Map<string, GraphEdge[]>();
  const add = (path: string, edge: GraphEdge) =>
    byPath.set(path, [...(byPath.get(path) ?? []), edge]);
  for (const [path, module] of layout.imports ?? []) {
    add(path, { path, language: 'typescript', kind: 'import', target: '*', module, line: 1 });
  }
  for (const call of layout.calls ?? []) {
    add(call.path, {
      path: call.path,
      language: 'typescript',
      kind: 'call',
      target: call.target,
      line: call.line,
      ...(call.from === undefined ? {} : { from: call.from }),
      ...(call.fromParent === undefined ? {} : { fromParent: call.fromParent }),
    });
  }
  for (const [path, edges] of byPath) await graph.replaceFile(path, 'h', edges);
  return { store, graph };
}

async function run(layout: Layout, input: SymbolContextInput): Promise<SymbolContext> {
  const { store, graph } = await setup(layout);
  return getSymbolContext(store, graph, input);
}

const call = (path: string, target: string, line: number, from?: string): CallSpec => ({
  path,
  target,
  line,
  ...(from === undefined ? {} : { from }),
});

describe('getSymbolContext resolution', () => {
  const layout: Layout = {
    files: {
      'src/a.ts': [sym('load', 5, 10), sym('run', 12, 20, { kind: 'method', parent: 'Runner' })],
      'src/b.ts': [sym('run', 3, 8, { kind: 'method', parent: 'Other' })],
    },
  };

  it('finds a plain name and returns its definition', async () => {
    const result = await run(layout, { name: ' load ' });
    expect(result.definition).toEqual({
      path: 'src/a.ts',
      name: 'load',
      kind: 'function',
      language: 'typescript',
      startLine: 5,
      endLine: 10,
      content: 'code of .load',
    });
    expect(result.overloads).toBe(0);
    expect(result.truncated).toBe(false);
  });

  it('picks a method with Parent.name and keeps the parent', async () => {
    const result = await run(layout, { name: 'Runner.run' });
    expect(result.definition).toMatchObject({ path: 'src/a.ts', parent: 'Runner', name: 'run' });
    const other = await run(layout, { name: 'Other.run', path: './src/b.ts' });
    expect(other.definition.path).toBe('src/b.ts');
  });

  it('uses the path to choose between files', async () => {
    const result = await run(layout, { name: 'run', path: 'src/b.ts' });
    expect(result.definition).toMatchObject({ path: 'src/b.ts', parent: 'Other' });
  });

  it('treats a lone dot or the root path as no filter', async () => {
    const result = await run(layout, { name: 'load', path: '.' });
    expect(result.definition.path).toBe('src/a.ts');
    const dotted = await run(layout, { name: '.load' }).catch((error: unknown) => error);
    expect(dotted).toBeInstanceOf(SymbolNotFoundError);
  });

  it('reports a symbol that is not indexed', async () => {
    await expect(run(layout, { name: 'nothing' })).rejects.toThrow(
      new SymbolNotFoundError(
        'Symbol "nothing" is not indexed. Use search_code to find the right name.',
      ),
    );
    await expect(run(layout, { name: 'Runner.nothing', path: 'src/a.ts' })).rejects.toThrow(
      'Symbol "Runner.nothing" is not indexed in src/a.ts. Use search_code',
    );
    await expect(run(layout, { name: 'src/a.ts' })).rejects.toBeInstanceOf(SymbolNotFoundError);
  });

  it('refuses an ambiguous name and lists where it is defined', async () => {
    const error = await run(layout, { name: 'run' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AmbiguousSymbolError);
    expect((error as Error).message).toBe(
      'Symbol "run" is defined in 2 files: src/a.ts:12 Runner.run, src/b.ts:3 Other.run. Pass path to pick one.',
    );
  });

  it('lists at most ten places of an ambiguous name', async () => {
    const files: Record<string, SymbolSpec[]> = {};
    for (let i = 0; i < 12; i++) files[`src/f${String(i).padStart(2, '0')}.ts`] = [sym('dup')];
    const error = await run({ files }, { name: 'dup' }).catch((e: unknown) => e);
    const message = (error as Error).message;
    expect(message).toContain('defined in 12 files');
    expect(message).toContain('src/f09.ts:5 dup, ...');
    expect(message).not.toContain('src/f10.ts');
  });

  it('takes the first overload in the file and counts the others', async () => {
    const result = await run(
      { files: { 'src/a.ts': [sym('load', 30, 40), sym('load', 5, 10), sym('load', 15, 20)] } },
      { name: 'load' },
    );
    expect(result.definition.startLine).toBe(5);
    expect(result.overloads).toBe(2);
  });
});

describe('getSymbolContext callees', () => {
  const layout: Layout = {
    files: {
      'src/main.ts': [sym('main', 5, 30), sym('local', 40, 45)],
      'src/dep.ts': [sym('imported', 1, 4), sym('shared', 6, 9)],
      'src/far.ts': [sym('farAway', 1, 4), sym('shared', 6, 9)],
      'src/many1.ts': [sym('many')],
      'src/many2.ts': [sym('many')],
      'src/many3.ts': [sym('many')],
      'src/many4.ts': [sym('many')],
    },
    imports: [['src/main.ts', './dep']],
    calls: [
      call('src/main.ts', 'imported', 12),
      call('src/main.ts', 'local', 7),
      call('src/main.ts', 'imported', 9),
      call('src/main.ts', 'farAway', 15),
      call('src/main.ts', 'missing', 20),
      call('src/main.ts', 'many', 21),
      call('src/main.ts', 'shared', 22),
      call('src/main.ts', 'outside', 35),
    ],
  };

  it('groups calls by target in order of first line with their links', async () => {
    const result = await run(layout, { name: 'main' });
    expect(result.callees.map((c) => [c.name, c.line, c.calls, c.link])).toEqual([
      ['local', 7, 1, 'same-file'],
      ['imported', 9, 2, 'imported'],
      ['farAway', 15, 1, 'name-only'],
      ['missing', 20, 1, 'unresolved'],
      ['many', 21, 1, 'name-only'],
      ['shared', 22, 1, 'imported'],
    ]);
    expect(result.counts.callees).toBe(6);
  });

  it('lists the definitions a call resolves to', async () => {
    const result = await run(layout, { name: 'main' });
    const byName = Object.fromEntries(result.callees.map((c) => [c.name, c]));
    expect(byName.local?.definitions).toEqual([
      { path: 'src/main.ts', qualified: 'local', startLine: 40, endLine: 45 },
    ]);
    expect(byName.imported?.definitions[0]?.path).toBe('src/dep.ts');
    expect(byName.shared?.definitions.map((d) => d.path)).toEqual(['src/dep.ts']);
    expect(byName.shared?.definitionCount).toBe(1);
    expect(byName.missing).toMatchObject({ definitions: [], definitionCount: 0 });
  });

  it('shows at most three definitions and counts them all', async () => {
    const result = await run(layout, { name: 'main' });
    const many = result.callees.find((c) => c.name === 'many')!;
    expect(many.definitions).toHaveLength(MAX_CALLEE_DEFINITIONS);
    expect(many.definitionCount).toBe(4);
    expect(many.definitions.map((d) => d.path)).toEqual([
      'src/many1.ts',
      'src/many2.ts',
      'src/many3.ts',
    ]);
  });

  it('prefers the same file over an import and an import over other files', async () => {
    const result = await run(
      {
        files: {
          'src/main.ts': [sym('main', 1, 10), sym('twin', 20, 25)],
          'src/dep.ts': [sym('twin', 1, 3)],
        },
        imports: [['src/main.ts', './dep']],
        calls: [call('src/main.ts', 'twin', 3)],
      },
      { name: 'main' },
    );
    expect(result.callees[0]).toMatchObject({ link: 'same-file', definitionCount: 1 });
  });

  it('resolves a recursive call to the symbol itself', async () => {
    const result = await run(
      { files: { 'src/a.ts': [sym('walk', 1, 10)] }, calls: [call('src/a.ts', 'walk', 5)] },
      { name: 'walk' },
    );
    expect(result.callees).toMatchObject([
      {
        name: 'walk',
        link: 'same-file',
        definitions: [{ path: 'src/a.ts', qualified: 'walk', startLine: 1 }],
      },
    ]);
  });
});

describe('getSymbolContext callers', () => {
  const layout: Layout = {
    files: {
      'src/db.ts': [sym('open', 5, 20), sym('helper', 30, 35)],
      'src/direct.ts': [],
      'src/second.ts': [],
      'src/third.ts': [],
      'src/far.ts': [],
      'src/db.test.ts': [],
    },
    imports: [
      ['src/direct.ts', './db'],
      ['src/second.ts', './direct'],
      ['src/third.ts', './second'],
      ['src/db.test.ts', './db'],
    ],
    calls: [
      call('src/far.ts', 'open', 3, 'faraway'),
      { ...call('src/third.ts', 'open', 8, 'deep'), fromParent: 'Deep' },
      call('src/second.ts', 'open', 2, 'mid'),
      call('src/direct.ts', 'open', 9),
      call('src/direct.ts', 'open', 4, 'early'),
      call('src/db.ts', 'open', 32, 'helper'),
      call('src/db.ts', 'open', 12, 'open'),
      call('src/db.test.ts', 'open', 6, 'test'),
    ],
  };

  it('excludes recursion and test files and orders by link, depth, path and line', async () => {
    const result = await run(layout, { name: 'open' });
    expect(result.callers.map((c) => [c.path, c.line, c.link, c.importDepth])).toEqual([
      ['src/db.ts', 32, 'same-file', undefined],
      ['src/direct.ts', 4, 'imported', 1],
      ['src/direct.ts', 9, 'imported', 1],
      ['src/second.ts', 2, 'imported', 2],
      ['src/third.ts', 8, 'imported', 3],
      ['src/far.ts', 3, 'name-only', undefined],
    ]);
    expect(result.counts).toMatchObject({ callers: 6, callerFiles: 5 });
  });

  it('carries the calling symbol and its parent', async () => {
    const result = await run(layout, { name: 'open' });
    expect(result.callers.find((c) => c.path === 'src/third.ts')).toMatchObject({
      from: 'deep',
      fromParent: 'Deep',
    });
    expect(result.callers.find((c) => c.line === 9)).not.toHaveProperty('from');
  });

  it('only counts importers within depth', async () => {
    const result = await run(layout, { name: 'open', depth: 2 });
    const third = result.callers.find((c) => c.path === 'src/third.ts');
    expect(third).toMatchObject({ link: 'name-only' });
    expect(third).not.toHaveProperty('importDepth');
  });

  it('accepts links loaded by the caller', async () => {
    const { store, graph } = await setup(layout);
    const links = await loadFileLinks(store, graph);
    const result = await getSymbolContext(store, graph, { name: 'open', links });
    expect(result.counts.callers).toBe(6);
  });
});

describe('getSymbolContext tests', () => {
  it('tells tests that import the file from tests that only share the name', async () => {
    const result = await run(
      {
        files: {
          'src/db.ts': [sym('open')],
          'src/a.test.ts': [],
          'src/b.test.ts': [],
          'src/c.test.ts': [],
        },
        imports: [['src/b.test.ts', './db']],
        calls: [
          call('src/c.test.ts', 'open', 1),
          call('src/b.test.ts', 'open', 1),
          call('src/b.test.ts', 'open', 2),
          call('src/a.test.ts', 'open', 3),
        ],
      },
      { name: 'open' },
    );
    expect(result.tests).toEqual([
      { path: 'src/b.test.ts', calls: 2, evidence: 'imported' },
      { path: 'src/a.test.ts', calls: 1, evidence: 'name-only' },
      { path: 'src/c.test.ts', calls: 1, evidence: 'name-only' },
    ]);
    expect(result.counts).toMatchObject({ tests: 3, callers: 0, callerFiles: 0 });
  });

  it('counts a Go test in the same directory as imported', async () => {
    const result = await run(
      {
        files: { 'pkg/db.go': [sym('Open')], 'pkg/db_test.go': [], 'other/db_test.go': [] },
        calls: [call('pkg/db_test.go', 'Open', 4), call('other/db_test.go', 'Open', 4)],
      },
      { name: 'Open' },
    );
    expect(result.tests).toEqual([
      { path: 'pkg/db_test.go', calls: 1, evidence: 'imported' },
      { path: 'other/db_test.go', calls: 1, evidence: 'name-only' },
    ]);
  });

  it('ignores calls from the symbol file when it is a test file', async () => {
    const result = await run(
      {
        files: { 'src/a.test.ts': [sym('helper')] },
        calls: [call('src/a.test.ts', 'helper', 30)],
      },
      { name: 'helper' },
    );
    expect(result.tests).toEqual([]);
    expect(result.counts.callers).toBe(0);
  });
});

describe('getSymbolContext limits and validation', () => {
  const layout: Layout = {
    files: {
      'src/main.ts': [sym('main', 1, 30)],
      'src/c1.ts': [sym('one')],
      'src/c2.ts': [sym('two')],
      'src/a.test.ts': [],
      'src/b.test.ts': [],
    },
    calls: [
      call('src/main.ts', 'one', 2),
      call('src/main.ts', 'two', 3),
      call('src/c1.ts', 'main', 1),
      call('src/c2.ts', 'main', 1),
      call('src/a.test.ts', 'main', 1),
      call('src/b.test.ts', 'main', 1),
    ],
  };

  it('cuts every list to the limit and flags the truncation', async () => {
    const result = await run(layout, { name: 'main', limit: 1 });
    expect(result.callees).toHaveLength(1);
    expect(result.callers).toHaveLength(1);
    expect(result.tests).toHaveLength(1);
    expect(result.counts).toEqual({ callees: 2, callers: 2, callerFiles: 2, tests: 2 });
    expect(result.truncated).toBe(true);
  });

  it('is not truncated when each list fits', async () => {
    const result = await run(layout, { name: 'main', limit: 2 });
    expect(result.truncated).toBe(false);
  });

  it('flags truncation when only one list is cut', async () => {
    const result = await run(
      { ...layout, calls: [...layout.calls!, call('src/c2.ts', 'main', 5)] },
      { name: 'main', limit: 2 },
    );
    expect(result.callers).toHaveLength(2);
    expect(result.truncated).toBe(true);
  });

  it.each([
    [{ name: '  ' }, 'name must not be empty'],
    [{ name: 'main', depth: 0 }, 'depth must be an integer from 1 to 5'],
    [{ name: 'main', depth: 6 }, 'depth must be an integer from 1 to 5'],
    [{ name: 'main', depth: 1.5 }, 'depth must be an integer from 1 to 5'],
    [{ name: 'main', limit: 0 }, 'limit must be an integer from 1 to 50'],
    [{ name: 'main', limit: 51 }, 'limit must be an integer from 1 to 50'],
  ])('rejects %j', async (input, message) => {
    await expect(run(layout, input)).rejects.toThrow(new RangeError(message));
  });

  it('does not change the stores', async () => {
    const { store, graph } = await setup(layout);
    const before = JSON.stringify([
      await store.findChunks({ limit: 1000 }),
      await graph.findEdges({ limit: 1000 }),
    ]);
    await getSymbolContext(store, graph, { name: 'main' });
    const after = JSON.stringify([
      await store.findChunks({ limit: 1000 }),
      await graph.findEdges({ limit: 1000 }),
    ]);
    expect(after).toBe(before);
  });
});

describe('formatSymbolContext', () => {
  it('renders the code, callees, callers and tests', async () => {
    const result = await run(
      {
        files: {
          'src/db.ts': [
            sym('open', 5, 20, { kind: 'method', parent: 'Db' }),
            sym('open', 30, 35, { kind: 'method', parent: 'Db' }),
            sym('helper', 40, 44),
          ],
          'src/app.ts': [],
          'src/db.test.ts': [],
          'src/x1.ts': [sym('wide')],
          'src/x2.ts': [sym('wide')],
          'src/x3.ts': [sym('wide')],
          'src/x4.ts': [sym('wide')],
        },
        imports: [['src/db.test.ts', './db']],
        calls: [
          call('src/db.ts', 'helper', 6),
          call('src/db.ts', 'helper', 7),
          call('src/db.ts', 'wide', 8),
          call('src/db.ts', 'gone', 9),
          { ...call('src/app.ts', 'open', 12, 'start'), fromParent: 'App' },
          call('src/app.ts', 'open', 14),
          call('src/db.test.ts', 'open', 3),
        ],
      },
      { name: 'Db.open' },
    );
    expect(formatSymbolContext(result)).toBe(
      [
        'src/db.ts:5-20  Db.open (method, typescript), 1 overload in this file',
        '```',
        'code of Db.open',
        '```',
        'Calls (3):',
        '  line 6  helper (2 calls)  same-file  src/db.ts:40-44 helper',
        '  line 8  wide  name-only  src/x1.ts:5-10 wide, src/x2.ts:5-10 wide, src/x3.ts:5-10 wide and 1 more',
        '  line 9  gone  unresolved',
        'Called from (2 call sites in 1 file):',
        '  src/app.ts:12  in App.start  name-only',
        '  src/app.ts:14  name-only',
        'Tests (1):',
        '  src/db.test.ts  1 call  imported',
        'Calls are matched by name; name-only links may point at a different symbol with the same name.',
      ].join('\n'),
    );
  });

  it('shows imported callers with their depth, (none) for empty sections and the limit hint', async () => {
    const result = await run(
      {
        files: { 'src/a.ts': [sym('a', 1, 5)], 'src/b.ts': [], 'src/c.ts': [] },
        imports: [['src/b.ts', './a']],
        calls: [call('src/b.ts', 'a', 2, 'useA'), call('src/c.ts', 'a', 2)],
      },
      { name: 'a', limit: 1 },
    );
    const text = formatSymbolContext(result);
    expect(text).toContain('  src/b.ts:2  in useA  imported (depth 1)');
    expect(text).toContain('Called from (2 call sites in 2 files):');
    expect(text).toContain('  ... more, raise limit');
    expect(text).toContain('Calls (0):\n  (none)');
    expect(text).toContain('Tests (0):\n  (none)');
    expect(text).not.toContain('overload');
  });

  it('writes several overloads in the plural', async () => {
    const result = await run(
      { files: { 'src/a.ts': [sym('a', 1, 5), sym('a', 6, 9), sym('a', 10, 12)] } },
      { name: 'a' },
    );
    expect(formatSymbolContext(result).split('\n')[0]).toBe(
      'src/a.ts:1-5  a (function, typescript), 2 overloads in this file',
    );
  });
});
