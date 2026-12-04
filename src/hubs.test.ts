import { describe, expect, it } from 'vitest';
import { InMemoryGraphStore } from './graph/store.js';
import type { GraphEdge } from './graph/types.js';
import {
  DEFAULT_HUB_LIMIT,
  formatHubFiles,
  getHubFiles,
  importerCounts,
  MAX_HUB_LIMIT,
  type HubFilesInput,
} from './hubs.js';
import { detectLanguage } from './language.js';
import { loadFileLinks } from './map/links.js';
import { chunkId, InMemoryVectorStore } from './store/index.js';

/** Files plus their imports as module specifiers, one import per line. */
async function setup(files: string[], imports: Record<string, string[]> = {}) {
  const store = new InMemoryVectorStore();
  await store.ensureCollection(2);
  for (const path of files) {
    const chunk = {
      path,
      language: detectLanguage(path) ?? ('markdown' as const),
      name: 'c',
      kind: 'file' as const,
      startLine: 1,
      endLine: 1,
      content: path,
      hash: path,
    };
    await store.upsert([{ id: chunkId(chunk), chunk, vector: [1, 0] }]);
  }
  const graph = new InMemoryGraphStore();
  for (const [path, modules] of Object.entries(imports)) {
    const edges: GraphEdge[] = modules.map((module, i) => ({
      path,
      language: 'typescript',
      kind: 'import',
      target: '*',
      module,
      line: i + 1,
    }));
    await graph.replaceFile(path, 'h', edges);
  }
  return { store, graph };
}

async function hubs(
  files: string[],
  imports: Record<string, string[]> = {},
  input?: HubFilesInput,
) {
  const { store, graph } = await setup(files, imports);
  return getHubFiles(store, graph, input);
}

const paths = (result: { files: { path: string }[] }) => result.files.map((f) => f.path);

describe('getHubFiles', () => {
  it('ranks by importers, then reach, then path', async () => {
    const files = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts', 'src/f.ts'];
    const result = await hubs(files, {
      'src/a.ts': ['./c.js', './d.js'],
      'src/b.ts': ['./c.js', './e.js'],
      'src/d.ts': ['./e.js'],
      'src/f.ts': ['./d.js'],
    });
    // c: 2 importers (a, b), reach 2. d: 2 importers (a, f), reach 2. e: 2 importers (b, d), reach 4.
    expect(result.files).toEqual([
      { path: 'src/e.ts', language: 'typescript', importers: 2, reach: 4, imports: 0 },
      { path: 'src/c.ts', language: 'typescript', importers: 2, reach: 2, imports: 0 },
      { path: 'src/d.ts', language: 'typescript', importers: 2, reach: 2, imports: 1 },
    ]);
    expect(result).toMatchObject({ total: 3, linked: 6, truncated: false });
  });

  it('counts reach through a chain of imports', async () => {
    const result = await hubs(['a.ts', 'b.ts', 'c.ts', 'd.ts'], {
      'a.ts': ['./b.js'],
      'b.ts': ['./c.js'],
      'c.ts': ['./d.js'],
    });
    expect(result.files.map((f) => [f.path, f.importers, f.reach])).toEqual([
      ['d.ts', 1, 3],
      ['c.ts', 1, 2],
      ['b.ts', 1, 1],
    ]);
  });

  it('ends on a cycle and does not count a file as reaching itself', async () => {
    const result = await hubs(['a.ts', 'b.ts', 'c.ts'], {
      'a.ts': ['./b.js'],
      'b.ts': ['./c.js'],
      'c.ts': ['./a.js'],
    });
    expect(result.files.map((f) => [f.path, f.importers, f.reach])).toEqual([
      ['a.ts', 1, 2],
      ['b.ts', 1, 2],
      ['c.ts', 1, 2],
    ]);
  });

  it('counts duplicate edges and self imports once or not at all', async () => {
    const result = await hubs(['a.ts', 'b.ts'], {
      'a.ts': ['./b.js', './b', './b.js'],
      'b.ts': ['./b.js'],
    });
    expect(result.files).toEqual([
      { path: 'b.ts', language: 'typescript', importers: 1, reach: 1, imports: 0 },
    ]);
  });

  it('ignores imports from test files unless includeTests is set', async () => {
    const files = ['src/a.ts', 'src/a.test.ts', 'src/b.ts'];
    const imports = { 'src/a.test.ts': ['./a.js'], 'src/b.ts': ['./a.js'] };
    const byDefault = await hubs(files, imports);
    expect(byDefault.files).toEqual([
      { path: 'src/a.ts', language: 'typescript', importers: 1, reach: 1, imports: 0 },
    ]);
    expect(byDefault.linked).toBe(2);
    const withTests = await hubs(files, imports, { includeTests: true });
    expect(withTests.files[0]).toMatchObject({ path: 'src/a.ts', importers: 2, reach: 2 });
    expect(withTests.linked).toBe(3);
  });

  it('does not report test files unless includeTests is set', async () => {
    const files = ['src/helper.test.ts', 'src/a.test.ts', 'src/b.ts'];
    const imports = { 'src/a.test.ts': ['./helper.test.js'], 'src/b.ts': ['./a.test.js'] };
    expect(paths(await hubs(files, imports))).toEqual([]);
    const withTests = await hubs(files, imports, { includeTests: true });
    expect(paths(withTests)).toEqual(['src/helper.test.ts', 'src/a.test.ts']);
  });

  it('filters by path prefix but counts importers from the whole index', async () => {
    const files = ['src/a.ts', 'src/b.ts', 'lib/c.ts', 'lib/d.ts'];
    const imports = { 'lib/c.ts': ['../src/b.js'], 'lib/d.ts': ['../src/b.js', './c.js'] };
    const result = await hubs(files, imports, { pathPrefix: './src' });
    expect(result.files).toEqual([
      { path: 'src/b.ts', language: 'typescript', importers: 2, reach: 2, imports: 0 },
    ]);
    expect(result.total).toBe(1);
    const root = await hubs(files, imports, { pathPrefix: '.' });
    expect(paths(root)).toEqual(paths(await hubs(files, imports)));
  });

  it('filters by language', async () => {
    const files = ['src/a.ts', 'src/b.ts', 'lib/c.py', 'lib/d.py'];
    const imports = { 'src/a.ts': ['./b.js'], 'lib/d.py': ['.c'] };
    const result = await hubs(files, imports, { language: 'typescript' });
    expect(paths(result)).toEqual(['src/b.ts']);
  });

  it('reports unknown for a file whose language is not detected', async () => {
    const edge: GraphEdge = {
      path: 'a.ts',
      language: 'typescript',
      kind: 'import',
      target: '*',
      module: './notes.txt',
      line: 1,
    };
    const { store, graph } = await setup(['a.ts', 'notes.txt']);
    await graph.replaceFile('a.ts', 'h', [edge]);
    const result = await getHubFiles(store, graph, {
      links: {
        ...(await loadFileLinks(store, graph)),
        resolved: [{ from: 'a.ts', to: 'notes.txt', edge }],
      },
    });
    expect(result.files[0]).toMatchObject({ path: 'notes.txt', language: 'unknown' });
  });

  it('cuts the list at the limit and keeps the total', async () => {
    const files = ['hub.ts', 'a.ts', 'b.ts', 'c.ts'];
    const imports = {
      'a.ts': ['./hub.js', './b.js'],
      'b.ts': ['./hub.js', './c.js'],
      'c.ts': ['./hub.js'],
    };
    const result = await hubs(files, imports, { limit: 2 });
    expect(paths(result)).toEqual(['hub.ts', 'c.ts']);
    expect(result).toMatchObject({ total: 3, truncated: true });
  });

  it('clamps the limit to 1..MAX_HUB_LIMIT and defaults to DEFAULT_HUB_LIMIT', async () => {
    const count = MAX_HUB_LIMIT + 5;
    const files = ['src/user.ts'];
    const imports: Record<string, string[]> = { 'src/user.ts': [] };
    for (let i = 0; i < count; i++) {
      const name = `f${String(i).padStart(3, '0')}`;
      files.push(`src/${name}.ts`);
      imports['src/user.ts']!.push(`./${name}.js`);
    }
    const { store, graph } = await setup(files, imports);
    const links = await loadFileLinks(store, graph);
    const run = (limit?: number) => getHubFiles(store, graph, { links, limit });
    expect((await run(0)).files).toHaveLength(1);
    expect((await run(-3)).files).toHaveLength(1);
    expect((await run(2.9)).files).toHaveLength(2);
    expect((await run(1000)).files).toHaveLength(MAX_HUB_LIMIT);
    expect((await run()).files).toHaveLength(DEFAULT_HUB_LIMIT);
    expect((await run(1000)).truncated).toBe(true);
  });

  it('reuses links that were passed in without reading the stores', async () => {
    const { store, graph } = await setup(['src/a.ts', 'src/b.ts'], { 'src/a.ts': ['./b.js'] });
    const links = await loadFileLinks(store, graph);
    const untouched = {
      listIdsByPath: () => Promise.reject(new Error('store was read')),
    } as unknown as InMemoryVectorStore;
    const result = await getHubFiles(untouched, graph, { links });
    expect(paths(result)).toEqual(['src/b.ts']);
  });
});

describe('importerCounts', () => {
  it('counts distinct importers per file and drops self imports and test files by default', async () => {
    const files = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/a.test.ts'];
    const imports = {
      'src/a.ts': ['./c.js', './c', './a.js'],
      'src/b.ts': ['./c.js'],
      'src/a.test.ts': ['./a.js', './c.js'],
    };
    const { store, graph } = await setup(files, imports);
    const links = await loadFileLinks(store, graph);
    expect(importerCounts(links, false)).toEqual(new Map([['src/c.ts', 2]]));
    expect(importerCounts(links, true)).toEqual(
      new Map([
        ['src/c.ts', 3],
        ['src/a.ts', 1],
      ]),
    );
  });
});

describe('formatHubFiles', () => {
  const files = ['u.ts', 'a.ts', 'b.ts', 'c.ts'];
  const imports = { 'a.ts': ['./u.js', './b.js'], 'b.ts': ['./u.js'], 'c.ts': ['./u.js'] };

  it('prints one line per file with singular and plural counts and the note', async () => {
    const text = formatHubFiles(await hubs(files, imports));
    expect(text).toBe(
      [
        'Hub files (2 of 2 files with importers, ranked by direct importers):',
        '  u.ts (typescript): 3 importers, reach 3, imports 0',
        '  b.ts (typescript): 1 importer, reach 1, imports 1',
        'Counted over 4 linked files. Imports resolve by path only, so files used through packages, C# namespaces or Swift modules have lower counts than they should; test files are not counted.',
      ].join('\n'),
    );
  });

  it('shows N of TOTAL when truncated and drops the test sentence with includeTests', async () => {
    const input = { limit: 1, includeTests: true };
    const text = formatHubFiles(await hubs(files, imports, input));
    expect(text).toContain('Hub files (1 of 2 files with importers');
    expect(text).toContain('have lower counts than they should.');
    expect(text).not.toContain('test files are not counted');
  });

  it('says so when nothing has importers, and names the filters when used', async () => {
    const plain = formatHubFiles(await hubs(['a.ts', 'b.ts']));
    expect(plain).toBe(
      [
        'No indexed file is imported by another indexed file.',
        'Imports resolve by path only, so files used through packages, C# namespaces or Swift modules have lower counts than they should; test files are not counted.',
      ].join('\n'),
    );
    const input = { pathPrefix: 'src' };
    const filtered = formatHubFiles(await hubs(['a.ts'], {}, input));
    expect(filtered).toContain('No indexed file that matches the filters is imported');
  });

  it('records whether tests were counted and whether a filter was used', async () => {
    expect(await hubs(['a.ts'])).toMatchObject({ testsCounted: false, filtered: false });
    expect(await hubs(['a.ts'], {}, { includeTests: true, language: 'python' })).toMatchObject({
      testsCounted: true,
      filtered: true,
    });
  });

  it('writes a singular total', async () => {
    const text = formatHubFiles(await hubs(['a.ts', 'b.ts'], { 'a.ts': ['./b.js'] }));
    expect(text).toContain('Hub files (1 of 1 file with importers');
  });
});
