import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BRIEF_LIMIT,
  formatFileBrief,
  getFileBrief,
  MAX_BRIEF_SYMBOLS,
  type FileBrief,
  type FileBriefInput,
} from './brief.js';
import type { Chunk, SymbolKind } from './chunker/types.js';
import { UnknownFileError } from './deps.js';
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
}

interface Layout {
  /** Indexed files: path to its symbols (a file chunk is added when the list is empty). */
  files: Record<string, SymbolSpec[]>;
  /** Imports as [path, module, line]; the line defaults to 1. */
  imports?: Array<[string, string, number?]>;
  calls?: CallSpec[];
  /** Inheritance as [path, subtype, base]. */
  inherits?: Array<[string, string, string]>;
}

const sym = (name: string, start = 5, end = 10, extra: Partial<SymbolSpec> = {}): SymbolSpec => ({
  name,
  start,
  end,
  ...extra,
});

const method = (parent: string, name: string, start: number, end: number): SymbolSpec =>
  sym(name, start, end, { kind: 'method', parent });

const call = (path: string, target: string, line: number): CallSpec => ({ path, target, line });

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
            language: 'typescript',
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
  for (const [path, module, line] of layout.imports ?? []) {
    add(path, {
      path,
      language: 'typescript',
      kind: 'import',
      target: '*',
      module,
      line: line ?? 1,
    });
  }
  for (const c of layout.calls ?? []) {
    add(c.path, {
      path: c.path,
      language: 'typescript',
      kind: 'call',
      target: c.target,
      line: c.line,
    });
  }
  for (const [path, from, target] of layout.inherits ?? []) {
    add(path, { path, language: 'typescript', kind: 'inherit', from, target, line: 1 });
  }
  for (const [path, edges] of byPath) await graph.replaceFile(path, 'h', edges);
  return { store, graph };
}

async function run(layout: Layout, input: FileBriefInput): Promise<FileBrief> {
  const { store, graph } = await setup(layout);
  return getFileBrief(store, graph, input);
}

const layout: Layout = {
  files: {
    'src/auth.ts': [
      method('AuthService', 'login', 3, 9),
      method('AuthService', 'logout', 11, 15),
      sym('hash', 20, 30),
      sym('unused', 35, 40),
    ],
    'src/util.ts': [],
    'src/config.ts': [],
    'src/app.ts': [],
    'src/deep.ts': [],
    'src/other.ts': [],
    'src/auth.test.ts': [],
    'src/other.test.ts': [],
  },
  imports: [
    ['src/auth.ts', './util', 3],
    ['src/auth.ts', './missing', 2],
    ['src/auth.ts', './config', 1],
    ['src/app.ts', './auth'],
    ['src/deep.ts', './app'],
    ['src/auth.test.ts', './auth'],
  ],
  calls: [
    call('src/auth.ts', 'hash', 5),
    call('src/app.ts', 'login', 4),
    call('src/app.ts', 'login', 8),
    call('src/app.ts', 'logout', 9),
    call('src/deep.ts', 'login', 2),
    call('src/other.ts', 'login', 5),
    call('src/other.ts', 'hash', 6),
    call('src/auth.test.ts', 'login', 2),
    call('src/auth.test.ts', 'login', 3),
    call('src/other.test.ts', 'login', 3),
  ],
};

describe('getFileBrief symbols', () => {
  it('splits usage into importing files, name-only files and tests', async () => {
    const brief = await run(layout, { path: 'src/auth.ts' });
    expect(brief.symbols).toEqual([
      {
        name: 'login',
        parent: 'AuthService',
        kind: 'method',
        startLine: 3,
        endLine: 9,
        importedBy: 2,
        nameOnlyBy: 1,
        testedBy: 2,
        extendedBy: 0,
      },
      {
        name: 'logout',
        parent: 'AuthService',
        kind: 'method',
        startLine: 11,
        endLine: 15,
        importedBy: 1,
        nameOnlyBy: 0,
        testedBy: 0,
        extendedBy: 0,
      },
      {
        name: 'hash',
        kind: 'function',
        startLine: 20,
        endLine: 30,
        importedBy: 0,
        nameOnlyBy: 1,
        testedBy: 0,
        extendedBy: 0,
      },
      {
        name: 'unused',
        kind: 'function',
        startLine: 35,
        endLine: 40,
        importedBy: 0,
        nameOnlyBy: 0,
        testedBy: 0,
        extendedBy: 0,
      },
    ]);
    expect(brief.symbols[0]).not.toHaveProperty('callSites');
    expect(brief.symbols[2]).not.toHaveProperty('parent');
  });

  it('counts a file once however many times it calls the symbol', async () => {
    const brief = await run(layout, { path: 'src/auth.ts' });
    const login = brief.symbols[0]!;
    expect(login.importedBy).toBe(2);
    expect(login.testedBy).toBe(2);
  });

  it('only counts importers within the depth', async () => {
    const brief = await run(layout, { path: 'src/auth.ts', depth: 1 });
    expect(brief.symbols[0]).toMatchObject({ importedBy: 1, nameOnlyBy: 2, testedBy: 2 });
    expect(brief.counts.transitiveImporters).toBe(1);
  });

  it('ignores calls from the file itself and lists no symbol for a fallback chunk', async () => {
    const brief = await run(layout, { path: 'src/util.ts' });
    expect(brief.symbols).toEqual([]);
    expect(brief.lines).toBe(50);
    const own = await run(layout, { path: 'src/auth.ts' });
    expect(own.symbols.find((s) => s.name === 'hash')?.importedBy).toBe(0);
  });

  it('keeps at most MAX_BRIEF_SYMBOLS and reports the full count', async () => {
    const symbols = Array.from({ length: MAX_BRIEF_SYMBOLS + 1 }, (_, i) =>
      sym(`s${i}`, i + 1, i + 1),
    );
    const brief = await run({ files: { 'src/big.ts': symbols } }, { path: 'src/big.ts' });
    expect(brief.symbols).toHaveLength(MAX_BRIEF_SYMBOLS);
    expect(brief.counts.symbols).toBe(MAX_BRIEF_SYMBOLS + 1);
    expect(brief.truncated).toBe(true);
  });
});

describe('getFileBrief subtypes', () => {
  const shapes: Layout = {
    files: {
      'geo/shape.ts': [
        sym('Shape', 1, 4, { kind: 'interface' }),
        sym('Marker', 6, 8, { kind: 'interface' }),
      ],
      'geo/circle.ts': [],
      'geo/square.ts': [],
      'geo/shape.test.ts': [],
    },
    calls: [call('geo/circle.ts', 'Shape', 2)],
    inherits: [
      ['geo/circle.ts', 'Circle', 'Shape'],
      ['geo/circle.ts', 'Disc', 'Shape'],
      ['geo/square.ts', 'Square', 'Shape'],
      ['geo/shape.test.ts', 'Fake', 'Shape'],
      ['geo/shape.test.ts', 'FakeMarker', 'Marker'],
    ],
  };

  it('counts non-test files that extend a type without counting them as importers', async () => {
    const brief = await run(shapes, { path: 'geo/shape.ts' });
    expect(brief.symbols.map((s) => [s.name, s.extendedBy, s.nameOnlyBy])).toEqual([
      ['Shape', 2, 1],
      ['Marker', 0, 0],
    ]);
    expect(brief.counts.transitiveImporters).toBe(0);
    const text = formatFileBrief(brief);
    expect(text).toContain(
      'Shape (interface) lines 1-4  used by 1 by name only, extended by 2 files',
    );
    expect(text).toContain('Marker (interface) lines 6-8  not called from other files');
  });

  it('says only that a type is extended when nothing calls it', async () => {
    const brief = await run({ ...shapes, calls: [] }, { path: 'geo/shape.ts' });
    expect(formatFileBrief(brief)).toContain('lines 1-4  extended by 2 files\n');
  });
});

describe('getFileBrief imports and importers', () => {
  it('describes the file, its imports by line and its unresolved imports', async () => {
    const brief = await run(layout, { path: './src/auth.ts' });
    expect(brief).toMatchObject({
      path: 'src/auth.ts',
      language: 'typescript',
      lines: 40,
      depth: 3,
    });
    expect(brief.imports).toEqual([
      { path: 'src/config.ts', line: 1, module: './config' },
      { path: 'src/util.ts', line: 3, module: './util' },
    ]);
    expect(brief.unresolved).toEqual([{ module: './missing', line: 2 }]);
  });

  it('separates direct importers, transitive importers and test importers', async () => {
    const brief = await run(layout, { path: 'src/auth.ts' });
    expect(brief.importers).toEqual([{ path: 'src/app.ts', line: 1, module: './auth' }]);
    expect(brief.counts).toEqual({
      symbols: 4,
      imports: 2,
      unresolved: 1,
      importers: 1,
      transitiveImporters: 2,
      testImporters: 1,
      tests: 2,
    });
    expect(brief.truncated).toBe(false);
  });

  it('reports unknown as the language of a path with no known extension', async () => {
    const brief = await run({ files: { 'data/notes.zzz': [] } }, { path: 'data/notes.zzz' });
    expect(brief.language).toBe('unknown');
  });
});

describe('getFileBrief tests', () => {
  it('lists the tests to run with their strongest reason', async () => {
    const brief = await run(layout, { path: 'src/auth.ts' });
    expect(brief.tests).toEqual([
      { path: 'src/auth.test.ts', reason: 'imports src/auth.ts directly' },
      {
        path: 'src/other.test.ts',
        reason: 'makes 1 call into src/auth.ts by name only (no import, may be unrelated)',
      },
    ]);
  });

  it('uses links loaded by the caller', async () => {
    const { store, graph } = await setup(layout);
    const links = await loadFileLinks(store, graph);
    const brief = await getFileBrief(store, graph, { path: 'src/auth.ts', links });
    expect(brief.counts.tests).toBe(2);
  });
});

describe('getFileBrief limits and validation', () => {
  const crowded: Layout = {
    files: {
      'src/main.ts': [sym('main', 1, 5)],
      'src/a.ts': [],
      'src/b.ts': [],
      'src/a.test.ts': [],
      'src/b.test.ts': [],
    },
    imports: [
      ['src/main.ts', './a', 1],
      ['src/main.ts', './b', 2],
      ['src/main.ts', './x', 3],
      ['src/main.ts', './y', 4],
      ['src/a.ts', './main'],
      ['src/b.ts', './main'],
      ['src/a.test.ts', './main'],
      ['src/b.test.ts', './main'],
    ],
  };

  it('cuts imports, unresolved imports, importers and tests to the limit', async () => {
    const brief = await run(crowded, { path: 'src/main.ts', limit: 1 });
    expect(brief.imports).toHaveLength(1);
    expect(brief.unresolved).toHaveLength(1);
    expect(brief.importers).toHaveLength(1);
    expect(brief.tests).toHaveLength(1);
    expect(brief.counts).toMatchObject({ imports: 2, unresolved: 2, importers: 2, tests: 2 });
    expect(brief.truncated).toBe(true);
  });

  it('is not truncated when each list fits', async () => {
    const brief = await run(crowded, { path: 'src/main.ts', limit: 2 });
    expect(brief.truncated).toBe(false);
  });

  it('flags truncation when only one list is cut', async () => {
    const brief = await run(crowded, { path: 'src/main.ts', limit: 2 });
    expect(brief.imports).toHaveLength(2);
    const wide = await run(
      { ...crowded, imports: [...crowded.imports!, ['src/b.test.ts', './a']] },
      { path: 'src/main.ts', limit: 2 },
    );
    expect(wide.truncated).toBe(false);
    const more = await run(
      {
        files: { ...crowded.files, 'src/c.ts': [] },
        imports: [...crowded.imports!, ['src/c.ts', './main']],
      },
      { path: 'src/main.ts', limit: 2 },
    );
    expect(more.truncated).toBe(true);
  });

  it('uses the default limit', async () => {
    const files: Record<string, SymbolSpec[]> = { 'src/main.ts': [sym('main')] };
    const imports: Array<[string, string]> = [];
    for (let i = 0; i <= DEFAULT_BRIEF_LIMIT; i++) {
      files[`src/i${String(i).padStart(2, '0')}.ts`] = [];
      imports.push([`src/i${String(i).padStart(2, '0')}.ts`, './main']);
    }
    const brief = await run({ files, imports }, { path: 'src/main.ts' });
    expect(brief.importers).toHaveLength(DEFAULT_BRIEF_LIMIT);
    expect(brief.counts.importers).toBe(DEFAULT_BRIEF_LIMIT + 1);
    expect(brief.truncated).toBe(true);
  });

  it.each([
    [{ path: 'src/auth.ts', depth: 0 }, 'depth must be an integer from 1 to 5'],
    [{ path: 'src/auth.ts', depth: 6 }, 'depth must be an integer from 1 to 5'],
    [{ path: 'src/auth.ts', depth: 1.5 }, 'depth must be an integer from 1 to 5'],
    [{ path: 'src/auth.ts', limit: 0 }, 'limit must be an integer from 1 to 50'],
    [{ path: 'src/auth.ts', limit: 51 }, 'limit must be an integer from 1 to 50'],
  ])('rejects %j', async (input, message) => {
    await expect(run(layout, input)).rejects.toThrow(new RangeError(message));
  });

  it('suggests close paths for a file that is not indexed', async () => {
    const error = await run(layout, { path: 'lib/auth.ts' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnknownFileError);
    expect((error as Error).message).toBe('lib/auth.ts is not indexed. Did you mean src/auth.ts?');
  });

  it('does not change the stores', async () => {
    const { store, graph } = await setup(layout);
    const snapshot = async () =>
      JSON.stringify([
        await store.findChunks({ limit: 1000 }),
        await graph.findEdges({ limit: 1000 }),
      ]);
    const before = await snapshot();
    await getFileBrief(store, graph, { path: 'src/auth.ts' });
    expect(await snapshot()).toBe(before);
  });
});

describe('formatFileBrief', () => {
  it('renders every section for a full brief', async () => {
    const brief = await run(layout, { path: 'src/auth.ts' });
    expect(formatFileBrief(brief)).toBe(
      [
        'src/auth.ts (typescript, 40 lines)',
        'Symbols (4):',
        '  AuthService.login (method) lines 3-9  used by 2 importing files, 1 by name only, 2 tests',
        '  AuthService.logout (method) lines 11-15  used by 1 importing file',
        '  hash (function) lines 20-30  used by 1 by name only',
        '  unused (function) lines 35-40  not called from other files',
        'Imports (2):',
        "  src/config.ts  line 1  './config'",
        "  src/util.ts  line 3  './util'",
        'Unresolved imports (1):',
        "  './missing'  line 2",
        'Imported by (1 direct, 2 within depth 3):',
        "  src/app.ts  line 1  './auth'",
        '  plus 1 test file importing it directly',
        'Tests to run (2):',
        '  src/auth.test.ts  imports src/auth.ts directly',
        '  src/other.test.ts  makes 1 call into src/auth.ts by name only (no import, may be unrelated)',
        'Calls are matched by name; counts may include unrelated symbols with the same name, most often the name-only ones.',
      ].join('\n'),
    );
  });

  it('renders (none) for every empty section', async () => {
    const brief = await run({ files: { 'src/lone.ts': [] } }, { path: 'src/lone.ts' });
    expect(formatFileBrief(brief)).toBe(
      [
        'src/lone.ts (typescript, 50 lines)',
        'Symbols (0):',
        '  (none)',
        'Imports (0):',
        '  (none)',
        'Unresolved imports (0):',
        '  (none)',
        'Imported by (0 direct, 0 within depth 3):',
        '  (none)',
        'Tests to run (0):',
        '  (none)',
        'Calls are matched by name; counts may include unrelated symbols with the same name, most often the name-only ones.',
      ].join('\n'),
    );
  });

  it('says how many entries a cut list leaves out', async () => {
    const brief = await run(
      {
        files: { 'src/main.ts': [sym('main')], 'src/a.ts': [], 'src/b.ts': [] },
        imports: [
          ['src/a.ts', './main'],
          ['src/b.ts', './main'],
        ],
      },
      { path: 'src/main.ts', limit: 1 },
    );
    const text = formatFileBrief(brief);
    expect(text).toContain(
      "Imported by (2 direct, 2 within depth 3):\n  src/a.ts  line 1  './main'\n  ... and 1 more",
    );
    expect(text).toContain('... some results were left out because of a limit');
  });

  it('writes a single test importer in the singular', async () => {
    const brief = await run(
      { files: { 'src/a.ts': [], 'src/a.test.ts': [] }, imports: [['src/a.test.ts', './a']] },
      { path: 'src/a.ts' },
    );
    expect(formatFileBrief(brief)).toContain('  plus 1 test file importing it directly');
  });
});
