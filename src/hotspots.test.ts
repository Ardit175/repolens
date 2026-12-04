import { describe, expect, it } from 'vitest';
import type { FileChurn } from './git.js';
import { InMemoryGraphStore } from './graph/store.js';
import type { GraphEdge } from './graph/types.js';
import {
  DEFAULT_HOTSPOT_LIMIT,
  formatChangeHotspots,
  getChangeHotspots,
  MAX_HOTSPOT_LIMIT,
  type ChangeHotspotsInput,
} from './hotspots.js';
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

/** One churn entry per `[path, commits, lines]`, with every line counted as added. */
function churnOf(...rows: [string, number, number?][]): FileChurn[] {
  return rows.map(([path, commits, lines = 0]) => ({
    path,
    commits,
    added: lines,
    deleted: 0,
    lastChanged: '2026-11-30T09:00:00+01:00',
  }));
}

async function hotspots(
  files: string[],
  imports: Record<string, string[]>,
  churn: FileChurn[],
  input: Omit<ChangeHotspotsInput, 'churn'> = {},
) {
  const { store, graph } = await setup(files, imports);
  return getChangeHotspots(store, graph, { churn, ...input });
}

const paths = (result: { files: { path: string }[] }) => result.files.map((f) => f.path);

describe('getChangeHotspots', () => {
  it('ranks by commits times importers plus one and fills in the fields', async () => {
    const files = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
    const imports = { 'src/a.ts': ['./c.js'], 'src/b.ts': ['./c.js'] };
    const churn = churnOf(['src/a.ts', 5, 10], ['src/c.ts', 3, 7], ['src/b.ts', 2]);
    const result = await hotspots(files, imports, churn);
    // c: 3 × (2 + 1) = 9, a: 5 × 1 = 5, b: 2 × 1 = 2.
    expect(result.files).toEqual([
      {
        path: 'src/c.ts',
        language: 'typescript',
        commits: 3,
        linesChanged: 7,
        lastChanged: '2026-11-30T09:00:00+01:00',
        importers: 2,
        score: 9,
      },
      expect.objectContaining({ path: 'src/a.ts', importers: 0, score: 5, linesChanged: 10 }),
      expect.objectContaining({ path: 'src/b.ts', score: 2 }),
    ]);
    expect(result).toMatchObject({ total: 3, truncated: false, unindexed: 0, filtered: false });
    expect(result.since).toBeUndefined();
  });

  it('adds added and deleted lines together', async () => {
    const churn: FileChurn[] = [
      { path: 'a.ts', commits: 1, added: 3, deleted: 4, lastChanged: '2026-01-01T00:00:00Z' },
    ];
    expect((await hotspots(['a.ts'], {}, churn)).files[0]!.linesChanged).toBe(7);
  });

  it('breaks score ties by commits, then lines changed, then path', async () => {
    const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'u.ts'];
    // u imports d and e once each: d and e score commits × 2.
    const imports = { 'u.ts': ['./d.js', './e.js'] };
    const churn = churnOf(
      ['a.ts', 4, 1],
      ['b.ts', 4, 9],
      ['c.ts', 4, 9],
      ['d.ts', 2, 1],
      ['e.ts', 2, 1],
    );
    const result = await hotspots(files, imports, churn);
    // a, b, c, d and e all score 4; d and e score 4 with only 2 commits, so they come after.
    expect(paths(result)).toEqual(['b.ts', 'c.ts', 'a.ts', 'd.ts', 'e.ts']);
  });

  it('counts changed paths that are not indexed and does not report them', async () => {
    const churn = churnOf(['a.ts', 1], ['gone.ts', 9], ['dist/out.js', 9]);
    const result = await hotspots(['a.ts'], {}, churn);
    expect(paths(result)).toEqual(['a.ts']);
    expect(result).toMatchObject({ total: 1, unindexed: 2 });
  });

  it('does not report test files or count their imports unless includeTests is set', async () => {
    const files = ['src/a.ts', 'src/a.test.ts'];
    const imports = { 'src/a.test.ts': ['./a.js'] };
    const churn = churnOf(['src/a.ts', 2], ['src/a.test.ts', 7]);
    const byDefault = await hotspots(files, imports, churn);
    expect(byDefault.files).toEqual([expect.objectContaining({ path: 'src/a.ts', importers: 0 })]);
    expect(byDefault).toMatchObject({ unindexed: 0, testsCounted: false });
    const withTests = await hotspots(files, imports, churn, { includeTests: true });
    expect(withTests.files.map((f) => [f.path, f.importers, f.score])).toEqual([
      ['src/a.test.ts', 0, 7],
      ['src/a.ts', 1, 4],
    ]);
    expect(withTests.testsCounted).toBe(true);
  });

  it('filters by whole directory, treating . as the whole index', async () => {
    const files = ['src/a.ts', 'src2/b.ts', 'lib/c.ts'];
    const churn = churnOf(['src/a.ts', 1], ['src2/b.ts', 1], ['lib/c.ts', 1]);
    expect(paths(await hotspots(files, {}, churn, { pathPrefix: 'src' }))).toEqual(['src/a.ts']);
    expect(paths(await hotspots(files, {}, churn, { pathPrefix: './src/' }))).toEqual(['src/a.ts']);
    const root = await hotspots(files, {}, churn, { pathPrefix: '.' });
    expect(root.total).toBe(3);
    expect(root.filtered).toBe(true);
  });

  it('counts importers from the whole index when a path prefix is given', async () => {
    const files = ['src/a.ts', 'lib/c.ts'];
    const result = await hotspots(
      files,
      { 'lib/c.ts': ['../src/a.js'] },
      churnOf(['src/a.ts', 2]),
      { pathPrefix: 'src' },
    );
    expect(result.files[0]).toMatchObject({ importers: 1, score: 4 });
  });

  it('filters by language', async () => {
    const files = ['a.ts', 'b.py', 'notes.txt'];
    const churn = churnOf(['a.ts', 1], ['b.py', 3], ['notes.txt', 2]);
    expect(paths(await hotspots(files, {}, churn, { language: 'python' }))).toEqual(['b.py']);
    const all = await hotspots(files, {}, churn);
    expect(all.files.find((f) => f.path === 'notes.txt')!.language).toBe('unknown');
  });

  it('cuts the list at the limit and keeps the total', async () => {
    const files = ['a.ts', 'b.ts', 'c.ts'];
    const result = await hotspots(files, {}, churnOf(['a.ts', 3], ['b.ts', 2], ['c.ts', 1]), {
      limit: 2,
    });
    expect(paths(result)).toEqual(['a.ts', 'b.ts']);
    expect(result).toMatchObject({ total: 3, truncated: true });
  });

  it('clamps the limit to 1..MAX_HOTSPOT_LIMIT and defaults to DEFAULT_HOTSPOT_LIMIT', async () => {
    const files = Array.from({ length: MAX_HOTSPOT_LIMIT + 5 }, (_, i) => `f${i}.ts`);
    const churn = churnOf(...files.map((f): [string, number] => [f, 1]));
    const { store, graph } = await setup(files);
    const links = await loadFileLinks(store, graph);
    const run = (limit?: number) => getChangeHotspots(store, graph, { churn, links, limit });
    expect((await run(0)).files).toHaveLength(1);
    expect((await run(-3)).files).toHaveLength(1);
    expect((await run(2.9)).files).toHaveLength(2);
    expect((await run(1000)).files).toHaveLength(MAX_HOTSPOT_LIMIT);
    expect((await run()).files).toHaveLength(DEFAULT_HOTSPOT_LIMIT);
  });

  it('reuses links that were passed in and records since', async () => {
    const { store, graph } = await setup(['a.ts', 'b.ts'], { 'a.ts': ['./b.js'] });
    const links = await loadFileLinks(store, graph);
    const emptyGraph = new InMemoryGraphStore();
    const result = await getChangeHotspots(store, emptyGraph, {
      churn: churnOf(['b.ts', 1]),
      links,
      since: '6 months ago',
    });
    expect(result.files[0]).toMatchObject({ path: 'b.ts', importers: 1 });
    expect(result.since).toBe('6 months ago');
  });
});

describe('formatChangeHotspots', () => {
  const files = ['u.ts', 'a.ts', 'b.ts'];
  const imports = { 'a.ts': ['./u.js'], 'b.ts': ['./u.js'] };
  const churn = churnOf(['u.ts', 14, 320], ['a.ts', 1, 1], ['gone.ts', 2], ['also-gone.ts', 1]);

  it('prints one line per file with the window, the unindexed count and the note', async () => {
    const text = formatChangeHotspots(
      await hotspots(files, imports, churn, { since: '6 months ago', limit: 1 }),
    );
    expect(text).toBe(
      [
        'Change hotspots since 6 months ago (1 of 2 changed files, ranked by commits × (importers + 1)):',
        '  u.ts (typescript): 14 commits, 320 lines, 2 importers, score 42, last 2026-11-30',
        '2 changed paths are not in the index. Importers resolve by path only, so files used through packages have lower counts than they should; test files are not counted.',
      ].join('\n'),
    );
  });

  it('says "is" for a single unindexed path', async () => {
    const text = formatChangeHotspots(
      await hotspots(files, imports, churnOf(['a.ts', 1], ['gone.ts', 2])),
    );
    expect(text).toContain('1 changed path is not in the index.');
  });

  it('uses singular counts, drops the window and the unindexed sentence when not needed', async () => {
    const text = formatChangeHotspots(await hotspots(files, imports, churnOf(['a.ts', 1, 1])));
    expect(text).toBe(
      [
        'Change hotspots (1 of 1 changed file, ranked by commits × (importers + 1)):',
        '  a.ts (typescript): 1 commit, 1 line, 0 importers, score 1, last 2026-11-30',
        'Importers resolve by path only, so files used through packages have lower counts than they should; test files are not counted.',
      ].join('\n'),
    );
  });

  it('drops the test sentence with includeTests', async () => {
    const text = formatChangeHotspots(
      await hotspots(files, imports, churn, { includeTests: true }),
    );
    expect(text).toContain('lower counts than they should.');
    expect(text).not.toContain('test files are not counted');
  });

  it('says so when nothing indexed changed, with and without filters and a window', async () => {
    const plain = formatChangeHotspots(await hotspots(files, imports, []));
    expect(plain).toBe(
      [
        'No indexed file was changed in git history.',
        'Importers resolve by path only, so files used through packages have lower counts than they should; test files are not counted.',
      ].join('\n'),
    );
    const filtered = formatChangeHotspots(
      await hotspots(files, imports, churn, { language: 'python', since: '2026-01-01' }),
    );
    expect(filtered).toContain(
      'No indexed file that matches the filters was changed in git history since 2026-01-01.',
    );
  });
});
