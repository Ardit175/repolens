import { describe, expect, it } from 'vitest';
import type { Chunk, SymbolKind } from './chunker/types.js';
import {
  formatSymbolOutline,
  getSymbolOutline,
  MAX_OUTLINE_FILES,
  MAX_OUTLINE_SYMBOLS,
  type SymbolOutlineInput,
} from './outline.js';
import { chunkId, InMemoryVectorStore } from './store/index.js';

interface Sym {
  name: string;
  kind?: SymbolKind;
  parent?: string;
  start?: number;
  end?: number;
}

function chunkOf(path: string, sym: Sym): Chunk {
  const start = sym.start ?? 1;
  return {
    path,
    language: path.endsWith('.py') ? 'python' : path.endsWith('.md') ? 'markdown' : 'typescript',
    name: sym.name,
    kind: sym.kind ?? 'function',
    ...(sym.parent === undefined ? {} : { parent: sym.parent }),
    startLine: start,
    endLine: sym.end ?? start + 1,
    content: `// ${sym.name}`,
    hash: `${path}:${sym.name}:${sym.parent ?? ''}:${start}`,
  };
}

async function setup(files: Record<string, Sym[]>) {
  const store = new InMemoryVectorStore();
  await store.ensureCollection(2);
  for (const [path, syms] of Object.entries(files)) {
    const items = syms.map((sym) => {
      const chunk = chunkOf(path, sym);
      return { id: chunkId(chunk), chunk, vector: [1, 0] };
    });
    await store.upsert(items);
  }
  return store;
}

async function outline(files: Record<string, Sym[]>, input?: SymbolOutlineInput) {
  return getSymbolOutline(await setup(files), input);
}

const paths = (result: { files: { path: string }[] }) => result.files.map((f) => f.path);

const AUTH: Sym[] = [
  { name: 'hash', start: 22, end: 30 },
  { name: 'AuthService', kind: 'class', start: 1, end: 20 },
  { name: 'logout', kind: 'method', parent: 'AuthService', start: 14, end: 19 },
  { name: 'login', kind: 'method', parent: 'AuthService', start: 5, end: 12 },
];

describe('getSymbolOutline', () => {
  it('lists the files under a directory and not those of a sibling with the same prefix', async () => {
    const result = await outline(
      { 'src/b.ts': [{ name: 'b' }], 'src/a.ts': [{ name: 'a' }], 'srcx/c.ts': [{ name: 'c' }] },
      { path: 'src' },
    );
    expect(paths(result)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(result).toMatchObject({ path: 'src', totalFiles: 2, totalSymbols: 2, truncated: false });
  });

  it('outlines exactly one file when the path is an indexed file', async () => {
    const result = await outline(
      { 'src/auth.ts': AUTH, 'src/auth.ts.bak': [{ name: 'old' }] },
      { path: 'src/auth.ts' },
    );
    expect(paths(result)).toEqual(['src/auth.ts']);
    expect(result.files[0]?.language).toBe('typescript');
  });

  it('orders symbols by start line', async () => {
    const result = await outline({ 'src/auth.ts': AUTH }, { path: 'src/auth.ts' });
    expect(result.files[0]?.symbols.map((s) => s.name)).toEqual([
      'AuthService',
      'login',
      'logout',
      'hash',
    ]);
    expect(result.files[0]?.symbols[1]).toEqual({
      name: 'login',
      kind: 'method',
      parent: 'AuthService',
      startLine: 5,
      endLine: 12,
    });
  });

  it('outlines every file for no path and for an empty path', async () => {
    const files = { 'a.ts': [{ name: 'a' }], 'lib/b.py': [{ name: 'b' }] };
    expect(paths(await outline(files))).toEqual(['a.ts', 'lib/b.py']);
    const empty = await outline(files, { path: '' });
    expect(paths(empty)).toEqual(['a.ts', 'lib/b.py']);
    expect(empty.path).toBe('');
  });

  it('outlines every file for the root path . and ./', async () => {
    const files = {
      'a.ts': [{ name: 'a' }],
      '.github/x.py': [{ name: 'x' }],
      'lib/b.py': [{ name: 'b' }],
    };
    for (const root of ['.', './']) {
      const result = await outline(files, { path: root });
      expect(paths(result)).toEqual(['.github/x.py', 'a.ts', 'lib/b.py']);
      expect(result.path).toBe('');
    }
  });

  it('normalises ./ prefixes and trailing slashes', async () => {
    const files = { 'src/a.ts': [{ name: 'a' }], 'lib/b.ts': [{ name: 'b' }] };
    const result = await outline(files, { path: './src/' });
    expect(result.path).toBe('src');
    expect(paths(result)).toEqual(['src/a.ts']);
  });

  it('filters by language', async () => {
    const files = { 'a.ts': [{ name: 'a' }], 'b.py': [{ name: 'b' }] };
    const result = await outline(files, { language: 'python' });
    expect(paths(result)).toEqual(['b.py']);
    expect(result.totalFiles).toBe(1);
  });

  it('filters by kind and keeps files whose symbols are all filtered out', async () => {
    const files = { 'src/auth.ts': AUTH, 'src/x.ts': [{ name: 'x' }] };
    const result = await outline(files, { kinds: ['method'] });
    expect(result.files[0]?.symbols.map((s) => s.name)).toEqual(['login', 'logout']);
    expect(result.files[1]).toEqual({ path: 'src/x.ts', language: 'typescript', symbols: [] });
    expect(result.totalSymbols).toBe(2);
  });

  it('lists a file with only fallback chunks and no symbols', async () => {
    const result = await outline({ 'readme.md': [{ name: 'readme.md', kind: 'file' }] });
    expect(result.files).toEqual([{ path: 'readme.md', language: 'markdown', symbols: [] }]);
  });

  it('cuts the symbols at the maximum and drops the remaining files', async () => {
    const many = Array.from({ length: MAX_OUTLINE_SYMBOLS - 2 }, (_, i) => ({
      name: `f${i}`,
      start: i + 1,
    }));
    const result = await outline({
      'a.ts': many,
      'b.ts': [{ name: 'b1' }, { name: 'b2' }, { name: 'b3' }, { name: 'b4' }],
      'c.ts': [{ name: 'c' }],
    });
    expect(paths(result)).toEqual(['a.ts', 'b.ts']);
    expect(result.files[1]?.symbols.map((s) => s.name)).toEqual(['b1', 'b2']);
    expect(result).toMatchObject({
      totalFiles: 3,
      totalSymbols: MAX_OUTLINE_SYMBOLS,
      truncated: true,
    });
  });

  it('is not truncated when the last file ends exactly at the symbol maximum', async () => {
    const exact = Array.from({ length: MAX_OUTLINE_SYMBOLS }, (_, i) => ({
      name: `f${i}`,
      start: i + 1,
    }));
    const result = await outline({ 'a.ts': exact });
    expect(result.totalSymbols).toBe(MAX_OUTLINE_SYMBOLS);
    expect(result.truncated).toBe(false);
  });

  it('cuts the files at the maximum and keeps the total', async () => {
    const files: Record<string, Sym[]> = {};
    for (let i = 0; i < MAX_OUTLINE_FILES + 3; i++) {
      files[`src/f${String(i).padStart(3, '0')}.ts`] = [{ name: 'f' }];
    }
    const result = await outline(files);
    expect(result.files).toHaveLength(MAX_OUTLINE_FILES);
    expect(result.totalFiles).toBe(MAX_OUTLINE_FILES + 3);
    expect(result.truncated).toBe(true);
    expect(result.files[0]?.path).toBe('src/f000.ts');
  });
});

describe('formatSymbolOutline', () => {
  it('nests members under their class and prints a directory header', async () => {
    const text = formatSymbolOutline(
      await outline(
        {
          'src/auth.ts': AUTH,
          'src/readme.md': [{ name: 'readme.md', kind: 'file' }],
          'other/z.ts': [{ name: 'z' }],
        },
        { path: 'src' },
      ),
    );
    expect(text).toBe(
      [
        'Outline of src/ (2 files, 4 symbols):',
        'src/auth.ts (typescript)',
        '  class AuthService  lines 1-20',
        '    method login  lines 5-12',
        '    method logout  lines 14-19',
        '  function hash  lines 22-30',
        'src/readme.md (markdown)',
        '  (no symbols)',
      ].join('\n'),
    );
  });

  it('prints a member whose parent is not in the file as Parent.name', async () => {
    const text = formatSymbolOutline(
      await outline({
        'src/ext.ts': [
          { name: 'extra', kind: 'method', parent: 'Base', start: 3 },
          { name: 'Local', kind: 'interface', start: 10 },
          { name: 'size', kind: 'method', parent: 'Local', start: 11 },
        ],
      }),
    );
    expect(text).toContain('  method Base.extra  lines 3-4');
    expect(text).toContain('  interface Local  lines 10-11\n    method size  lines 11-12');
  });

  it('nests the members of a nested type under it, one level deeper', async () => {
    const text = formatSymbolOutline(
      await outline({
        'src/Outer.cs': [
          { name: 'Outer', kind: 'class', start: 1, end: 2 },
          { name: 'Inner', kind: 'class', parent: 'Outer', start: 3, end: 4 },
          { name: 'Run', kind: 'method', parent: 'Inner', start: 5, end: 8 },
          { name: 'Stop', kind: 'method', parent: 'Outer', start: 10, end: 12 },
        ],
      }),
    );
    expect(text).toBe(
      [
        'Outline of the index (1 file, 4 symbols):',
        'src/Outer.cs (typescript)',
        '  class Outer  lines 1-2',
        '    class Inner  lines 3-4',
        '      method Run  lines 5-8',
        '    method Stop  lines 10-12',
      ].join('\n'),
    );
  });

  it('still prints types whose parents point at each other', async () => {
    const text = formatSymbolOutline(
      await outline({
        'src/loop.ts': [
          { name: 'A', kind: 'class', parent: 'B', start: 1 },
          { name: 'B', kind: 'class', parent: 'A', start: 5 },
        ],
      }),
    );
    expect(text).toContain('  class B.A  lines 1-2\n    class B  lines 5-6');
  });

  it('uses the file path as the target for one file and the index for no path', async () => {
    const files = { 'src/db.ts': [{ name: 'open' }] };
    expect(formatSymbolOutline(await outline(files, { path: 'src/db.ts' }))).toContain(
      'Outline of src/db.ts (1 file, 1 symbol):',
    );
    expect(formatSymbolOutline(await outline(files))).toContain(
      'Outline of the index (1 file, 1 symbol):',
    );
  });

  it('adds a truncation line', async () => {
    const files: Record<string, Sym[]> = {};
    for (let i = 0; i < MAX_OUTLINE_FILES + 1; i++) files[`f${i}.ts`] = [{ name: 'f' }];
    const lines = formatSymbolOutline(await outline(files)).split('\n');
    expect(lines.at(-1)).toBe(
      `... truncated: showing ${MAX_OUTLINE_FILES} of ${MAX_OUTLINE_FILES + 1} files and ${MAX_OUTLINE_FILES} symbols. Narrow it with a path or a kind filter.`,
    );
  });

  it('says nothing is indexed for an empty result', async () => {
    const files = { 'src/a.ts': [{ name: 'a' }] };
    expect(formatSymbolOutline(await outline(files, { path: 'lib' }))).toBe(
      'Nothing is indexed under lib.',
    );
    expect(formatSymbolOutline(await outline({}))).toBe(
      'Nothing is indexed. Run `repolens index <path>` first.',
    );
  });
});
