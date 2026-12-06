import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COCHANGE_LIMIT,
  formatCoChangePairs,
  getCoChangePairs,
  MAX_COCHANGE_LIMIT,
  MAX_FILES_PER_COMMIT,
  type CoChangePairsInput,
} from './cochange.js';
import type { CommitFiles } from './git.js';
import { InMemoryGraphStore } from './graph/store.js';
import type { GraphEdge } from './graph/types.js';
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

/** Commits newest first, each a list of files, all dated 2026-12-01. */
function commitsOf(...rows: string[][]): CommitFiles[] {
  return rows.map((files, i) => ({
    hash: `h${rows.length - i}`,
    date: '2026-12-01T10:00:00+00:00',
    files,
  }));
}

const repeat = (count: number, ...files: string[]): string[][] =>
  Array.from({ length: count }, () => files);

async function coChange(
  files: string[],
  imports: Record<string, string[]>,
  commits: CommitFiles[],
  input: Omit<CoChangePairsInput, 'commits'> = {},
) {
  const { store, graph } = await setup(files, imports);
  return getCoChangePairs(store, graph, { commits, ...input });
}

const names = (result: { pairs: { a: string; b: string }[] }) =>
  result.pairs.map((p) => `${p.a} ${p.b}`);

describe('getCoChangePairs', () => {
  it('counts pairs, computes the Jaccard coupling and fills in the fields', async () => {
    const commits = commitsOf(
      ['b.ts', 'a.ts'],
      ['a.ts', 'b.ts'],
      ['a.ts', 'b.ts'],
      ['a.ts'],
      ['b.ts'],
    );
    const result = await coChange(['a.ts', 'b.ts'], {}, commits);
    // together 3, a in 4 commits, b in 4: 3 / (4 + 4 - 3) = 0.6.
    expect(result.pairs).toEqual([
      {
        a: 'a.ts',
        b: 'b.ts',
        languageA: 'typescript',
        languageB: 'typescript',
        together: 3,
        commitsA: 4,
        commitsB: 4,
        coupling: 0.6,
        lastTogether: '2026-12-01T10:00:00+00:00',
      },
    ]);
    expect(result).toMatchObject({
      total: 1,
      truncated: false,
      commitsRead: 5,
      largeCommitsSkipped: 0,
      linkedSkipped: 0,
      minTogether: 3,
      minCoupling: 0.5,
      testsCounted: false,
      linkedIncluded: false,
      filtered: false,
    });
    expect(result.since).toBeUndefined();
  });

  it('uses the date of the newest commit that changed both files as lastTogether', async () => {
    const commits: CommitFiles[] = [
      { hash: 'h3', date: '2026-03-01T00:00:00Z', files: ['a.ts'] },
      { hash: 'h2', date: '2026-02-01T00:00:00Z', files: ['a.ts', 'b.ts'] },
      { hash: 'h1', date: '2026-01-01T00:00:00Z', files: ['a.ts', 'b.ts'] },
    ];
    const result = await coChange(['a.ts', 'b.ts'], {}, commits, {
      minTogether: 2,
      minCoupling: 0,
    });
    expect(result.pairs[0]!.lastTogether).toBe('2026-02-01T00:00:00Z');
  });

  it('applies minTogether and minCoupling and clamps them', async () => {
    const commits = commitsOf(...repeat(2, 'a.ts', 'b.ts'), ...repeat(2, 'a.ts'));
    const run = (input: Omit<CoChangePairsInput, 'commits'>) =>
      coChange(['a.ts', 'b.ts'], {}, commits, input);
    // together 2, coupling 2 / (4 + 2 - 2) = 0.5
    expect((await run({})).pairs).toHaveLength(0);
    expect((await run({ minTogether: 2 })).pairs).toHaveLength(1);
    expect((await run({ minTogether: 2, minCoupling: 0.51 })).pairs).toHaveLength(0);
    expect((await run({ minTogether: 2, minCoupling: 0.5 })).pairs).toHaveLength(1);
    const low = await run({ minTogether: 0, minCoupling: -1 });
    expect(low).toMatchObject({ minTogether: 2, minCoupling: 0 });
    expect(low.pairs).toHaveLength(1);
    expect(await run({ minTogether: 2.9 })).toMatchObject({ minTogether: 2 });
    expect(await run({ minTogether: Number.NaN, minCoupling: Number.NaN })).toMatchObject({
      minTogether: 3,
      minCoupling: 0.5,
    });
    expect(await run({ minCoupling: 7 })).toMatchObject({ minCoupling: 1 });
  });

  it('ranks by together, then coupling, then paths', async () => {
    const commits = commitsOf(
      ...repeat(4, 'a.ts', 'b.ts'),
      ...repeat(3, 'c.ts', 'd.ts'),
      ...repeat(3, 'e.ts', 'f.ts'),
      ...repeat(3, 'g.ts', 'h.ts'),
      ...repeat(1, 'g.ts'),
    );
    const files = 'abcdefgh'.split('').map((c) => `${c}.ts`);
    const result = await coChange(files, {}, commits);
    // a-b: 4 together; c-d, e-f: 3 together, coupling 1, tie broken by path; g-h: coupling 0.75.
    expect(names(result)).toEqual(['a.ts b.ts', 'c.ts d.ts', 'e.ts f.ts', 'g.ts h.ts']);
  });

  it('breaks ties between pairs of one file by the second path', async () => {
    const commits = commitsOf(...repeat(3, 'a.ts', 'c.ts', 'b.ts'));
    const result = await coChange(['a.ts', 'b.ts', 'c.ts'], {}, commits);
    expect(names(result)).toEqual(['a.ts b.ts', 'a.ts c.ts', 'b.ts c.ts']);
  });

  it('cuts the list at the limit and keeps the total', async () => {
    const commits = commitsOf(...repeat(3, 'a.ts', 'b.ts', 'c.ts'));
    const result = await coChange(['a.ts', 'b.ts', 'c.ts'], {}, commits, { limit: 2 });
    expect(result.pairs).toHaveLength(2);
    expect(result).toMatchObject({ total: 3, truncated: true });
  });

  it('clamps the limit to 1..MAX_COCHANGE_LIMIT and defaults to DEFAULT_COCHANGE_LIMIT', async () => {
    const files = Array.from({ length: 30 }, (_, i) => `f${String(i).padStart(2, '0')}.ts`);
    const commits = [...repeat(3, ...files.slice(0, 15)), ...repeat(3, ...files.slice(15))];
    const many = Array.from({ length: 30 }, (_, i) => `g${String(i).padStart(2, '0')}.ts`);
    const all = [...files, ...many];
    const run = (limit?: number) =>
      coChange(
        all,
        {},
        [...commitsOf(...commits), ...commitsOf(...repeat(3, ...many.slice(0, 15)))],
        {
          limit,
        },
      );
    expect((await run(0)).pairs).toHaveLength(1);
    expect((await run(2.9)).pairs).toHaveLength(2);
    expect((await run()).pairs).toHaveLength(DEFAULT_COCHANGE_LIMIT);
    expect((await run(Number.NaN)).pairs).toHaveLength(DEFAULT_COCHANGE_LIMIT);
    expect((await run(1000)).pairs.length).toBeLessThanOrEqual(MAX_COCHANGE_LIMIT);
    expect((await run(1000)).pairs).toHaveLength(
      Math.min((await run(1000)).total, MAX_COCHANGE_LIMIT),
    );
    expect((await run(1000)).total).toBeGreaterThan(MAX_COCHANGE_LIMIT);
  });

  it('ignores commits with more than MAX_FILES_PER_COMMIT indexed files and counts them', async () => {
    const big = Array.from({ length: MAX_FILES_PER_COMMIT + 1 }, (_, i) => `big${i}.ts`);
    const files = ['a.ts', 'b.ts', ...big];
    const commits = commitsOf(big, [...big, 'a.ts', 'b.ts'], ...repeat(3, 'a.ts', 'b.ts'));
    const result = await coChange(files, {}, commits);
    expect(result.largeCommitsSkipped).toBe(2);
    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0]).toMatchObject({ together: 3, commitsA: 3, commitsB: 3, coupling: 1 });
  });

  it('does not count unindexed files toward the commit size', async () => {
    const outside = Array.from({ length: MAX_FILES_PER_COMMIT + 5 }, (_, i) => `gone${i}.ts`);
    const commits = commitsOf(...repeat(3, 'a.ts', 'b.ts', 'nope.ts', ...outside));
    const result = await coChange(['a.ts', 'b.ts'], {}, commits);
    expect(result.largeCommitsSkipped).toBe(0);
    expect(names(result)).toEqual(['a.ts b.ts']);
  });

  it('counts a path listed twice or written with ./ once', async () => {
    const commits = commitsOf(...repeat(3, 'a.ts', './a.ts', 'b.ts'));
    const result = await coChange(['a.ts', 'b.ts'], {}, commits);
    expect(result.pairs[0]).toMatchObject({ together: 3, commitsA: 3 });
  });

  it('leaves out pairs with an import link in either direction and counts them', async () => {
    const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts'];
    const commits = commitsOf(...repeat(3, ...files));
    const result = await coChange(files, { 'b.ts': ['./a.js'], 'c.ts': ['./d.js'] }, commits);
    expect(names(result)).toEqual(['a.ts c.ts', 'a.ts d.ts', 'b.ts c.ts', 'b.ts d.ts']);
    expect(result).toMatchObject({ total: 4, linkedSkipped: 2, linkedIncluded: false });
  });

  it('does not count linked pairs below the thresholds as skipped', async () => {
    const commits = commitsOf(['a.ts', 'b.ts']);
    const result = await coChange(['a.ts', 'b.ts'], { 'a.ts': ['./b.js'] }, commits);
    expect(result).toMatchObject({ total: 0, linkedSkipped: 0 });
  });

  it('keeps linked pairs and marks them with includeLinked', async () => {
    const files = ['a.ts', 'b.ts', 'c.ts'];
    const commits = commitsOf(...repeat(3, ...files));
    const result = await coChange(files, { 'b.ts': ['./a.js'] }, commits, { includeLinked: true });
    expect(result.pairs.map((p) => [p.a, p.b, p.linked])).toEqual([
      ['a.ts', 'b.ts', true],
      ['a.ts', 'c.ts', undefined],
      ['b.ts', 'c.ts', undefined],
    ]);
    expect('linked' in result.pairs[1]!).toBe(false);
    expect(result).toMatchObject({ linkedSkipped: 0, linkedIncluded: true });
  });

  it('ignores unindexed files', async () => {
    const commits = commitsOf(...repeat(3, 'a.ts', 'b.ts', 'gone.ts'));
    expect(names(await coChange(['a.ts', 'b.ts'], {}, commits))).toEqual(['a.ts b.ts']);
  });

  it('drops test files from every commit unless includeTests is set', async () => {
    const files = ['src/a.ts', 'src/a.test.ts'];
    const commits = commitsOf(...repeat(3, 'src/a.ts', 'src/a.test.ts'));
    const byDefault = await coChange(files, {}, commits);
    expect(byDefault.pairs).toEqual([]);
    expect(byDefault.testsCounted).toBe(false);
    const withTests = await coChange(files, {}, commits, { includeTests: true });
    expect(names(withTests)).toEqual(['src/a.test.ts src/a.ts']);
    expect(withTests.testsCounted).toBe(true);
  });

  it('keeps test files out of the commit size and the commit counts', async () => {
    const tests = Array.from({ length: MAX_FILES_PER_COMMIT }, (_, i) => `t${i}.test.ts`);
    const files = ['a.ts', 'b.ts', ...tests];
    const commits = commitsOf(...repeat(3, 'a.ts', 'b.ts', ...tests));
    const result = await coChange(files, {}, commits);
    expect(result.largeCommitsSkipped).toBe(0);
    expect(result.pairs[0]).toMatchObject({ commitsA: 3, commitsB: 3 });
  });

  it('filters by whole directory, on either side, treating . as everything', async () => {
    const files = ['src/a.ts', 'srcx/b.ts', 'lib/c.ts', 'lib/d.ts'];
    const commits = commitsOf(...repeat(3, ...files));
    const inSrc = await coChange(files, {}, commits, { pathPrefix: 'src' });
    expect(names(inSrc)).toEqual(['lib/c.ts src/a.ts', 'lib/d.ts src/a.ts', 'src/a.ts srcx/b.ts']);
    expect(inSrc.filtered).toBe(true);
    const inLib = await coChange(files, {}, commits, { pathPrefix: './lib/' });
    expect(names(inLib)).toEqual([
      'lib/c.ts lib/d.ts',
      'lib/c.ts src/a.ts',
      'lib/c.ts srcx/b.ts',
      'lib/d.ts src/a.ts',
      'lib/d.ts srcx/b.ts',
    ]);
    expect((await coChange(files, {}, commits, { pathPrefix: '.' })).total).toBe(6);
    expect((await coChange(files, {}, commits, { pathPrefix: 'nothing' })).total).toBe(0);
  });

  it('filters by language when either file has it', async () => {
    const files = ['a.ts', 'b.py', 'c.py', 'notes.txt'];
    const commits = commitsOf(...repeat(3, ...files));
    const result = await coChange(files, {}, commits, { language: 'python' });
    expect(names(result)).toEqual([
      'a.ts b.py',
      'a.ts c.py',
      'b.py c.py',
      'b.py notes.txt',
      'c.py notes.txt',
    ]);
    const all = await coChange(files, {}, commits);
    expect(all.pairs.find((p) => p.b === 'notes.txt')).toMatchObject({ languageB: 'unknown' });
    expect(all.pairs.find((p) => p.a === 'a.ts' && p.b === 'b.py')).toMatchObject({
      languageA: 'typescript',
      languageB: 'python',
    });
  });

  it('applies the filters before the cut but counts skipped linked pairs before them', async () => {
    const files = ['src/a.ts', 'src/b.ts', 'lib/c.ts', 'lib/d.ts'];
    const commits = commitsOf(...repeat(3, ...files));
    const result = await coChange(files, { 'lib/d.ts': ['./c.js'] }, commits, {
      pathPrefix: 'src',
    });
    expect(result.total).toBe(5);
    expect(result.linkedSkipped).toBe(1);
  });

  it('reuses links that were passed in and records since', async () => {
    const { store, graph } = await setup(['a.ts', 'b.ts'], { 'a.ts': ['./b.js'] });
    const links = await loadFileLinks(store, graph);
    const commits = commitsOf(...repeat(3, 'a.ts', 'b.ts'));
    const result = await getCoChangePairs(store, new InMemoryGraphStore(), {
      commits,
      links,
      since: '6 months ago',
    });
    expect(result).toMatchObject({ total: 0, linkedSkipped: 1, since: '6 months ago' });
  });

  it('handles no commits', async () => {
    const result = await coChange(['a.ts'], {}, []);
    expect(result).toMatchObject({ pairs: [], total: 0, truncated: false, commitsRead: 0 });
  });
});

describe('formatCoChangePairs', () => {
  const files = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'];
  const commits = commitsOf(
    ...repeat(4, 'src/a.ts', 'src/b.ts'),
    ...repeat(1, 'src/a.ts'),
    ...repeat(3, 'src/c.ts', 'src/d.ts'),
  );
  const imports = { 'src/d.ts': ['./c.js'] };

  it('prints one line per pair with the window, the cut and the note', async () => {
    const text = formatCoChangePairs(
      await coChange(files, imports, commits, { since: '6 months ago', limit: 1 }),
    );
    expect(text).toBe(
      [
        'Co-change pairs since 6 months ago (1 of 1 pair changed together in at least 3 commits with coupling >= 0.5, no import link between them):',
        '  src/a.ts <-> src/b.ts: 4 commits together (a 5, b 4), coupling 0.8, last 2026-12-01',
        '1 pair with an import link left out. Renames are not followed; test files are not counted.',
      ].join('\n'),
    );
  });

  it('marks linked pairs, drops the no-link wording and the test sentence with includeLinked and includeTests', async () => {
    const text = formatCoChangePairs(
      await coChange(files, imports, commits, { includeLinked: true, includeTests: true }),
    );
    expect(text).toBe(
      [
        'Co-change pairs (2 of 2 pairs changed together in at least 3 commits with coupling >= 0.5):',
        '  src/a.ts <-> src/b.ts: 4 commits together (a 5, b 4), coupling 0.8, last 2026-12-01',
        '  src/c.ts <-> src/d.ts: 3 commits together (a 3, b 3), coupling 1, last 2026-12-01 [imports]',
        'Renames are not followed.',
      ].join('\n'),
    );
  });

  it('mentions skipped large commits with singular and plural wording', async () => {
    const big = Array.from({ length: MAX_FILES_PER_COMMIT + 1 }, (_, i) => `big${i}.ts`);
    const one = formatCoChangePairs(await coChange(big, {}, commitsOf(big, ['big0.ts'])));
    expect(one).toContain('1 commit with more than 50 indexed files has been skipped.');
    const two = formatCoChangePairs(await coChange(big, {}, commitsOf(big, big)));
    expect(two).toContain('2 commits with more than 50 indexed files have been skipped.');
  });

  it('says so when nothing changed together, with and without filters and a window', async () => {
    const plain = formatCoChangePairs(await coChange(files, {}, []));
    expect(plain).toBe(
      [
        'No indexed files changed together in at least 3 commits with coupling >= 0.5.',
        'Renames are not followed; test files are not counted.',
      ].join('\n'),
    );
    const filtered = formatCoChangePairs(
      await coChange(files, {}, commits, {
        language: 'python',
        since: '2026-01-01',
        minTogether: 2,
      }),
    );
    expect(filtered).toContain(
      'No indexed files that match the filters changed together in at least 2 commits with coupling >= 0.5 since 2026-01-01.',
    );
  });
});
