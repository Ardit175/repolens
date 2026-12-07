import { describe, expect, it } from 'vitest';
import { MAX_FILES_PER_COMMIT } from './cochange.js';
import { UnknownFileError } from './deps.js';
import {
  DEFAULT_EXPERTS_LIMIT,
  formatFileExperts,
  getFileExperts,
  MAX_EXPERTS_LIMIT,
  type FileExperts,
  type FileExpertsInput,
} from './experts.js';
import type { AuthorCommit } from './git.js';
import { detectLanguage } from './language.js';
import { chunkId, InMemoryVectorStore } from './store/index.js';

async function setup(files: string[]) {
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
  return store;
}

type Row = [author: string, date: string, ...files: (string | [string, number, number])[]];

/** Commits newest first. A bare file name counts 1 added and 0 deleted lines. */
function commitsOf(...rows: Row[]): AuthorCommit[] {
  return rows.map(([author, date, ...files], i) => ({
    hash: `h${rows.length - i}`,
    date: `${date}T10:00:00+00:00`,
    author,
    files: files.map((f) =>
      typeof f === 'string'
        ? { path: f, added: 1, deleted: 0 }
        : { path: f[0], added: f[1], deleted: f[2] },
    ),
  }));
}

async function experts(
  files: string[],
  commits: AuthorCommit[],
  input: Omit<FileExpertsInput, 'commits'> = {},
) {
  return getFileExperts(await setup(files), { commits, ...input });
}

const FILES = ['src/a.ts', 'src/b.ts', 'src/a.test.ts', 'lib/c.py', 'README.md'];

describe('getFileExperts scope', () => {
  const commits = commitsOf(
    ['Bob', '2026-03-01', ['src/a.ts', 5, 2], 'src/b.ts'],
    ['Alice', '2026-02-01', ['src/a.ts', 10, 1]],
    ['Alice', '2026-01-01', 'src/a.ts', 'lib/c.py'],
  );

  it('reports one file with per-author counts, lines and dates', async () => {
    const result = await experts(FILES, commits, { path: 'src/a.ts' });
    expect(result).toMatchObject({
      path: 'src/a.ts',
      scope: 'file',
      total: 2,
      truncated: false,
      files: 1,
      filesChanged: 1,
      soleAuthorFiles: 0,
      commits: 3,
      busFactor: 1,
      commitsRead: 3,
      largeCommitsSkipped: 0,
      testsCounted: false,
      filtered: false,
    });
    expect(result.experts).toEqual([
      {
        author: 'Alice',
        commits: 2,
        files: 1,
        added: 11,
        deleted: 1,
        share: 0.67,
        firstChange: '2026-01-01T10:00:00+00:00',
        lastChange: '2026-02-01T10:00:00+00:00',
      },
      {
        author: 'Bob',
        commits: 1,
        files: 1,
        added: 5,
        deleted: 2,
        share: 0.33,
        firstChange: '2026-03-01T10:00:00+00:00',
        lastChange: '2026-03-01T10:00:00+00:00',
      },
    ]);
    expect(result).not.toHaveProperty('since');
  });

  it('reports a directory and normalises the path', async () => {
    const result = await experts(FILES, commits, { path: './src/', since: '1 year ago' });
    expect(result).toMatchObject({
      path: 'src/',
      scope: 'directory',
      files: 2,
      filesChanged: 2,
      soleAuthorFiles: 1,
      commits: 3,
      since: '1 year ago',
    });
    expect(result.experts.map((e) => [e.author, e.commits, e.files])).toEqual([
      ['Alice', 2, 1],
      ['Bob', 1, 2],
    ]);
  });

  it('covers the whole index for "." and for no path', async () => {
    const dot = await experts(FILES, commits, { path: '.' });
    const none = await experts(FILES, commits);
    expect(none).toEqual(dot);
    expect(dot).toMatchObject({ path: '.', scope: 'directory', files: 4, filesChanged: 3 });
    expect(dot.soleAuthorFiles).toBe(2);
  });

  it('throws UnknownFileError for a path that matches nothing', async () => {
    await expect(experts(FILES, commits, { path: 'nope/x.ts' })).rejects.toThrow(
      new UnknownFileError('nope/x.ts is not an indexed file or directory'),
    );
    await expect(experts(FILES, commits, { path: 'sr' })).rejects.toBeInstanceOf(UnknownFileError);
  });

  it('ignores unindexed paths in commits', async () => {
    const result = await experts(
      FILES,
      commitsOf(['Alice', '2026-01-01', 'gone.ts'], ['Bob', '2026-01-02', 'src/a.ts']),
    );
    expect(result.commits).toBe(1);
    expect(result.experts.map((e) => e.author)).toEqual(['Bob']);
  });
});

describe('getFileExperts ranking', () => {
  it('ranks by commits, then lines, then author', async () => {
    const commits = commitsOf(
      ['Zed', '2026-01-05', ['src/a.ts', 1, 1]],
      ['Cy', '2026-01-04', ['src/a.ts', 1, 1]],
      ['Bea', '2026-01-03', ['src/a.ts', 9, 0]],
      ['Abe', '2026-01-02', ['src/a.ts', 1, 0]],
      ['Abe', '2026-01-01', ['src/a.ts', 1, 0]],
    );
    const result = await experts(FILES, commits);
    expect(result.experts.map((e) => e.author)).toEqual(['Abe', 'Bea', 'Cy', 'Zed']);
  });

  it('rounds the share to 2 decimals', async () => {
    const commits = commitsOf(
      ['A', '2026-01-03', 'src/a.ts'],
      ['B', '2026-01-02', 'src/a.ts'],
      ['C', '2026-01-01', 'src/a.ts'],
    );
    expect((await experts(FILES, commits)).experts.map((e) => e.share)).toEqual([0.33, 0.33, 0.33]);
  });

  it('uses the earliest and latest date whatever the commit order', async () => {
    const commits = commitsOf(
      ['A', '2026-02-01', 'src/a.ts'],
      ['A', '2026-03-01', 'src/a.ts'],
      ['A', '2026-01-01', 'src/a.ts'],
    );
    const [a] = (await experts(FILES, commits)).experts;
    expect(a!.firstChange.slice(0, 10)).toBe('2026-01-01');
    expect(a!.lastChange.slice(0, 10)).toBe('2026-03-01');
  });

  it('clamps the limit and reports truncation', async () => {
    const names = Array.from({ length: 60 }, (_, i) => `Author ${String(i).padStart(2, '0')}`);
    const commits = commitsOf(...names.map((n): Row => [n, '2026-01-01', 'src/a.ts']));
    const def = await experts(FILES, commits);
    expect(def.experts).toHaveLength(DEFAULT_EXPERTS_LIMIT);
    expect(def).toMatchObject({ total: 60, truncated: true });
    expect((await experts(FILES, commits, { limit: 1000 })).experts).toHaveLength(
      MAX_EXPERTS_LIMIT,
    );
    expect((await experts(FILES, commits, { limit: 0 })).experts).toHaveLength(1);
    expect((await experts(FILES, commits, { limit: 2.9 })).experts).toHaveLength(2);
    expect((await experts(FILES, commits, { limit: Number.NaN })).experts).toHaveLength(
      DEFAULT_EXPERTS_LIMIT,
    );
    const exact = await experts(FILES, commits.slice(0, 50), { limit: 50 });
    expect(exact).toMatchObject({ total: 50, truncated: false });
  });
});

describe('getFileExperts bus factor', () => {
  const busFactor = async (...authors: string[]) =>
    (await experts(FILES, commitsOf(...authors.map((a): Row => [a, '2026-01-01', 'src/a.ts']))))
      .busFactor;

  it('is 0 without commits', async () => {
    expect(await busFactor()).toBe(0);
    expect((await experts(FILES, commitsOf(['A', '2026-01-01', 'gone.ts']))).busFactor).toBe(0);
  });

  it('is 1 when one author has more than half', async () => {
    expect(await busFactor('A', 'A', 'B')).toBe(1);
    expect(await busFactor('A')).toBe(1);
  });

  it('needs two authors when the top one has exactly half or less', async () => {
    expect(await busFactor('A', 'A', 'B', 'B')).toBe(2);
    expect(await busFactor('A', 'A', 'B', 'C', 'D')).toBe(2);
    expect(await busFactor('A', 'B', 'C', 'D')).toBe(3);
  });

  it('is computed over all authors, not only the reported ones', async () => {
    const commits = commitsOf(
      ...['A', 'B', 'C', 'D', 'E'].map((a): Row => [a, '2026-01-01', 'src/a.ts']),
    );
    const result = await experts(FILES, commits, { limit: 1 });
    expect(result.experts).toHaveLength(1);
    expect(result.busFactor).toBe(3);
  });
});

describe('getFileExperts filters', () => {
  const commits = commitsOf(
    ['Bob', '2026-01-03', 'src/a.test.ts'],
    ['Alice', '2026-01-02', 'src/a.ts', 'src/a.test.ts'],
    ['Cy', '2026-01-01', 'lib/c.py'],
  );

  it('leaves test files out of directory scope by default', async () => {
    const result = await experts(FILES, commits);
    expect(result).toMatchObject({ files: 4, commits: 2, testsCounted: false });
    expect(result.experts.map((e) => e.author)).toEqual(['Alice', 'Cy']);
    expect(result.experts[0]!.files).toBe(1);
  });

  it('counts test files with includeTests', async () => {
    const result = await experts(FILES, commits, { includeTests: true });
    expect(result).toMatchObject({ files: 5, commits: 3, testsCounted: true });
    expect(result.experts.find((e) => e.author === 'Alice')!.files).toBe(2);
  });

  it('keeps a requested test file in file scope', async () => {
    const result = await experts(FILES, commits, { path: 'src/a.test.ts' });
    expect(result).toMatchObject({ scope: 'file', files: 1, commits: 2, testsCounted: false });
    expect(result.experts.map((e) => e.author)).toEqual(['Alice', 'Bob']);
  });

  it('filters directory scope by language and ignores the filter for a file', async () => {
    const python = await experts(FILES, commits, { language: 'python' });
    expect(python).toMatchObject({ files: 1, commits: 1, filtered: true });
    expect(python.experts.map((e) => e.author)).toEqual(['Cy']);
    const file = await experts(FILES, commits, { path: 'src/a.ts', language: 'python' });
    expect(file).toMatchObject({ scope: 'file', commits: 1, filtered: true });
  });

  it('matches the unknown language for files without a known one', async () => {
    const result = await experts(['x.zzz', 'src/a.ts'], commitsOf(['A', '2026-01-01', 'x.zzz']), {
      language: 'unknown',
    });
    expect(result).toMatchObject({ files: 1, commits: 1 });
  });

  it('skips a commit with more than MAX_FILES_PER_COMMIT considered files', async () => {
    const many = Array.from({ length: MAX_FILES_PER_COMMIT + 1 }, (_, i) => `gen/f${i}.ts`);
    const result = await experts(
      [...FILES, ...many],
      commitsOf(['Big', '2026-01-02', ...many, 'src/a.ts'], ['Small', '2026-01-01', 'src/a.ts']),
      { path: 'src' },
    );
    expect(result).toMatchObject({ commits: 1, commitsRead: 2, largeCommitsSkipped: 1 });
    expect(result.experts.map((e) => e.author)).toEqual(['Small']);
  });

  it('does not count test files towards the large commit limit', async () => {
    const tests = Array.from({ length: MAX_FILES_PER_COMMIT + 1 }, (_, i) => `t/f${i}.test.ts`);
    const result = await experts(
      [...FILES, ...tests],
      commitsOf(['A', '2026-01-01', ...tests, 'src/a.ts']),
    );
    expect(result).toMatchObject({ commits: 1, largeCommitsSkipped: 0 });
  });
});

describe('formatFileExperts', () => {
  const commits = commitsOf(
    ['Alice Smith', '2026-11-30', ['src/a.ts', 20, 5], ['src/b.ts', 10, 5]],
    ['Bob', '2026-06-01', 'src/b.ts'],
    ['Alice Smith', '2026-01-02', ['src/a.ts', 90, 30]],
  );

  it('formats a file', async () => {
    const result = await experts(FILES, commits, { path: 'src/a.ts', since: '6 months ago' });
    expect(formatFileExperts(result)).toBe(
      [
        'Experts for src/a.ts (file, 2 commits since 6 months ago, bus factor 1):',
        '  Alice Smith: 2 commits (100%), +110 -35, 2026-01-02 to 2026-11-30',
        'Renames are not followed; test files are not counted.',
      ].join('\n'),
    );
  });

  it('formats a directory', async () => {
    const result = await experts(FILES, commits, { path: 'src' });
    expect(formatFileExperts(result)).toBe(
      [
        'Experts for src (directory, 3 commits, bus factor 1):',
        '  Alice Smith: 2 commits (67%), 2 files, +120 -40, 2026-01-02 to 2026-11-30',
        '  Bob: 1 commit (33%), 1 file, +1 -0, 2026-06-01 to 2026-06-01',
        'Single-author files: 1 of 2 changed.',
        'Renames are not followed; test files are not counted.',
      ].join('\n'),
    );
  });

  it('mentions truncation, skipped commits and counted tests', async () => {
    const many = Array.from({ length: MAX_FILES_PER_COMMIT + 1 }, (_, i) => `gen/f${i}.ts`);
    const authors = ['A', 'B', 'C'].map((a): Row => [a, '2026-01-01', 'src/a.ts']);
    const result = await experts(
      [...FILES, ...many],
      commitsOf(['Big', '2026-01-02', ...many], ...authors),
      { limit: 2, includeTests: true },
    );
    const lines = formatFileExperts(result).split('\n');
    expect(lines[0]).toBe(
      'Experts for . (directory, 3 commits, bus factor 2) (showing 2 of 3 authors):',
    );
    expect(lines.at(-2)).toBe('Single-author files: 0 of 1 changed.');
    expect(lines.at(-1)).toBe(
      '1 commit with more than 50 indexed files has been skipped. Renames are not followed.',
    );
  });

  it('formats the empty case', async () => {
    const empty = await experts(FILES, [], { path: 'src', since: '2 weeks ago' });
    expect(formatFileExperts(empty)).toBe(
      [
        'No commits found for src since 2 weeks ago.',
        'Renames are not followed; test files are not counted.',
      ].join('\n'),
    );
  });

  it('uses the plural for several skipped commits', () => {
    const result = {
      path: '.',
      scope: 'directory',
      experts: [],
      total: 0,
      truncated: false,
      files: 0,
      filesChanged: 0,
      soleAuthorFiles: 0,
      commits: 0,
      busFactor: 0,
      commitsRead: 2,
      largeCommitsSkipped: 2,
      testsCounted: true,
      filtered: false,
    } satisfies FileExperts;
    expect(formatFileExperts(result)).toBe(
      'No commits found for ..\n2 commits with more than 50 indexed files have been skipped. Renames are not followed.',
    );
  });
});
