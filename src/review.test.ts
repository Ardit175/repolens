import { describe, expect, it, vi } from 'vitest';
import * as affectedTests from './affected-tests.js';
import { MAX_CHANGED_FILES } from './affected-tests.js';
import type { Chunk, SymbolKind } from './chunker/types.js';
import type { FileDiff } from './git.js';
import { InMemoryGraphStore } from './graph/store.js';
import type { GraphEdge } from './graph/types.js';
import { chunkId, InMemoryVectorStore } from './store/index.js';
import {
  formatReviewSummary,
  getReviewSummary,
  MAX_REVIEW_TESTS,
  type ReviewSummary,
  type ReviewSummaryInput,
} from './review.js';

interface SymbolSpec {
  name: string;
  kind: SymbolKind;
  start: number;
  end: number;
  parent?: string;
}

interface Layout {
  /** Indexed files: path to its symbols (a file chunk is added when the list is empty). */
  files: Record<string, SymbolSpec[]>;
  /** Imports as [path, module]. */
  imports?: Array<[string, string]>;
  /** Calls as [path, target, line]. */
  calls?: Array<[string, string, number]>;
  /** Inheritance as [path, subtype, base]. */
  inherits?: Array<[string, string, string]>;
  /** Text on disk per path; defaults to the text the chunks were cut from. */
  disk?: Record<string, string | undefined>;
}

const TEXT = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n');

function slice(start: number, end: number): string {
  return TEXT.split('\n')
    .slice(start - 1, end)
    .join('\n');
}

async function setup(layout: Layout) {
  const store = new InMemoryVectorStore();
  await store.ensureCollection(2);
  const disk: Record<string, string | undefined> = {};
  for (const [path, symbols] of Object.entries(layout.files)) {
    disk[path] = TEXT;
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
              content: TEXT,
              hash: path,
            },
          ]
        : symbols.map((s) => ({
            path,
            language: 'typescript',
            name: s.name,
            kind: s.kind,
            ...(s.parent !== undefined ? { parent: s.parent } : {}),
            startLine: s.start,
            endLine: s.end,
            content: slice(s.start, s.end),
            hash: `${path}:${s.parent ?? ''}.${s.name}`,
          }));
    await store.upsert(chunks.map((chunk) => ({ id: chunkId(chunk), chunk, vector: [1, 0] })));
  }
  Object.assign(disk, layout.disk);
  const graph = new InMemoryGraphStore();
  const byPath = new Map<string, GraphEdge[]>();
  const add = (path: string, edge: GraphEdge) =>
    byPath.set(path, [...(byPath.get(path) ?? []), edge]);
  for (const [path, module] of layout.imports ?? []) {
    add(path, { path, language: 'typescript', kind: 'import', target: '*', module, line: 1 });
  }
  for (const [path, target, line] of layout.calls ?? []) {
    add(path, { path, language: 'typescript', kind: 'call', target, line });
  }
  for (const [path, from, target] of layout.inherits ?? []) {
    add(path, { path, language: 'typescript', kind: 'inherit', from, target, line: 1 });
  }
  for (const [path, edges] of byPath) await graph.replaceFile(path, 'h', edges);
  return { store, graph, readFile: async (path: string) => disk[path] };
}

function diff(path: string, extra: Partial<FileDiff> = {}): FileDiff {
  return {
    path,
    status: 'modified',
    changed: [{ start: 6, end: 8 }],
    removed: [],
    removedAfter: [],
    added: 3,
    deleted: 0,
    binary: false,
    ...extra,
  };
}

async function run(
  layout: Layout,
  diffs: FileDiff[],
  input: Partial<Omit<ReviewSummaryInput, 'diffs' | 'readFile'>> = {},
) {
  const { store, graph, readFile } = await setup(layout);
  return getReviewSummary(store, graph, { diffs, readFile, ...input });
}

const FN: SymbolSpec[] = [{ name: 'load', kind: 'function', start: 5, end: 10 }];

const LAYOUT: Layout = {
  files: {
    'src/a.ts': FN,
    'src/b.ts': [{ name: 'save', kind: 'function', start: 5, end: 10 }],
    'src/c.ts': [
      { name: 'Box', kind: 'class', start: 1, end: 3 },
      { name: 'open', kind: 'method', parent: 'Box', start: 5, end: 10 },
    ],
    'src/user1.ts': [],
    'src/user2.ts': [],
    'src/a.test.ts': [],
    'src/b.test.ts': [],
  },
  imports: [
    ['src/user1.ts', './a'],
    ['src/user2.ts', './a'],
    ['src/user2.ts', './b'],
    ['src/a.test.ts', './a'],
    ['src/b.test.ts', './b'],
    ['src/b.test.ts', './a'],
  ],
  calls: [
    ['src/user1.ts', 'load', 1],
    ['src/user2.ts', 'load', 2],
    ['src/user2.ts', 'load', 3],
    ['src/user1.ts', 'save', 4],
    ['src/user1.ts', 'open', 5],
    ['src/user2.ts', 'open', 6],
    ['src/user2.ts', 'open', 7],
    ['src/user2.ts', 'open', 8],
  ],
};

describe('getReviewSummary', () => {
  it('orders and cuts called symbols and files', async () => {
    const diffs = [
      diff('src/a.ts', { added: 3 }),
      diff('src/b.ts', { added: 9 }),
      diff('src/c.ts', { added: 1 }),
    ];
    const all = await run(LAYOUT, diffs);
    expect(all.calledSymbols.map((s) => [s.path, s.name, s.callerFiles, s.callSites])).toEqual([
      ['src/c.ts', 'open', 2, 4],
      ['src/a.ts', 'load', 2, 3],
      ['src/b.ts', 'save', 1, 1],
    ]);
    expect(all.calledSymbols[0]).toMatchObject({
      parent: 'Box',
      kind: 'method',
      change: 'modified',
    });
    expect(all.files.map((f) => [f.path, f.importers, f.symbols])).toEqual([
      ['src/a.ts', 2, 1],
      ['src/b.ts', 1, 1],
      ['src/c.ts', 0, 1],
    ]);
    expect(all.truncated).toBe(false);

    const cut = await run(LAYOUT, diffs, { limit: 1 });
    expect(cut.calledSymbols.map((s) => s.name)).toEqual(['open']);
    expect(cut.files.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(cut.truncated).toBe(true);
  });

  it('orders files with equal importers by changed lines, then path', async () => {
    const result = await run({ files: { 'src/x.ts': FN, 'src/y.ts': FN, 'src/z.ts': FN } }, [
      diff('src/z.ts', { added: 2 }),
      diff('src/y.ts', { added: 5 }),
      diff('src/x.ts', { added: 2 }),
    ]);
    expect(result.files.map((f) => f.path)).toEqual(['src/y.ts', 'src/x.ts', 'src/z.ts']);
  });

  it('counts only non-test importers', async () => {
    const result = await run(LAYOUT, [diff('src/a.ts')]);
    expect(result.files[0]).toMatchObject({ path: 'src/a.ts', importers: 2, status: 'modified' });
  });

  it('includes a changed test file while includeTests is false', async () => {
    const result = await run(LAYOUT, [diff('src/a.ts'), diff('src/a.test.ts')]);
    expect(result.testsSkipped).toBe(1);
    expect(result.counts.files).toBe(1);
    const changed = result.tests.find((t) => t.path === 'src/a.test.ts');
    expect(changed?.reasons[0]).toEqual({ kind: 'changed', changed: 'src/a.test.ts' });
    expect(result.counts.tests).toBe(result.tests.length);
  });

  it('applies the path and language filters to the test lookup', async () => {
    const result = await run(LAYOUT, [diff('src/a.ts'), diff('src/b.ts')], { path: 'src/b.ts' });
    expect(result.filteredOut).toBe(1);
    expect(result.tests.map((t) => t.path)).toEqual(['src/b.test.ts']);
    const none = await run(LAYOUT, [diff('src/a.ts')], { language: 'python' });
    expect(none.tests).toEqual([]);
  });

  it('does not look up tests when no path qualifies', async () => {
    const spy = vi.spyOn(affectedTests, 'getAffectedTests');
    spy.mockClear();
    const result = await run(LAYOUT, [diff('new.ts', { status: 'added' })]);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(result).toMatchObject({
      calledSymbols: [],
      files: [],
      tests: [],
      unindexed: ['new.ts'],
      truncated: false,
    });
    expect(result.counts).toMatchObject({ files: 0, tests: 0, staleFiles: 0 });
    const empty = await run(LAYOUT, []);
    expect(empty.counts.tests).toBe(0);
    expect(formatReviewSummary(empty)).toBe('No changes against HEAD.');
  });

  it('truncates when more than the maximum number of indexed paths changed', async () => {
    const paths = Array.from(
      { length: MAX_CHANGED_FILES + 1 },
      (_, i) => `src/f${String(i).padStart(2, '0')}.ts`,
    );
    const result = await run(
      { files: Object.fromEntries(paths.map((p) => [p, []])) },
      paths.map((p) => diff(p)),
      {
        limit: 50,
      },
    );
    expect(result.truncated).toBe(true);
    expect(result.counts.files).toBe(MAX_CHANGED_FILES + 1);
  });

  it('cuts tests to the review maximum', async () => {
    const count = MAX_REVIEW_TESTS + 5;
    const tests = Array.from(
      { length: count },
      (_, i) => `src/t${String(i).padStart(3, '0')}.test.ts`,
    );
    const result = await run(
      {
        files: { 'src/a.ts': FN, ...Object.fromEntries(tests.map((t) => [t, []])) },
        imports: tests.map((t): [string, string] => [t, './a']),
      },
      [diff('src/a.ts')],
    );
    expect(result.counts.tests).toBe(count);
    expect(result.tests).toHaveLength(MAX_REVIEW_TESTS);
    expect(result.truncated).toBe(true);
  });

  it('lists stale files sorted and counts them', async () => {
    const result = await run(LAYOUT, [diff('src/b.ts'), diff('src/a.ts')], {});
    expect(result.staleFiles).toEqual([]);
    const stale = await run({ ...LAYOUT, disk: { 'src/b.ts': 'changed', 'src/a.ts': 'changed' } }, [
      diff('src/b.ts'),
      diff('src/a.ts'),
    ]);
    expect(stale.staleFiles).toEqual(['src/a.ts', 'src/b.ts']);
    expect(stale.counts.staleFiles).toBe(2);
    expect(stale.files.every((f) => f.stale)).toBe(true);
  });

  it('rejects a limit or depth out of range', async () => {
    for (const limit of [0, 51, 1.5, Number.NaN]) {
      await expect(run(LAYOUT, [], { limit })).rejects.toThrow(RangeError);
    }
    await expect(run(LAYOUT, [], { limit: 0 })).rejects.toThrow(
      'limit must be an integer from 1 to 50',
    );
    for (const depth of [0, 6, 2.5]) {
      await expect(run(LAYOUT, [], { depth })).rejects.toThrow(
        'depth must be an integer from 1 to 5',
      );
    }
  });
});

describe('getReviewSummary extended types', () => {
  const shapes: Layout = {
    files: {
      'src/shape.ts': [
        { name: 'Shape', kind: 'class', start: 1, end: 20 },
        { name: 'area', kind: 'method', parent: 'Shape', start: 5, end: 10 },
      ],
      'src/named.ts': [{ name: 'Named', kind: 'interface', start: 5, end: 10 }],
      'src/circle.ts': [],
      'src/square.ts': [],
      'test/fake.ts': [],
    },
    inherits: [
      ['src/shape.ts', 'Local', 'Shape'],
      ['src/circle.ts', 'Circle', 'Shape'],
      ['src/square.ts', 'Square', 'Shape'],
      ['test/fake.ts', 'Fake', 'Shape'],
      ['src/circle.ts', 'Circle', 'Named'],
    ],
  };

  it('lists the class of a changed method and orders by files', async () => {
    const result = await run(shapes, [diff('src/named.ts'), diff('src/shape.ts')]);
    expect(result.extendedTypes).toEqual([
      {
        path: 'src/shape.ts',
        name: 'Shape',
        kind: 'class',
        change: 'modified',
        startLine: 1,
        endLine: 20,
        subtypes: 3,
        subtypeFiles: 3,
      },
      {
        path: 'src/named.ts',
        name: 'Named',
        kind: 'interface',
        change: 'modified',
        startLine: 5,
        endLine: 10,
        subtypes: 1,
        subtypeFiles: 1,
      },
    ]);
    expect(result.counts.extendedTypes).toBe(2);
    expect(formatReviewSummary(result)).toContain(
      [
        'Changed types extended or implemented in other files:',
        '  src/shape.ts:1-20  Shape (class, modified)  3 subtypes in 3 files',
        '  src/named.ts:5-10  Named (interface, modified)  1 subtype in 1 file',
        'Changed files by importers:',
      ].join('\n'),
    );
    const cut = await run(shapes, [diff('src/named.ts'), diff('src/shape.ts')], { limit: 1 });
    expect(cut.extendedTypes.map((t) => t.name)).toEqual(['Shape']);
    expect(cut.counts.extendedTypes).toBe(2);
    expect(cut.truncated).toBe(true);
  });

  it('lists a type once when it and a method of it changed', async () => {
    const result = await run(shapes, [diff('src/shape.ts', { changed: [{ start: 2, end: 8 }] })]);
    expect(result.extendedTypes.map((t) => t.name)).toEqual(['Shape']);
  });

  it('lists a removed base type whose subtypes remain', async () => {
    const { store, graph, readFile } = await setup({
      files: { 'src/named.ts': FN, 'src/circle.ts': [] },
      inherits: [['src/circle.ts', 'Circle', 'Named']],
    });
    const result = await getReviewSummary(store, graph, {
      diffs: [diff('src/named.ts', { removed: [{ start: 1, end: 3 }] })],
      readFile,
      readBaseFile: async () => 'export interface Named {\n  name: string;\n}\n',
    });
    expect(result.extendedTypes).toMatchObject([
      { name: 'Named', change: 'removed', base: true, subtypes: 1, subtypeFiles: 1 },
    ]);
    expect(formatReviewSummary(result)).toContain(
      'Named (interface, removed)  1 subtype in 1 file in base',
    );
  });

  it('keeps the current type when it replaced one of another kind under the same name', async () => {
    const { store, graph, readFile } = await setup({
      files: { 'src/named.ts': [{ name: 'Named', kind: 'class', start: 1, end: 9 }] },
      inherits: [['src/circle.ts', 'Circle', 'Named']],
    });
    const result = await getReviewSummary(store, graph, {
      diffs: [diff('src/named.ts', { removed: [{ start: 1, end: 3 }] })],
      readFile,
      readBaseFile: async () => '\nexport interface Named {\n  name: string;\n}\n',
    });
    expect(result.counts.removed).toBe(1);
    expect(result.extendedTypes).toMatchObject([{ name: 'Named', kind: 'class', subtypes: 1 }]);
    expect(result.extendedTypes[0]).not.toHaveProperty('base');
  });

  it('prints no section without inheritance', async () => {
    const result = await run(LAYOUT, [diff('src/c.ts')]);
    expect(result.extendedTypes).toEqual([]);
    expect(formatReviewSummary(result)).not.toContain('extended or implemented');
  });
});

describe('formatReviewSummary', () => {
  it('renders sections, warnings and the note', async () => {
    const result = await run({ ...LAYOUT, disk: { 'src/b.ts': 'changed' } }, [
      diff('src/a.ts'),
      diff('src/b.ts'),
      diff('src/c.ts'),
      diff('img.png', { binary: true }),
      diff('src/a.test.ts'),
    ]);
    expect(formatReviewSummary(result)).toBe(
      [
        'Review of the working tree against HEAD: 3 files, 3 symbols changed (0 added, 3 modified, 0 removed), 8 call sites from other files, 2 tests to run.',
        'Changed symbols called from other files:',
        '  src/c.ts:5-10  Box.open (method, modified)  4 call sites in 2 files',
        '  src/a.ts:5-10  load (function, modified)  3 call sites in 2 files',
        '  src/b.ts:5-10  save (function, modified)  1 call site in 1 file',
        'Changed files by importers:',
        '  src/a.ts (modified, +3 -0, 1 symbol) imported by 2 files',
        '  src/b.ts (modified, +3 -0, 1 symbol) imported by 1 file',
        '  src/c.ts (modified, +3 -0, 1 symbol) imported by 0 files',
        'Tests to run:',
        '  src/a.test.ts  is a changed file and 2 more',
        '  src/b.test.ts  imports src/a.ts directly and 2 more',
        'Index out of date for: src/b.ts. Re-index (repolens index or serve --watch).',
        'Not indexed: img.png',
        '1 test file skipped (pass includeTests)',
        'Call sites and name-based test matches are found by name only and may be unrelated.',
      ].join('\n'),
    );
  });

  it('renders the empty and filtered cases', () => {
    const base: ReviewSummary = {
      base: 'main',
      counts: {
        files: 0,
        added: 0,
        modified: 0,
        removed: 0,
        callSites: 0,
        tests: 0,
        staleFiles: 0,
        extendedTypes: 0,
        overriddenMethods: 0,
      },
      calledSymbols: [],
      extendedTypes: [],
      overriddenMethods: [],
      files: [],
      tests: [],
      unindexed: [],
      testsSkipped: 0,
      filteredOut: 0,
      staleFiles: [],
      truncated: false,
    };
    expect(formatReviewSummary(base)).toBe('No changes against main.');
    expect(formatReviewSummary({ ...base, filteredOut: 2, testsSkipped: 1 })).toBe(
      'No changed files against main match the filters.\n1 test file skipped (pass includeTests)',
    );
  });

  it('renders unindexed files, skipped tests and the truncation note', () => {
    const unindexed = Array.from({ length: 22 }, (_, i) => `n${i}.ts`);
    const text = formatReviewSummary({
      base: 'main',
      counts: {
        files: 0,
        added: 0,
        modified: 0,
        removed: 0,
        callSites: 0,
        tests: 0,
        staleFiles: 0,
        extendedTypes: 0,
        overriddenMethods: 0,
      },
      calledSymbols: [],
      extendedTypes: [],
      overriddenMethods: [],
      files: [],
      tests: [{ path: 't.test.ts', reasons: [] }],
      unindexed,
      testsSkipped: 2,
      filteredOut: 0,
      staleFiles: [],
      truncated: true,
    });
    expect(text).toContain('Not indexed: n0.ts');
    expect(text).toContain('and 2 more');
    expect(text).toContain('  t.test.ts  picked by name');
    expect(text).toContain('2 test files skipped (pass includeTests)');
    expect(text).toContain('... truncated:');
    expect(text.split('\n').at(-1)).toBe(
      'Call sites and name-based test matches are found by name only and may be unrelated.',
    );
  });
});
