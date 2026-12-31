import { describe, expect, it } from 'vitest';
import type { Chunk, SymbolKind } from './chunker/types.js';
import {
  formatChangedSymbols,
  getChangedSymbols,
  MAX_CHANGED_SYMBOL_FILES,
  MAX_CHANGED_SYMBOLS,
  type ChangedSymbols,
  type ChangedSymbolsInput,
} from './changes.js';
import type { FileDiff, LineRange } from './git.js';
import { InMemoryGraphStore } from './graph/store.js';
import type { GraphEdge } from './graph/types.js';
import { MAX_CALL_EDGES } from './impact.js';
import { chunkId, InMemoryVectorStore } from './store/index.js';

interface SymbolSpec {
  name: string;
  kind: SymbolKind;
  start: number;
  end: number;
  parent?: string;
}

/** `line 1` ... `line n`, the text a file of n lines has on disk. */
function textOf(lines: number): string {
  return Array.from({ length: lines }, (_, i) => `line ${i + 1}`).join('\n');
}

function slice(text: string, start: number, end: number): string {
  return text
    .split('\n')
    .slice(start - 1, end)
    .join('\n');
}

interface Setup {
  /** Files in the index: path to its symbols (a file chunk is added when the list is empty). */
  files: Record<string, SymbolSpec[]>;
  /** File length in lines; defaults to 100. */
  lines?: Record<string, number>;
  /** Calls as [path, target, line]. */
  calls?: Array<[string, string, number]>;
  /** Text on disk per path; defaults to the text the chunks were cut from. */
  disk?: Record<string, string | undefined>;
}

async function setup(layout: Setup) {
  const store = new InMemoryVectorStore();
  await store.ensureCollection(2);
  const disk: Record<string, string | undefined> = {};
  for (const [path, symbols] of Object.entries(layout.files)) {
    const total = layout.lines?.[path] ?? 100;
    const text = textOf(total);
    disk[path] = text;
    const chunks: Chunk[] =
      symbols.length === 0
        ? [
            {
              path,
              language: 'unknown',
              name: path,
              kind: 'file',
              startLine: 1,
              endLine: total,
              content: text,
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
            content: slice(text, s.start, s.end),
            hash: `${path}:${s.parent ?? ''}.${s.name}`,
          }));
    await store.upsert(chunks.map((chunk) => ({ id: chunkId(chunk), chunk, vector: [1, 0] })));
  }
  Object.assign(disk, layout.disk);
  const graph = new InMemoryGraphStore();
  const byPath = new Map<string, GraphEdge[]>();
  for (const [path, target, line] of layout.calls ?? []) {
    const edges = byPath.get(path) ?? [];
    edges.push({ path, language: 'typescript', kind: 'call', target, line });
    byPath.set(path, edges);
  }
  for (const [path, edges] of byPath) await graph.replaceFile(path, 'h', edges);
  const readFile = async (path: string) => disk[path];
  return { store, graph, readFile };
}

function diff(path: string, changed: Array<[number, number]>, extra: Partial<FileDiff> = {}) {
  const ranges: LineRange[] = changed.map(([start, end]) => ({ start, end }));
  const added = ranges.reduce((total, r) => total + r.end - r.start + 1, 0);
  const file: FileDiff = {
    path,
    status: 'modified',
    changed: ranges,
    removed: [],
    removedAfter: [],
    added,
    deleted: 0,
    binary: false,
    ...extra,
  };
  return file;
}

async function run(
  layout: Setup,
  diffs: FileDiff[],
  input: Partial<Omit<ChangedSymbolsInput, 'diffs' | 'readFile'>> = {},
) {
  const { store, graph, readFile } = await setup(layout);
  return getChangedSymbols(store, graph, { diffs, readFile, ...input });
}

const CLASS: SymbolSpec[] = [
  { name: 'helper', kind: 'function', start: 5, end: 9 },
  { name: 'Loader', kind: 'class', start: 11, end: 40 },
  { name: 'load', kind: 'method', parent: 'Loader', start: 14, end: 20 },
  { name: 'save', kind: 'method', parent: 'Loader', start: 22, end: 30 },
];

describe('attribution', () => {
  it('attributes lines to the innermost symbol and lists a class only for its own lines', async () => {
    const result = await run({ files: { 'src/a.ts': CLASS } }, [diff('src/a.ts', [[15, 16]])]);
    const [file] = result.files;
    expect(file!.symbols.map((s) => [s.name, s.change, s.changedLines])).toEqual([
      ['load', 'modified', 2],
    ]);
    expect(file!.outsideSymbols).toBe(0);
    expect(result.counts).toMatchObject({ files: 1, added: 0, modified: 1, removed: 0 });
  });

  it('lists the class when a line outside its methods changed', async () => {
    const result = await run({ files: { 'src/a.ts': CLASS } }, [
      diff('src/a.ts', [
        [12, 12],
        [15, 15],
      ]),
    ]);
    expect(result.files[0]!.symbols.map((s) => [s.name, s.changedLines])).toEqual([
      ['Loader', 1],
      ['load', 1],
    ]);
  });

  it('splits a range across symbols and counts lines outside symbols', async () => {
    const result = await run({ files: { 'src/a.ts': CLASS } }, [
      diff('src/a.ts', [
        [1, 6],
        [8, 12],
      ]),
    ]);
    const file = result.files[0]!;
    expect(file.symbols.map((s) => [s.name, s.changedLines])).toEqual([
      ['helper', 4],
      ['Loader', 2],
    ]);
    expect(file.outsideSymbols).toBe(5);
  });

  it('marks a symbol added when every line is inside a changed range', async () => {
    const result = await run({ files: { 'src/a.ts': CLASS } }, [
      diff('src/a.ts', [
        [5, 9],
        [22, 25],
      ]),
    ]);
    expect(result.files[0]!.symbols.map((s) => [s.name, s.change])).toEqual([
      ['helper', 'added'],
      ['save', 'modified'],
    ]);
    expect(result.counts).toMatchObject({ added: 1, modified: 1 });
  });

  it('marks every symbol of a new file added', async () => {
    const result = await run({ files: { 'src/a.ts': CLASS } }, [
      diff('src/a.ts', [[1, 50]], { status: 'added' }),
    ]);
    const file = result.files[0]!;
    expect(file.symbols.every((s) => s.change === 'added')).toBe(true);
    expect(file.symbols).toHaveLength(4);
    expect(file.outsideSymbols).toBe(15);
  });

  it('counts a pure deletion inside a symbol for it and between symbols as outside', async () => {
    const result = await run({ files: { 'src/a.ts': CLASS } }, [
      diff('src/a.ts', [], { removedAfter: [0, 16, 20, 10], deleted: 4 }),
    ]);
    const file = result.files[0]!;
    // 16 is inside load; 20 sits at the end of load (needs line 21 too): innermost is Loader.
    expect(file.symbols.map((s) => [s.name, s.changedLines, s.change])).toEqual([
      ['Loader', 1, 'modified'],
      ['load', 1, 'modified'],
    ]);
    expect(file.outsideSymbols).toBe(2);
  });

  it('lists every symbol written on the changed line', async () => {
    const files: Record<string, SymbolSpec[]> = {
      'src/a.ts': [
        { name: 'Base', kind: 'class', start: 3, end: 3 },
        { name: 'run', kind: 'method', parent: 'Base', start: 3, end: 3 },
      ],
    };
    const result = await run({ files, calls: [['src/b.ts', 'run', 7]] }, [
      diff('src/a.ts', [[3, 4]]),
    ]);
    const file = result.files[0]!;
    expect(file.symbols.map((s) => [s.name, s.changedLines, s.callSites])).toEqual([
      ['Base', 1, 0],
      ['run', 1, 1],
    ]);
    expect(file.outsideSymbols).toBe(1);
  });

  it('breaks ties between equal spans by the later start', async () => {
    const result = await run(
      {
        files: {
          'src/a.ts': [
            { name: 'first', kind: 'function', start: 5, end: 10 },
            { name: 'second', kind: 'function', start: 6, end: 11 },
          ],
        },
      },
      [diff('src/a.ts', [[8, 8]])],
    );
    expect(result.files[0]!.symbols.map((s) => s.name)).toEqual(['second']);
  });
});

describe('deleted and unindexed files', () => {
  it('lists every symbol of a deleted indexed file as removed with its call sites', async () => {
    const result = await run(
      {
        files: { 'src/old.ts': CLASS.slice(0, 2), 'src/use.ts': [] },
        calls: [
          ['src/use.ts', 'helper', 3],
          ['src/use.ts', 'helper', 8],
          ['src/old.ts', 'helper', 30],
        ],
      },
      [diff('src/old.ts', [], { status: 'deleted', deleted: 40 })],
    );
    const file = result.files[0]!;
    expect(file).toMatchObject({ status: 'deleted', stale: false, outsideSymbols: 0 });
    expect(file.symbols).toMatchObject([
      { name: 'helper', change: 'removed', changedLines: 5, callSites: 2, callerFiles: 1 },
      { name: 'Loader', change: 'removed', changedLines: 30, callSites: 0, callerFiles: 0 },
    ]);
    expect(result.counts).toMatchObject({ removed: 2, callSites: 2 });
  });

  it('puts files without chunks, deleted or not, into unindexed, sorted', async () => {
    const result = await run({ files: { 'src/a.ts': CLASS } }, [
      diff('z.md', [[1, 2]]),
      diff('gone.ts', [], { status: 'deleted' }),
      diff('src/a.ts', [[15, 15]]),
      diff('img.png', [], { binary: true }),
    ]);
    expect(result.unindexed).toEqual(['gone.ts', 'img.png', 'z.md']);
    expect(result.counts.files).toBe(1);
  });

  it('lists an indexed binary file without symbols or a stale check', async () => {
    const result = await run({ files: { 'src/a.ts': CLASS }, disk: { 'src/a.ts': undefined } }, [
      diff('src/a.ts', [], { binary: true }),
    ]);
    expect(result.files[0]).toMatchObject({ binary: true, symbols: [], stale: false });
  });
});

describe('call sites', () => {
  it('counts distinct call lines from other files and ignores the same file', async () => {
    const result = await run(
      {
        files: { 'src/a.ts': CLASS, 'src/b.ts': [], 'src/c.ts': [] },
        calls: [
          ['src/a.ts', 'load', 50],
          ['src/b.ts', 'load', 1],
          ['src/b.ts', 'load', 1],
          ['src/b.ts', 'load', 2],
          ['src/c.ts', 'load', 7],
        ],
      },
      [diff('src/a.ts', [[15, 15]])],
    );
    expect(result.files[0]!.symbols[0]).toMatchObject({ callSites: 3, callerFiles: 2 });
    expect(result.counts.callSites).toBe(3);
    expect(result.truncated).toBe(false);
  });

  it('sets truncated when a name hits the edge limit', async () => {
    const calls: Array<[string, string, number]> = Array.from(
      { length: MAX_CALL_EDGES },
      (_, i) => ['src/b.ts', 'load', i + 1],
    );
    const result = await run({ files: { 'src/a.ts': CLASS, 'src/b.ts': [] }, calls }, [
      diff('src/a.ts', [[15, 15]]),
    ]);
    expect(result.truncated).toBe(true);
  });
});

describe('stale detection', () => {
  const diffs = [diff('src/a.ts', [[15, 15]])];

  it('is false when the chunks match the file on disk', async () => {
    expect((await run({ files: { 'src/a.ts': CLASS } }, diffs)).files[0]!.stale).toBe(false);
  });

  it('is true when a chunk differs, and the symbols are kept', async () => {
    const result = await run(
      { files: { 'src/a.ts': CLASS }, disk: { 'src/a.ts': `extra\n${textOf(100)}` } },
      diffs,
    );
    expect(result.files[0]!.stale).toBe(true);
    expect(result.files[0]!.symbols).toHaveLength(1);
  });

  it('is true when the file is missing', async () => {
    const result = await run(
      { files: { 'src/a.ts': CLASS }, disk: { 'src/a.ts': undefined } },
      diffs,
    );
    expect(result.files[0]!.stale).toBe(true);
  });

  it('tolerates CRLF line endings on disk', async () => {
    const result = await run(
      { files: { 'src/a.ts': CLASS }, disk: { 'src/a.ts': textOf(100).replaceAll('\n', '\r\n') } },
      diffs,
    );
    expect(result.files[0]!.stale).toBe(false);
  });
});

describe('filters and cuts', () => {
  const files = {
    'src/a.ts': CLASS,
    'src/a.test.ts': CLASS,
    'lib/b.py': CLASS,
    'lib/deep/c.ts': CLASS,
  };
  const diffs = Object.keys(files).map((path) => diff(path, [[15, 15]]));

  it('skips test files unless includeTests is set', async () => {
    const without = await run({ files }, diffs);
    expect(without.testsSkipped).toBe(1);
    expect(without.files.map((f) => f.path)).toEqual(['lib/b.py', 'lib/deep/c.ts', 'src/a.ts']);
    const withTests = await run({ files }, diffs, { includeTests: true });
    expect(withTests.testsSkipped).toBe(0);
    expect(withTests.files).toHaveLength(4);
  });

  it('filters by directory prefix, by file and by language', async () => {
    const dir = await run({ files }, diffs, { path: './lib/' });
    expect(dir.files.map((f) => f.path)).toEqual(['lib/b.py', 'lib/deep/c.ts']);
    expect(dir.filteredOut).toBe(2);
    const one = await run({ files }, diffs, { path: 'src/a.ts' });
    expect(one.files.map((f) => f.path)).toEqual(['src/a.ts']);
    const all = await run({ files }, diffs, { path: '.' });
    expect(all.files).toHaveLength(3);
    const python = await run({ files }, diffs, { language: 'Python' });
    expect(python.files.map((f) => f.path)).toEqual(['lib/b.py']);
  });

  it('applies filters before the unindexed list', async () => {
    const result = await run({ files }, [diff('docs/x.md', [[1, 1]]), diff('lib/y.ts', [[1, 1]])], {
      path: 'lib',
    });
    expect(result.unindexed).toEqual(['lib/y.ts']);
  });

  it('cuts files and symbols after counting them', async () => {
    const names = Array.from({ length: MAX_CHANGED_SYMBOL_FILES + 5 }, (_, i) => `f${i}.ts`);
    const layout: Setup = {
      files: Object.fromEntries(names.map((n) => [n, [CLASS[0]!]])),
    };
    const result = await run(
      layout,
      names.map((n) => diff(n, [[6, 6]])),
    );
    expect(result.files).toHaveLength(MAX_CHANGED_SYMBOL_FILES);
    expect(result.counts.files).toBe(MAX_CHANGED_SYMBOL_FILES + 5);
    expect(result.counts.modified).toBe(MAX_CHANGED_SYMBOL_FILES + 5);
    expect(result.truncated).toBe(true);
  });

  it('stops adding symbols once MAX_CHANGED_SYMBOLS is reached', async () => {
    const symbols: SymbolSpec[] = Array.from({ length: 200 }, (_, i) => ({
      name: `fn${i}`,
      kind: 'function' as const,
      start: i * 2 + 1,
      end: i * 2 + 2,
    }));
    const layout: Setup = {
      files: { 'a.ts': symbols, 'b.ts': symbols },
      lines: { 'a.ts': 400, 'b.ts': 400 },
    };
    const result = await run(layout, [diff('a.ts', [[1, 400]]), diff('b.ts', [[1, 400]])]);
    expect(result.files.flatMap((f) => f.symbols)).toHaveLength(MAX_CHANGED_SYMBOLS);
    expect(result.counts.added + result.counts.modified).toBe(400);
    expect(result.truncated).toBe(true);
  });
});

describe('formatChangedSymbols', () => {
  it('renders files, symbols, outside lines, unindexed files and the note', async () => {
    const result = await run(
      {
        files: { 'src/a.ts': CLASS, 'src/b.ts': [], 'src/a.test.ts': CLASS },
        calls: [
          ['src/b.ts', 'load', 1],
          ['src/b.ts', 'load', 4],
        ],
        disk: { 'src/a.ts': 'changed on disk' },
      },
      [
        diff(
          'src/a.ts',
          [
            [2, 3],
            [15, 16],
          ],
          { deleted: 3 },
        ),
        diff('src/a.test.ts', [[15, 15]]),
        diff('img.png', [], { binary: true }),
      ],
    );
    expect(formatChangedSymbols(result)).toBe(
      [
        'Changed symbols against HEAD: 1 file, 1 symbol (0 added, 1 modified, 0 removed), 2 call sites from other files',
        'src/a.ts (modified, +4 -3) (index out of date: re-run repolens index)',
        '  Loader.load (method) lines 14-20  modified, 2 changed lines  2 call sites in 1 file',
        '  + 2 changed lines outside symbols',
        'Not indexed: img.png',
        '1 test file skipped (pass includeTests)',
        'Call sites match by symbol name and may be unrelated. Symbols removed from a file that still exists are named from its base version when git can read it; a pure deletion also counts as one line at its position.',
      ].join('\n'),
    );
  });

  it('renders a binary file, a ref base, many unindexed files and the truncation note', () => {
    const result: ChangedSymbols = {
      base: 'main',
      files: [
        {
          path: 'img.png',
          status: 'modified',
          language: 'unknown',
          added: 0,
          deleted: 0,
          binary: true,
          symbols: [
            {
              name: 'f',
              kind: 'function',
              startLine: 1,
              endLine: 2,
              change: 'removed',
              changedLines: 2,
              callSites: 0,
              callerFiles: 0,
            },
          ],
          outsideSymbols: 0,
          stale: false,
        },
      ],
      counts: { files: 1, added: 0, modified: 0, removed: 1, callSites: 0 },
      unindexed: Array.from({ length: 22 }, (_, i) => `u${i}.md`),
      testsSkipped: 0,
      filteredOut: 0,
      truncated: true,
    };
    const text = formatChangedSymbols(result);
    expect(text).toContain(
      'Changed symbols against main: 1 file, 1 symbol (0 added, 0 modified, 1 removed)',
    );
    expect(text).toContain('img.png (modified, binary)');
    expect(text).toContain(
      '  f (function) lines 1-2  removed, 2 changed lines  no call sites from other files',
    );
    expect(text).toContain('Not indexed: u0.md, u1.md');
    expect(text).toContain('u19.md and 2 more');
    expect(text).toContain(
      '... truncated: at most 100 files, 300 symbols and 1000 calls per name are read',
    );
  });

  it('renders the empty cases', async () => {
    expect(formatChangedSymbols(await run({ files: {} }, []))).toBe('No changes against HEAD.');
    const filtered = await run({ files: { 'src/a.ts': CLASS } }, [diff('src/a.ts', [[1, 1]])], {
      path: 'lib',
      base: 'main',
    });
    expect(formatChangedSymbols(filtered)).toBe('No changed files against main match the filters.');
    const tests = await run({ files: { 'a.test.ts': CLASS } }, [diff('a.test.ts', [[1, 1]])]);
    expect(formatChangedSymbols(tests)).toBe(
      'No changed files against HEAD match the filters.\n1 test file skipped (pass includeTests)',
    );
  });
});

describe('symbols removed from a file that still exists', () => {
  const BASE_CLASS = [
    'export function keep() {',
    '  return 1;',
    '}',
    '',
    'export class Loader {',
    '  load() {',
    '    return 1;',
    '  }',
    '',
    '  save() {',
    '    return 2;',
    '  }',
    '}',
    '',
  ].join('\n');

  const reader = (text: string | undefined) => async () => text;
  const range = (start: number, end: number) => [{ start, end }];

  const CURRENT_CLASS: SymbolSpec[] = [
    { name: 'keep', kind: 'function', start: 1, end: 3 },
    { name: 'Loader', kind: 'class', start: 5, end: 9 },
    { name: 'load', kind: 'method', parent: 'Loader', start: 6, end: 8 },
  ];

  const deletedMethod = () =>
    diff('src/a.ts', [], { removed: range(9, 12), removedAfter: [8], deleted: 4 });

  it('names a method deleted from a class with base lines, changed lines and callers', async () => {
    const result = await run(
      { files: { 'src/a.ts': CURRENT_CLASS, 'src/b.ts': [] }, calls: [['src/b.ts', 'save', 3]] },
      [deletedMethod()],
      { readBaseFile: reader(BASE_CLASS) },
    );
    const file = result.files[0]!;
    expect(file.symbols.map((s) => [s.name, s.parent, s.change, s.base])).toEqual([
      ['Loader', undefined, 'modified', undefined],
      ['save', 'Loader', 'removed', true],
    ]);
    const save = file.symbols.find((s) => s.name === 'save')!;
    expect(save).toMatchObject({
      kind: 'method',
      startLine: 10,
      endLine: 12,
      changedLines: 3,
      callSites: 1,
      callerFiles: 1,
    });
    expect(result.counts).toMatchObject({ removed: 1, callSites: 1 });
    expect(formatChangedSymbols(result)).toContain(
      'Loader.save (method) lines 10-12 in base  removed, 3 changed lines  1 call site in 1 file',
    );
  });

  it('shows a rename as the new name changed and the old name removed', async () => {
    const base = 'function oldName() {\n  return 1;\n}\n';
    const result = await run(
      { files: { 'src/a.ts': [{ name: 'newName', kind: 'function', start: 1, end: 3 }] } },
      [diff('src/a.ts', [[1, 3]], { removed: range(1, 3), deleted: 3 })],
      { readBaseFile: reader(base) },
    );
    expect(result.files[0]!.symbols.map((s) => [s.name, s.change])).toEqual([
      ['newName', 'added'],
      ['oldName', 'removed'],
    ]);
  });

  it('does not report a function moved within the file', async () => {
    const base = 'function a() {\n  return 1;\n}\n\nfunction b() {\n  return 2;\n}\n';
    const result = await run(
      {
        files: {
          'src/a.ts': [
            { name: 'b', kind: 'function', start: 1, end: 3 },
            { name: 'a', kind: 'function', start: 5, end: 7 },
          ],
        },
      },
      [diff('src/a.ts', [[1, 7]], { removed: range(1, 7), deleted: 7 })],
      { readBaseFile: reader(base) },
    );
    expect(result.counts.removed).toBe(0);
    expect(result.files[0]!.symbols.every((s) => s.base === undefined)).toBe(true);
  });

  it('matches duplicate names as a multiset', async () => {
    const base = 'function dup() {\n  return 1;\n}\n\nfunction dup() {\n  return 2;\n}\n';
    const one: SymbolSpec[] = [{ name: 'dup', kind: 'function', start: 1, end: 3 }];
    const two: SymbolSpec[] = [...one, { name: 'dup', kind: 'function', start: 5, end: 7 }];
    const removedSecond = diff('src/a.ts', [], { removed: range(4, 7), removedAfter: [3] });
    const fewer = await run({ files: { 'src/a.ts': one } }, [removedSecond], {
      readBaseFile: reader(base),
    });
    expect(fewer.files[0]!.symbols.filter((s) => s.change === 'removed')).toHaveLength(1);
    expect(fewer.files[0]!.symbols.find((s) => s.change === 'removed')!.startLine).toBe(5);
    const same = await run({ files: { 'src/a.ts': two } }, [removedSecond], {
      readBaseFile: reader(base),
    });
    expect(same.counts.removed).toBe(0);
  });

  it('keeps the old behaviour without a base reader or when the base is unreadable', async () => {
    const layout = { files: { 'src/a.ts': CURRENT_CLASS } };
    const without = await run(layout, [deletedMethod()]);
    expect(without.counts.removed).toBe(0);
    const missing = await run(layout, [deletedMethod()], { readBaseFile: reader(undefined) });
    expect(missing.counts.removed).toBe(0);
  });

  it('skips the base for added files and diffs without removed lines', async () => {
    let reads = 0;
    const readBaseFile = async () => {
      reads++;
      return BASE_CLASS;
    };
    await run({ files: { 'src/a.ts': CURRENT_CLASS } }, [diff('src/a.ts', [[1, 3]])], {
      readBaseFile,
    });
    await run(
      { files: { 'src/a.ts': CURRENT_CLASS } },
      [diff('src/a.ts', [[1, 3]], { status: 'added', removed: range(1, 2) })],
      { readBaseFile },
    );
    expect(reads).toBe(0);
  });

  it('chunks a base file of an unknown language as plain windows and names nothing', async () => {
    const result = await run(
      { files: { 'notes.txt': [] } },
      [diff('notes.txt', [], { removed: range(1, 2), removedAfter: [0] })],
      { readBaseFile: reader('a\nb\nc\n') },
    );
    expect(result.counts.removed).toBe(0);
  });

  it('still cuts the symbol list and flags truncation', async () => {
    const total = MAX_CHANGED_SYMBOLS + 1;
    const base = Array.from({ length: total }, (_, i) => `function f${i}() {}`).join('\n');
    const result = await run(
      { files: { 'src/a.ts': [{ name: 'keep', kind: 'function', start: 1, end: 1 }] } },
      [diff('src/a.ts', [], { removed: range(1, total), removedAfter: [] })],
      { readBaseFile: reader(base) },
    );
    expect(result.counts.removed).toBe(total);
    expect(result.files[0]!.symbols).toHaveLength(MAX_CHANGED_SYMBOLS);
    expect(result.truncated).toBe(true);
  });
});
