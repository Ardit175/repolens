import { describe, expect, it } from 'vitest';
import type { Chunk, SymbolKind } from './chunker/types.js';
import type { FileDiff } from './git.js';
import { InMemoryGraphStore } from './graph/store.js';
import type { GraphEdge } from './graph/types.js';
import { chunkId, InMemoryVectorStore } from './store/index.js';
import {
  formatUntestedChanges,
  getUntestedChanges,
  MAX_TEST_FILES_LISTED,
  type UntestedChanges,
  type UntestedChangesInput,
} from './untested.js';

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
  input: Partial<Omit<UntestedChangesInput, 'diffs' | 'readFile'>> = {},
) {
  const { store, graph, readFile } = await setup(layout);
  return getUntestedChanges(store, graph, { diffs, readFile, ...input });
}

const fn = (name: string, start = 5, end = 10): SymbolSpec => ({
  name,
  kind: 'function',
  start,
  end,
});

const LAYOUT: Layout = {
  files: {
    'src/a.ts': [fn('load')],
    'src/b.ts': [fn('save')],
    'src/c.ts': [fn('open')],
    'src/d.ts': [fn('close')],
    'src/user1.ts': [],
    'src/user2.ts': [],
    'src/a.test.ts': [],
    'src/b.test.ts': [],
    'src/other.test.ts': [],
  },
  imports: [
    ['src/a.test.ts', './a'],
    ['src/b.test.ts', './other'],
  ],
  calls: [
    ['src/a.test.ts', 'load', 1],
    ['src/b.test.ts', 'save', 1],
    ['src/user1.ts', 'open', 1],
    ['src/user2.ts', 'open', 2],
    ['src/user1.ts', 'close', 3],
  ],
};

describe('getUntestedChanges', () => {
  it('sorts symbols into tested, name-only and untested', async () => {
    const result = await run(LAYOUT, [
      diff('src/a.ts'),
      diff('src/b.ts'),
      diff('src/c.ts'),
      diff('src/d.ts'),
    ]);
    expect(result.counts).toEqual({
      checked: 4,
      tested: 1,
      nameOnly: 1,
      untested: 2,
      skipped: 0,
    });
    expect(result.nameOnly).toMatchObject([
      {
        path: 'src/b.ts',
        name: 'save',
        evidence: 'name-only',
        testFiles: ['src/b.test.ts'],
        testFileCount: 1,
      },
    ]);
    expect(result.untested.map((s) => [s.path, s.callerFiles])).toEqual([
      ['src/c.ts', 2],
      ['src/d.ts', 1],
    ]);
    expect(result.untested[0]).toMatchObject({ kind: 'function', change: 'modified' });
    expect(result.truncated).toBe(false);
  });

  it('orders ties by changed lines, then path and start line', async () => {
    const result = await run(
      { files: { 'src/x.ts': [fn('p')], 'src/y.ts': [fn('q'), fn('r', 20, 25)] } },
      [
        diff('src/y.ts', {
          changed: [
            { start: 6, end: 6 },
            { start: 21, end: 22 },
          ],
        }),
        diff('src/x.ts', { changed: [{ start: 6, end: 7 }] }),
      ],
    );
    expect(result.untested.map((s) => s.name)).toEqual(['p', 'r', 'q']);
    const same = await run({ files: { 'src/x.ts': [fn('p'), fn('q', 20, 25)] } }, [
      diff('src/x.ts', {
        changed: [
          { start: 6, end: 6 },
          { start: 21, end: 21 },
        ],
      }),
    ]);
    expect(same.untested.map((s) => s.name)).toEqual(['p', 'q']);
  });

  it('follows imports within the depth and no further', async () => {
    const layout: Layout = {
      files: { 'src/a.ts': [fn('load')], 'src/mid.ts': [], 'src/t.test.ts': [] },
      imports: [
        ['src/mid.ts', './a'],
        ['src/t.test.ts', './mid'],
      ],
      calls: [['src/t.test.ts', 'load', 1]],
    };
    const deep = await run(layout, [diff('src/a.ts')], { depth: 2 });
    expect(deep.counts).toMatchObject({ tested: 1, nameOnly: 0, untested: 0 });
    const shallow = await run(layout, [diff('src/a.ts')], { depth: 1 });
    expect(shallow.counts).toMatchObject({ tested: 0, nameOnly: 1, untested: 0 });
  });

  it('treats a test in the same directory as an import for Go', async () => {
    const layout: Layout = {
      files: {
        'pkg/a.go': [fn('Load')],
        'pkg/a_test.go': [],
        'other/b.go': [fn('Save')],
        'pkg/b_test.go': [],
      },
      calls: [
        ['pkg/a_test.go', 'Load', 1],
        ['pkg/b_test.go', 'Save', 1],
      ],
    };
    const result = await run(layout, [diff('pkg/a.go'), diff('other/b.go')]);
    expect(result.counts).toMatchObject({ tested: 1, nameOnly: 1, untested: 0 });
    expect(result.nameOnly[0]).toMatchObject({ path: 'other/b.go', name: 'Save' });
  });

  it('ignores calls from the symbol own file and from non-test files', async () => {
    const result = await run(
      {
        files: { 'src/a.test.ts': [fn('helper')], 'src/a.ts': [fn('load')], 'src/u.ts': [] },
        calls: [
          ['src/a.ts', 'load', 1],
          ['src/u.ts', 'load', 2],
        ],
      },
      [diff('src/a.ts')],
    );
    expect(result.counts).toMatchObject({ checked: 1, untested: 1 });
  });

  it('counts classes and removed symbols as skipped and skips test files in the diff', async () => {
    const layout: Layout = {
      files: {
        'src/c.ts': [
          { name: 'Box', kind: 'class', start: 1, end: 3 },
          { name: 'open', kind: 'method', parent: 'Box', start: 5, end: 10 },
        ],
        'src/gone.ts': [fn('old')],
        'src/a.test.ts': [fn('case')],
      },
    };
    const result = await run(layout, [
      diff('src/c.ts', { changed: [{ start: 1, end: 8 }] }),
      diff('src/gone.ts', { status: 'deleted' }),
      diff('src/a.test.ts'),
    ]);
    expect(result.counts).toEqual({ checked: 1, tested: 0, nameOnly: 0, untested: 1, skipped: 2 });
    expect(result.untested[0]).toMatchObject({ name: 'open', parent: 'Box', kind: 'method' });
  });

  it('marks a fully changed function as added', async () => {
    const result = await run({ files: { 'src/a.ts': [fn('load')] } }, [
      diff('src/a.ts', { changed: [{ start: 1, end: 50 }] }),
    ]);
    expect(result.untested[0]?.change).toBe('added');
  });

  it('cuts both lists to the limit and sets truncated', async () => {
    const result = await run(
      {
        files: { 'src/a.ts': [fn('a1'), fn('a2', 20, 25), fn('a3', 30, 35), fn('a4', 40, 45)] },
        calls: [
          ['src/t.test.ts', 'a3', 1],
          ['src/t.test.ts', 'a4', 2],
        ],
      },
      [
        diff('src/a.ts', {
          changed: [
            { start: 6, end: 6 },
            { start: 21, end: 21 },
            { start: 31, end: 31 },
            { start: 41, end: 41 },
          ],
        }),
      ],
      { limit: 1 },
    );
    expect(result.counts).toMatchObject({ checked: 4, nameOnly: 2, untested: 2 });
    expect(result.untested).toHaveLength(1);
    expect(result.nameOnly).toHaveLength(1);
    expect(result.truncated).toBe(true);
    const nameOnlyCut = await run(
      {
        files: { 'src/a.ts': [fn('a1'), fn('a2', 20, 25)] },
        calls: [
          ['src/t.test.ts', 'a1', 1],
          ['src/t.test.ts', 'a2', 2],
        ],
      },
      [
        diff('src/a.ts', {
          changed: [
            { start: 6, end: 6 },
            { start: 21, end: 21 },
          ],
        }),
      ],
      { limit: 1 },
    );
    expect(nameOnlyCut.untested).toEqual([]);
    expect(nameOnlyCut.truncated).toBe(true);
  });

  it('lists at most the maximum number of test files, sorted', async () => {
    const tests = Array.from(
      { length: MAX_TEST_FILES_LISTED + 2 },
      (_, i) => `t/t${6 - i}.test.ts`,
    );
    const result = await run(
      {
        files: { 'src/a.ts': [fn('load')] },
        calls: tests.map((t): [string, string, number] => [t, 'load', 1]),
      },
      [diff('src/a.ts')],
    );
    const [entry] = result.nameOnly;
    expect(entry?.testFileCount).toBe(MAX_TEST_FILES_LISTED + 2);
    expect(entry?.testFiles).toEqual([
      't/t0.test.ts',
      't/t1.test.ts',
      't/t2.test.ts',
      't/t3.test.ts',
      't/t4.test.ts',
    ]);
  });

  it('applies the path filter and reports unindexed and stale files', async () => {
    const filtered = await run(LAYOUT, [diff('src/a.ts'), diff('src/c.ts')], { path: 'src/c.ts' });
    expect(filtered.filteredOut).toBe(1);
    expect(filtered.counts.checked).toBe(1);
    const odd = await run({ ...LAYOUT, disk: { 'src/b.ts': 'changed', 'src/a.ts': 'changed' } }, [
      diff('src/b.ts'),
      diff('src/a.ts'),
      diff('new.ts', { status: 'added' }),
    ]);
    expect(odd.staleFiles).toEqual(['src/a.ts', 'src/b.ts']);
    expect(odd.unindexed).toEqual(['new.ts']);
    expect(odd.base).toBe('HEAD');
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

describe('formatUntestedChanges', () => {
  const empty: UntestedChanges = {
    base: 'main',
    counts: { checked: 0, tested: 0, nameOnly: 0, untested: 0, skipped: 0 },
    untested: [],
    nameOnly: [],
    unindexed: [],
    filteredOut: 0,
    staleFiles: [],
    truncated: false,
  };

  it('renders the empty and filtered cases', () => {
    expect(formatUntestedChanges(empty)).toBe('No changed functions or methods against main.');
    expect(formatUntestedChanges({ ...empty, filteredOut: 2 })).toBe(
      'No changed files against main match the filters.',
    );
  });

  it('renders sections, warnings and the note', async () => {
    const result = await run({ ...LAYOUT, disk: { 'src/b.ts': 'changed' } }, [
      diff('src/a.ts'),
      diff('src/b.ts'),
      diff('src/c.ts'),
      diff('src/d.ts'),
      diff('img.png', { binary: true }),
    ]);
    expect(formatUntestedChanges(result)).toBe(
      [
        'Test coverage of changes against HEAD: 4 functions and methods checked, 1 tested, 1 by name only, 2 untested.',
        'Untested (no test calls them):',
        '  src/c.ts:5-10  open (function, modified)  called from 2 files',
        '  src/d.ts:5-10  close (function, modified)  called from 1 file',
        'Called by tests only by name (no import found):',
        '  src/b.ts:5-10  save (function, modified)  called from 1 file  tested by name in src/b.test.ts',
        'Index out of date for: src/b.ts. Re-index (repolens index or serve --watch).',
        'Not indexed: img.png',
        'A test counts when it calls the name; calls are matched by name only, so this is a guide, not coverage.',
      ].join('\n'),
    );
  });

  it('renders parents, extra test files and the truncation line', () => {
    const entry = {
      path: 'src/a.ts',
      name: 'run',
      parent: 'Job',
      kind: 'method' as const,
      change: 'added' as const,
      startLine: 1,
      endLine: 2,
      changedLines: 2,
      callSites: 0,
      callerFiles: 0,
    };
    const text = formatUntestedChanges({
      ...empty,
      counts: { checked: 1, tested: 0, nameOnly: 1, untested: 0, skipped: 0 },
      nameOnly: [
        {
          ...entry,
          evidence: 'name-only',
          testFiles: ['a.test.ts', 'b.test.ts'],
          testFileCount: 5,
        },
      ],
      truncated: true,
    });
    expect(text).toContain('Job.run (method, added)  not called from other files');
    expect(text).toContain('tested by name in a.test.ts, b.test.ts and 3 more');
    expect(text).toContain('... truncated:');
    expect(text).toContain('1 function or method checked');
  });
});
