import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  authorCommits,
  baseFileReader,
  changedFiles,
  commitFiles,
  diffHunks,
  fileChurn,
  GitError,
  parseAuthorLog,
  parseNameOnlyLog,
  parseNumstatLog,
  parseUnifiedDiff,
  unquoteGitPath,
} from './git.js';

let repo: string;

function git(...args: string[]): void {
  execFileSync(
    'git',
    ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { stdio: 'pipe' },
  );
}

function write(rel: string, content = 'x'): void {
  const full = path.join(repo, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function commitAll(message: string): void {
  git('add', '-A');
  git('-c', 'commit.gpgsign=false', 'commit', '-m', message);
}

/** Commits everything with fixed author and committer dates. */
function commitAllAt(message: string, date: string): void {
  git('add', '-A');
  execFileSync(
    'git',
    [
      '-C',
      repo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      message,
    ],
    { stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } },
  );
}

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'repolens-git-'));
  git('init', '-b', 'main');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe('changedFiles against HEAD', () => {
  it('lists modified, staged and untracked files, sorted', async () => {
    write('a.ts', '1');
    write('b.ts', '1');
    write('src/c.ts', '1');
    commitAll('init');
    write('a.ts', '2');
    write('b.ts', '2');
    git('add', 'b.ts');
    write('src/new.ts');
    expect(await changedFiles(repo)).toEqual(['a.ts', 'b.ts', 'src/new.ts']);
  });

  it('returns nothing for a clean tree', async () => {
    write('a.ts');
    commitAll('init');
    expect(await changedFiles(repo)).toEqual([]);
  });

  it('excludes ignored files', async () => {
    write('.gitignore', 'dist/\n');
    write('a.ts');
    commitAll('init');
    write('dist/out.js');
    write('b.ts');
    expect(await changedFiles(repo)).toEqual(['b.ts']);
  });

  it('lists a file moved with git mv under its old and new path', async () => {
    write('src/old.ts', 'export const value = 1;\n');
    write('keep.ts');
    commitAll('init');
    git('mv', 'src/old.ts', 'src/new.ts');
    expect(await changedFiles(repo)).toEqual(['src/new.ts', 'src/old.ts']);
  });

  it('includes deleted files', async () => {
    write('a.ts');
    write('b.ts');
    commitAll('init');
    rmSync(path.join(repo, 'a.ts'));
    expect(await changedFiles(repo)).toEqual(['a.ts']);
  });

  it('gives paths relative to a subdirectory root and skips files outside it', async () => {
    write('pkg/a.ts', '1');
    write('other/b.ts', '1');
    commitAll('init');
    write('pkg/a.ts', '2');
    write('pkg/deep/new.ts');
    write('other/b.ts', '2');
    expect(await changedFiles(path.join(repo, 'pkg'))).toEqual(['a.ts', 'deep/new.ts']);
  });

  it('keeps file names with spaces intact', async () => {
    write('a.ts');
    commitAll('init');
    write('my file.ts');
    expect(await changedFiles(repo)).toEqual(['my file.ts']);
  });

  it('returns untracked files in a repository without commits', async () => {
    write('a.ts');
    write('src/b.ts');
    expect(await changedFiles(repo)).toEqual(['a.ts', 'src/b.ts']);
  });
});

describe('changedFiles against a ref', () => {
  it('includes branch commits and uncommitted work but not newer commits on the ref', async () => {
    write('base.ts');
    commitAll('init');
    git('checkout', '-b', 'feature');
    write('feature.ts');
    commitAll('feature work');
    git('checkout', 'main');
    write('later-on-main.ts');
    commitAll('main moves on');
    git('checkout', 'feature');
    write('base.ts', 'edited');
    write('untracked.ts');
    expect(await changedFiles(repo, 'main')).toEqual(['base.ts', 'feature.ts', 'untracked.ts']);
  });

  it('lists a file renamed in a branch commit under both paths', async () => {
    write('lib/util.py', 'def helper():\n    return 1\n');
    commitAll('init');
    git('checkout', '-b', 'feature');
    git('mv', 'lib/util.py', 'lib/helpers.py');
    commitAll('rename');
    expect(await changedFiles(repo, 'main')).toEqual(['lib/helpers.py', 'lib/util.py']);
  });

  it('throws a GitError for an unknown ref', async () => {
    write('a.ts');
    commitAll('init');
    await expect(changedFiles(repo, 'nope')).rejects.toThrow(
      new GitError('unknown git ref "nope"'),
    );
  });

  it('rejects a ref that starts with a dash without calling git with it', async () => {
    write('a.ts');
    commitAll('init');
    const attempt = changedFiles(repo, '--output=pwned.txt');
    await expect(attempt).rejects.toBeInstanceOf(GitError);
    await expect(attempt).rejects.toThrow('invalid git ref');
  });
});

describe('changedFiles outside a repository', () => {
  it('throws a GitError', async () => {
    const plain = mkdtempSync(path.join(tmpdir(), 'repolens-nogit-'));
    try {
      await expect(changedFiles(plain)).rejects.toThrow(
        new GitError(`${plain} is not inside a git repository`),
      );
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});

const marker = (hash: string, date: string) => `\x01${hash} ${date}\0\n`;

describe('parseNumstatLog', () => {
  it('returns nothing for empty output', () => {
    expect(parseNumstatLog('')).toEqual([]);
  });

  it('sums commits and lines per file, keeps the newest date and sorts by path', () => {
    const output =
      marker('h2', '2026-02-01T10:00:00+00:00') +
      ['1\t2\tb.ts', '5\t0\ta.ts'].join('\0') +
      '\0' +
      marker('h1', '2026-01-01T10:00:00+00:00').slice(0, -1) +
      ['3\t4\tb.ts'].join('\0') +
      '\0';
    expect(parseNumstatLog(output)).toEqual([
      { path: 'a.ts', commits: 1, added: 5, deleted: 0, lastChanged: '2026-02-01T10:00:00+00:00' },
      { path: 'b.ts', commits: 2, added: 4, deleted: 6, lastChanged: '2026-02-01T10:00:00+00:00' },
    ]);
  });

  it('keeps paths with spaces, tabs and unicode, and counts binary changes as zero lines', () => {
    const output =
      marker('h1', '2026-01-01T00:00:00+00:00') +
      ['1\t1\tmy file.ts', '2\t0\twith\ttab.ts', '-\t-\timg/é.png'].join('\0') +
      '\0';
    expect(parseNumstatLog(output).map((f) => [f.path, f.commits, f.added, f.deleted])).toEqual([
      ['img/é.png', 1, 0, 0],
      ['my file.ts', 1, 1, 1],
      ['with\ttab.ts', 1, 2, 0],
    ]);
  });

  it('skips commits that touch no file and entries it cannot read', () => {
    const output =
      marker('h2', '2026-02-01T00:00:00+00:00') +
      marker('h1', '2026-01-01T00:00:00+00:00').slice(0, -1) +
      'garbage\0' +
      '1\t1\ta.ts\0';
    expect(parseNumstatLog(output)).toEqual([
      { path: 'a.ts', commits: 1, added: 1, deleted: 1, lastChanged: '2026-01-01T00:00:00+00:00' },
    ]);
  });
});

describe('fileChurn', () => {
  it('counts commits, added and deleted lines per file, sorted by path', async () => {
    write('src/b.ts', '1\n2\n3\n');
    write('a.ts', '1\n');
    commitAll('init');
    write('src/b.ts', '1\n2\n3\n4\n5\n');
    commitAll('grow b');
    write('src/b.ts', '1\n');
    write('a.ts', '1\n2\n');
    commitAll('shrink b, grow a');
    const churn = await fileChurn(repo);
    expect(churn.map((f) => [f.path, f.commits, f.added, f.deleted])).toEqual([
      ['a.ts', 2, 2, 0],
      ['src/b.ts', 3, 5, 4],
    ]);
    expect(churn[0]!.lastChanged).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/,
    );
  });

  it('does not count merge commits', async () => {
    write('a.ts', '1\n');
    commitAll('init');
    git('checkout', '-b', 'feature');
    write('b.ts', '1\n');
    commitAll('feature');
    git('checkout', 'main');
    write('a.ts', '1\n2\n');
    commitAll('main');
    git('merge', '--no-ff', '-m', 'merge feature', 'feature');
    const churn = await fileChurn(repo);
    expect(churn.map((f) => [f.path, f.commits])).toEqual([
      ['a.ts', 2],
      ['b.ts', 1],
    ]);
  });

  it('excludes commits older than since', async () => {
    write('old.ts', '1\n');
    commitAllAt('old', '2020-01-01T12:00:00Z');
    write('new.ts', '1\n');
    write('old.ts', '1\n2\n');
    commitAll('new');
    const all = await fileChurn(repo);
    expect(all.map((f) => [f.path, f.commits])).toEqual([
      ['new.ts', 1],
      ['old.ts', 2],
    ]);
    const recent = await fileChurn(repo, { since: '2021-01-01' });
    expect(recent.map((f) => [f.path, f.commits, f.added])).toEqual([
      ['new.ts', 1, 1],
      ['old.ts', 1, 1],
    ]);
    expect(await fileChurn(repo, { since: '2099-01-01' })).toEqual([]);
  });

  it('reports the committer date of the newest commit as lastChanged', async () => {
    write('a.ts', '1\n');
    commitAllAt('one', '2024-03-04T05:06:07Z');
    write('a.ts', '1\n2\n');
    commitAllAt('two', '2024-05-06T07:08:09Z');
    // Newer git prints UTC as `Z`, older git as `+00:00`: compare the instant, not the text.
    const { lastChanged } = (await fileChurn(repo))[0]!;
    expect(Date.parse(lastChanged)).toBe(Date.parse('2024-05-06T07:08:09Z'));
  });

  it('only reports files under a subdirectory root, relative to it', async () => {
    write('pkg/a.ts', '1\n');
    write('other/b.ts', '1\n');
    commitAll('init');
    write('other/b.ts', '1\n2\n');
    commitAll('only other');
    write('pkg/deep/c.ts', '1\n');
    commitAll('pkg');
    const churn = await fileChurn(path.join(repo, 'pkg'));
    expect(churn.map((f) => [f.path, f.commits])).toEqual([
      ['a.ts', 1],
      ['deep/c.ts', 1],
    ]);
  });

  it('shows a renamed file under its new path from the rename on and under the old path before', async () => {
    write('src/old.ts', 'export const value = 1;\n');
    commitAll('init');
    git('mv', 'src/old.ts', 'src/new.ts');
    commitAll('rename');
    write('src/new.ts', 'export const value = 2;\n');
    commitAll('edit');
    const churn = await fileChurn(repo);
    // --no-renames: the rename is a delete of the old path plus an add of the new one.
    expect(churn.map((f) => [f.path, f.commits, f.added, f.deleted])).toEqual([
      ['src/new.ts', 2, 2, 1],
      ['src/old.ts', 2, 1, 1],
    ]);
  });

  it('counts a binary file as a commit with no lines and keeps odd names intact', async () => {
    writeFileSync(path.join(repo, 'img.bin'), Buffer.from([0, 1, 2, 0, 255]));
    write('my file é.ts', '1\n');
    commitAll('init');
    writeFileSync(path.join(repo, 'img.bin'), Buffer.from([0, 9, 9, 0, 255, 7]));
    commitAll('change binary');
    const churn = await fileChurn(repo);
    expect(churn.map((f) => [f.path, f.commits, f.added, f.deleted])).toEqual([
      ['img.bin', 2, 0, 0],
      ['my file é.ts', 1, 1, 0],
    ]);
  });

  it('reads at most maxCommits commits, newest first, and clamps it to at least one', async () => {
    write('a.ts', '1\n');
    commitAll('one');
    write('b.ts', '1\n');
    commitAll('two');
    write('c.ts', '1\n');
    commitAll('three');
    const paths = (churn: { path: string }[]) => churn.map((f) => f.path);
    expect(paths(await fileChurn(repo, { maxCommits: 2 }))).toEqual(['b.ts', 'c.ts']);
    expect(paths(await fileChurn(repo, { maxCommits: 0 }))).toEqual(['c.ts']);
    expect(paths(await fileChurn(repo, { maxCommits: 1.9 }))).toEqual(['c.ts']);
    expect(paths(await fileChurn(repo, { maxCommits: Number.NaN }))).toEqual(['c.ts']);
    expect(paths(await fileChurn(repo, { maxCommits: 100 }))).toEqual(['a.ts', 'b.ts', 'c.ts']);
  });

  it('returns nothing for a repository without commits', async () => {
    write('a.ts');
    expect(await fileChurn(repo)).toEqual([]);
  });

  it('rejects an empty since and one that starts with a dash', async () => {
    write('a.ts');
    commitAll('init');
    await expect(fileChurn(repo, { since: '' })).rejects.toThrow(
      new GitError('invalid --since value ""'),
    );
    const attempt = fileChurn(repo, { since: '--output=pwned.txt' });
    await expect(attempt).rejects.toBeInstanceOf(GitError);
    await expect(attempt).rejects.toThrow('invalid --since value');
  });

  it('throws a GitError outside a repository', async () => {
    const plain = mkdtempSync(path.join(tmpdir(), 'repolens-nogit-'));
    try {
      await expect(fileChurn(plain)).rejects.toThrow(
        new GitError(`${plain} is not inside a git repository`),
      );
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});

describe('parseNameOnlyLog', () => {
  it('returns nothing for empty output', () => {
    expect(parseNameOnlyLog('')).toEqual([]);
  });

  it('reads several commits newest first, with sorted and deduplicated files', () => {
    const output =
      marker('h2', '2026-02-01T10:00:00+00:00') +
      ['b.ts', 'a.ts', 'b.ts'].join('\0') +
      '\0' +
      marker('h1', '2026-01-01T10:00:00+00:00').slice(0, -1) +
      'c.ts\0';
    expect(parseNameOnlyLog(output)).toEqual([
      { hash: 'h2', date: '2026-02-01T10:00:00+00:00', files: ['a.ts', 'b.ts'] },
      { hash: 'h1', date: '2026-01-01T10:00:00+00:00', files: ['c.ts'] },
    ]);
  });

  it('drops the newline before the first name and keeps spaces and unicode', () => {
    const output =
      marker('h1', '2026-01-01T00:00:00+00:00') + ['my file.ts', 'img/é.png'].join('\0');
    expect(parseNameOnlyLog(output)[0]!.files).toEqual(['img/é.png', 'my file.ts']);
  });

  it('keeps a commit without files', () => {
    const output =
      marker('h2', '2026-02-01T00:00:00+00:00') +
      marker('h1', '2026-01-01T00:00:00+00:00').slice(0, -1) +
      'a.ts\0';
    expect(parseNameOnlyLog(output)).toEqual([
      { hash: 'h2', date: '2026-02-01T00:00:00+00:00', files: [] },
      { hash: 'h1', date: '2026-01-01T00:00:00+00:00', files: ['a.ts'] },
    ]);
  });

  it('turns backslashes into forward slashes', () => {
    const output = marker('h1', '2026-01-01T00:00:00+00:00') + 'src\\a.ts\0';
    expect(parseNameOnlyLog(output)[0]!.files).toEqual(['src/a.ts']);
  });
});

describe('commitFiles', () => {
  it('lists the files of each commit, newest first', async () => {
    write('b.ts');
    write('a.ts');
    commitAll('init');
    write('src/c.ts');
    write('a.ts', 'y');
    commitAll('second');
    const commits = await commitFiles(repo);
    expect(commits.map((c) => c.files)).toEqual([
      ['a.ts', 'src/c.ts'],
      ['a.ts', 'b.ts'],
    ]);
    expect(commits[0]!.hash).toMatch(/^[0-9a-f]{40}$/);
    expect(commits[0]!.date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/);
  });

  it('skips merge commits', async () => {
    write('a.ts');
    commitAll('init');
    git('checkout', '-b', 'feature');
    write('b.ts');
    commitAll('feature');
    git('checkout', 'main');
    write('a.ts', 'y');
    commitAll('main');
    git('merge', '--no-ff', '-m', 'merge feature', 'feature');
    const commits = await commitFiles(repo);
    expect(commits.map((c) => c.files).sort()).toEqual([['a.ts'], ['a.ts'], ['b.ts']]);
  });

  it('lists a renamed file under its old and its new path', async () => {
    write('old.ts', 'export const value = 1;\n');
    commitAll('init');
    git('mv', 'old.ts', 'new.ts');
    commitAll('rename');
    expect((await commitFiles(repo))[0]!.files).toEqual(['new.ts', 'old.ts']);
  });

  it('reports paths relative to a subdirectory root', async () => {
    write('pkg/a.ts');
    write('other/b.ts');
    commitAll('init');
    write('other/b.ts', 'y');
    commitAll('only other');
    const commits = await commitFiles(path.join(repo, 'pkg'));
    expect(commits.map((c) => c.files)).toEqual([['a.ts']]);
  });

  it('honours since and maxCommits', async () => {
    write('old.ts');
    commitAllAt('old', '2020-01-01T12:00:00Z');
    write('new.ts');
    commitAll('new');
    expect((await commitFiles(repo, { since: '2021-01-01' })).map((c) => c.files)).toEqual([
      ['new.ts'],
    ]);
    expect(await commitFiles(repo, { maxCommits: 0 })).toHaveLength(1);
    expect(await commitFiles(repo)).toHaveLength(2);
  });

  it('returns nothing for a repository without commits', async () => {
    write('a.ts');
    expect(await commitFiles(repo)).toEqual([]);
  });

  it('rejects an empty since and one that starts with a dash', async () => {
    write('a.ts');
    commitAll('init');
    await expect(commitFiles(repo, { since: '-x' })).rejects.toThrow(
      new GitError('invalid --since value "-x"'),
    );
    await expect(commitFiles(repo, { since: ' ' })).rejects.toBeInstanceOf(GitError);
  });

  it('throws a GitError outside a repository', async () => {
    const plain = mkdtempSync(path.join(tmpdir(), 'repolens-nogit-'));
    try {
      await expect(commitFiles(plain)).rejects.toThrow(
        new GitError(`${plain} is not inside a git repository`),
      );
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});

describe('parseAuthorLog', () => {
  const header = (hash: string, date: string, author: string) =>
    `\x01${hash} ${date} ${author}\0\n`;

  it('returns nothing for empty output', () => {
    expect(parseAuthorLog('')).toEqual([]);
  });

  it('keeps an author name with spaces and reads line counts', () => {
    const output =
      header('h1', '2026-01-01T10:00:00+00:00', 'Mary Jane van Dijk') +
      ['3\t1\tsrc/b.ts', '5\t0\ta.ts'].join('\0') +
      '\0';
    expect(parseAuthorLog(output)).toEqual([
      {
        hash: 'h1',
        date: '2026-01-01T10:00:00+00:00',
        author: 'Mary Jane van Dijk',
        files: [
          { path: 'a.ts', added: 5, deleted: 0 },
          { path: 'src/b.ts', added: 3, deleted: 1 },
        ],
      },
    ]);
  });

  it('counts binary changes as zero lines and keeps odd paths intact', () => {
    const output =
      header('h1', '2026-01-01T00:00:00+00:00', 'Ann') +
      ['-\t-\timg/é.png', '1\t1\tmy file.ts', '2\t0\tsrc\\win.ts'].join('\0') +
      '\0';
    expect(parseAuthorLog(output)[0]!.files).toEqual([
      { path: 'img/é.png', added: 0, deleted: 0 },
      { path: 'my file.ts', added: 1, deleted: 1 },
      { path: 'src/win.ts', added: 2, deleted: 0 },
    ]);
  });

  it('reads several commits newest first and keeps a commit without files', () => {
    const output =
      header('h3', '2026-03-01T00:00:00+00:00', 'Bob') +
      header('h2', '2026-02-01T00:00:00+00:00', 'Ann').slice(0, -1) +
      'garbage\0' +
      '1\t2\ta.ts\0' +
      header('h1', '2026-01-01T00:00:00+00:00', 'Bob').slice(0, -1) +
      '4\t0\tb.ts\0';
    expect(parseAuthorLog(output).map((c) => [c.hash, c.author, c.files.length])).toEqual([
      ['h3', 'Bob', 0],
      ['h2', 'Ann', 1],
      ['h1', 'Bob', 1],
    ]);
  });
});

describe('authorCommits', () => {
  function commitAs(author: string, message: string): void {
    git('add', '-A');
    execFileSync(
      'git',
      [
        '-C',
        repo,
        '-c',
        'user.name=Committer',
        '-c',
        'user.email=committer@example.com',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-m',
        message,
      ],
      {
        stdio: 'pipe',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: author,
          GIT_AUTHOR_EMAIL: 'author@example.com',
          GIT_AUTHOR_DATE: '2024-03-04T05:06:07Z',
        },
      },
    );
  }

  it('reads author, files and line counts of each commit, newest first', async () => {
    write('src/b.ts', '1\n2\n');
    write('a.ts', '1\n');
    commitAs('Alice Smith', 'init');
    write('src/b.ts', '1\n');
    write('c.ts', '1\n2\n3\n');
    commitAs('Bob Jones', 'second');
    const commits = await authorCommits(repo);
    expect(commits.map((c) => [c.author, c.files])).toEqual([
      [
        'Bob Jones',
        [
          { path: 'c.ts', added: 3, deleted: 0 },
          { path: 'src/b.ts', added: 0, deleted: 1 },
        ],
      ],
      [
        'Alice Smith',
        [
          { path: 'a.ts', added: 1, deleted: 0 },
          { path: 'src/b.ts', added: 2, deleted: 0 },
        ],
      ],
    ]);
    expect(commits[0]!.hash).toMatch(/^[0-9a-f]{40}$/);
    expect(Date.parse(commits[0]!.date)).toBe(Date.parse('2024-03-04T05:06:07Z'));
  });

  it('honours since', async () => {
    write('old.ts');
    commitAllAt('old', '2020-01-01T12:00:00Z');
    write('new.ts');
    commitAll('new');
    expect(await authorCommits(repo)).toHaveLength(2);
    expect(
      (await authorCommits(repo, { since: '2021-01-01' })).map((c) => c.files[0]!.path),
    ).toEqual(['new.ts']);
  });

  it('returns nothing for a repository without commits', async () => {
    write('a.ts');
    expect(await authorCommits(repo)).toEqual([]);
  });

  it('rejects an invalid since', async () => {
    write('a.ts');
    commitAll('init');
    await expect(authorCommits(repo, { since: '--x' })).rejects.toThrow(
      new GitError('invalid --since value "--x"'),
    );
  });

  it('throws a GitError outside a repository', async () => {
    const plain = mkdtempSync(path.join(tmpdir(), 'repolens-nogit-'));
    try {
      await expect(authorCommits(plain)).rejects.toThrow(
        new GitError(`${plain} is not inside a git repository`),
      );
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});

describe('unquoteGitPath', () => {
  it('returns unquoted paths as they are', () => {
    expect(unquoteGitPath('src/a b.ts')).toBe('src/a b.ts');
  });

  it('decodes octal UTF-8 bytes and C escapes', () => {
    expect(unquoteGitPath('"sp\\303\\251cial \\"x\\".ts"')).toBe('spécial "x".ts');
    expect(unquoteGitPath('"a\\\\b\\tc\\nd\\a\\\\"')).toBe('a\\b\tc\nd\x07\\');
    expect(unquoteGitPath('"\\q"')).toBe('q');
  });
});

describe('parseUnifiedDiff', () => {
  it('reads replace, pure add and pure delete hunks of a modified file', () => {
    const output = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 111..222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -3,2 +3,3 @@ function f() {',
      '-old1',
      '-old2',
      '+new1',
      '+new2',
      '+new3',
      '@@ -10,0 +12,2 @@',
      '+added1',
      '+added2',
      '@@ -20,4 +24,0 @@',
      '-gone1',
      '-gone2',
      '-gone3',
      '-gone4',
      '@@ -30 +30 @@',
      '-x',
      '+y',
      '',
    ].join('\n');
    expect(parseUnifiedDiff(output)).toEqual([
      {
        path: 'src/a.ts',
        status: 'modified',
        changed: [
          { start: 3, end: 5 },
          { start: 12, end: 13 },
          { start: 30, end: 30 },
        ],
        removed: [
          { start: 3, end: 4 },
          { start: 20, end: 23 },
          { start: 30, end: 30 },
        ],
        removedAfter: [24],
        added: 6,
        deleted: 7,
        binary: false,
      },
    ]);
  });

  it('merges adjacent ranges and records a deletion before line 1', () => {
    const output = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1 +0,0 @@',
      '-first',
      '@@ -4,0 +5,2 @@',
      '+a',
      '+b',
      '@@ -6 +7,2 @@',
      '+c',
      '+d',
    ].join('\n');
    const [file] = parseUnifiedDiff(output);
    expect(file!.changed).toEqual([{ start: 5, end: 8 }]);
    expect(file!.removedAfter).toEqual([0]);
    expect(file!.removed).toEqual([
      { start: 1, end: 1 },
      { start: 6, end: 6 },
    ]);
  });

  it('reads base-side ranges: replaced lines, pure additions and omitted counts', () => {
    const output = [
      'diff --git a/a.ts b/a.ts',
      '@@ -4,3 +4,1 @@',
      '-x',
      '@@ -9,0 +8,2 @@',
      '+added',
      '@@ -12 +13 @@',
      '-y',
      '+z',
      '@@ -13 +14 @@',
      '-w',
      '+v',
    ].join('\n');
    const [file] = parseUnifiedDiff(output);
    expect(file!.removed).toEqual([
      { start: 4, end: 6 },
      { start: 12, end: 13 },
    ]);
    const additions = parseUnifiedDiff(
      ['diff --git a/b.ts b/b.ts', '@@ -2,0 +3,1 @@', '+n'].join('\n'),
    );
    expect(additions[0]!.removed).toEqual([]);
  });

  it('reads new and deleted files', () => {
    const output = [
      'diff --git a/new.ts b/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/new.ts',
      '@@ -0,0 +1,3 @@',
      '+1',
      '+2',
      '+3',
      'diff --git a/old.ts b/old.ts',
      'deleted file mode 100644',
      '--- a/old.ts',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-1',
      '-2',
      '',
    ].join('\n');
    expect(parseUnifiedDiff(output)).toEqual([
      {
        path: 'new.ts',
        status: 'added',
        changed: [{ start: 1, end: 3 }],
        removed: [],
        removedAfter: [],
        added: 3,
        deleted: 0,
        binary: false,
      },
      {
        path: 'old.ts',
        status: 'deleted',
        changed: [],
        removed: [{ start: 1, end: 2 }],
        removedAfter: [0],
        added: 0,
        deleted: 2,
        binary: false,
      },
    ]);
  });

  it('marks binary files and skips mode-only changes', () => {
    const output = [
      'diff --git a/img.png b/img.png',
      'index 1..2 100644',
      'Binary files a/img.png and b/img.png differ',
      'diff --git a/run.sh b/run.sh',
      'old mode 100644',
      'new mode 100755',
      'diff --git a/empty.txt b/empty.txt',
      'new file mode 100644',
      'index 0000000..e69de29',
    ].join('\n');
    expect(parseUnifiedDiff(output)).toEqual([
      {
        path: 'empty.txt',
        status: 'added',
        changed: [],
        removed: [],
        removedAfter: [],
        added: 0,
        deleted: 0,
        binary: false,
      },
      {
        path: 'img.png',
        status: 'modified',
        changed: [],
        removed: [],
        removedAfter: [],
        added: 0,
        deleted: 0,
        binary: true,
      },
    ]);
  });

  it('reads plain paths with spaces and C-quoted paths', () => {
    const output = [
      'diff --git a/my dir/a b.ts b/my dir/a b.ts',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      'diff --git "a/sp\\303\\251cial \\"x\\".ts" "b/sp\\303\\251cial \\"x\\".ts"',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      'not a hunk header',
    ].join('\n');
    expect(parseUnifiedDiff(output).map((f) => f.path)).toEqual([
      'my dir/a b.ts',
      'spécial "x".ts',
    ]);
  });

  it('ignores text before the first file and malformed hunk headers', () => {
    const output = ['junk', 'diff --git a/a.ts b/a.ts', '@@ nonsense @@', '@@ -1 +1 @@'].join('\n');
    expect(parseUnifiedDiff(output)).toHaveLength(1);
    expect(parseUnifiedDiff('')).toEqual([]);
  });
});

describe('diffHunks', () => {
  const byPath = (files: Awaited<ReturnType<typeof diffHunks>>, name: string) =>
    files.find((file) => file.path === name)!;

  it('reports edits, added and deleted lines against HEAD', async () => {
    write('a.ts', 'one\ntwo\nthree\nfour\nfive\n');
    commitAll('init');
    write('a.ts', 'one\nTWO\nthree\nfive\nsix\n');
    const [file] = await diffHunks(repo);
    expect(file).toMatchObject({
      path: 'a.ts',
      status: 'modified',
      changed: [
        { start: 2, end: 2 },
        { start: 5, end: 5 },
      ],
      removedAfter: [3],
      added: 2,
      deleted: 2,
    });
  });

  it('combines staged and unstaged changes', async () => {
    write('a.ts', '1\n2\n3\n');
    commitAll('init');
    write('a.ts', '1\nstaged\n3\n');
    git('add', 'a.ts');
    write('a.ts', '1\nstaged\n3\nunstaged\n');
    const [file] = await diffHunks(repo);
    expect(file!.changed).toEqual([
      { start: 2, end: 2 },
      { start: 4, end: 4 },
    ]);
  });

  it('lists untracked text files as added, binary files as binary and ignores ignored files', async () => {
    write('a.ts', '1\n');
    write('.gitignore', 'ignored.ts\n');
    commitAll('init');
    write('new.ts', 'a\nb\nc');
    write('trailing.ts', 'a\nb\n');
    write('empty.ts', '');
    write('ignored.ts', 'x\n');
    writeFileSync(path.join(repo, 'img.bin'), Buffer.from([1, 0, 2]));
    const files = await diffHunks(repo);
    expect(files.map((f) => f.path)).toEqual(['empty.ts', 'img.bin', 'new.ts', 'trailing.ts']);
    expect(byPath(files, 'new.ts')).toMatchObject({
      status: 'added',
      changed: [{ start: 1, end: 3 }],
      added: 3,
    });
    expect(byPath(files, 'trailing.ts').changed).toEqual([{ start: 1, end: 2 }]);
    expect(byPath(files, 'empty.ts')).toMatchObject({ changed: [], added: 0, binary: false });
    expect(byPath(files, 'img.bin')).toMatchObject({ binary: true, changed: [], added: 0 });
  });

  it('reports a deleted file under its path', async () => {
    write('a.ts', '1\n2\n');
    write('b.ts', 'x\n');
    commitAll('init');
    rmSync(path.join(repo, 'a.ts'));
    expect(await diffHunks(repo)).toMatchObject([
      { path: 'a.ts', status: 'deleted', changed: [], deleted: 2 },
    ]);
  });

  it('reports a moved file as deleted old path plus added new path', async () => {
    write('old.ts', 'a\nb\n');
    commitAll('init');
    git('mv', 'old.ts', 'new.ts');
    const files = await diffHunks(repo);
    expect(files.map((f) => [f.path, f.status])).toEqual([
      ['new.ts', 'added'],
      ['old.ts', 'deleted'],
    ]);
  });

  it('returns paths relative to a subdirectory root', async () => {
    write('src/a.ts', '1\n');
    write('other/b.ts', '1\n');
    commitAll('init');
    write('src/a.ts', '2\n');
    write('src/deep/new.ts', 'x\n');
    write('other/b.ts', '2\n');
    const files = await diffHunks(path.join(repo, 'src'));
    expect(files.map((f) => f.path)).toEqual(['a.ts', 'deep/new.ts']);
  });

  it('keeps names that need quoting', async () => {
    write('spécial file.ts', '1\n');
    commitAll('init');
    write('spécial file.ts', '2\n');
    expect((await diffHunks(repo)).map((f) => f.path)).toEqual(['spécial file.ts']);
  });

  it('keeps a/ and b/ prefixes when git config sets noprefix or mnemonic prefixes', async () => {
    write('src/a.ts', '1\n');
    write('my dir/f.ts', '1\n');
    commitAll('init');
    write('src/a.ts', '2\n');
    write('my dir/f.ts', '1\n2\n');
    git('config', 'diff.noprefix', 'true');
    let files = await diffHunks(repo);
    expect(files.map((f) => f.path)).toEqual(['my dir/f.ts', 'src/a.ts']);
    expect(byPath(files, 'my dir/f.ts').changed).toEqual([{ start: 2, end: 2 }]);
    git('config', 'diff.noprefix', 'false');
    git('config', 'diff.mnemonicPrefix', 'true');
    git('add', 'src/a.ts');
    files = await diffHunks(repo);
    expect(files.map((f) => f.path)).toEqual(['my dir/f.ts', 'src/a.ts']);
    git('config', 'diff.mnemonicPrefix', 'false');
    git('config', 'diff.srcPrefix', 'old/');
    git('config', 'diff.dstPrefix', 'new/');
    files = await diffHunks(repo);
    expect(files.map((f) => f.path)).toEqual(['my dir/f.ts', 'src/a.ts']);
  });

  it('includes the branch commits when given a ref', async () => {
    write('a.ts', '1\n');
    commitAll('init');
    git('checkout', '-b', 'feature');
    write('a.ts', '1\n2\n');
    commitAll('feature commit');
    git('checkout', 'main');
    write('main-only.ts', 'x\n');
    commitAll('main commit');
    git('checkout', 'feature');
    const files = await diffHunks(repo, 'main');
    expect(files.map((f) => f.path)).toEqual(['a.ts']);
    expect(files[0]!.changed).toEqual([{ start: 2, end: 2 }]);
    expect(await diffHunks(repo)).toEqual([]);
  });

  it('throws GitError for an unknown ref, an option-like ref and a non-repository', async () => {
    write('a.ts', '1\n');
    commitAll('init');
    await expect(diffHunks(repo, 'nope')).rejects.toBeInstanceOf(GitError);
    await expect(diffHunks(repo, '-x')).rejects.toThrow('invalid git ref');
    const plain = mkdtempSync(path.join(tmpdir(), 'repolens-plain-'));
    try {
      await expect(diffHunks(plain)).rejects.toBeInstanceOf(GitError);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it('lists only untracked files in a repository without commits', async () => {
    write('a.ts', '1\n2\n');
    const files = await diffHunks(repo);
    expect(files).toMatchObject([{ path: 'a.ts', status: 'added', added: 2 }]);
  });

  it('skips untracked entries that cannot be read', async () => {
    write('a.ts', '1\n');
    commitAll('init');
    const nested = path.join(repo, 'nested');
    mkdirSync(nested);
    execFileSync('git', ['-C', nested, 'init', '-b', 'main'], { stdio: 'pipe' });
    writeFileSync(path.join(nested, 'f.txt'), 'x');
    renameSync(path.join(repo, 'a.ts'), path.join(repo, 'b.ts'));
    const files = await diffHunks(repo);
    expect(files.map((f) => f.path)).toEqual(['a.ts', 'b.ts']);
  });
});

describe('diffHunks removed ranges', () => {
  it('reports base-side lines of edits and deletions, none for untracked files', async () => {
    write('a.ts', 'one\ntwo\nthree\nfour\nfive\n');
    commitAll('init');
    write('a.ts', 'one\nTWO\nthree\nfive\n');
    write('new.ts', 'x\n');
    const files = await diffHunks(repo);
    expect(files.find((f) => f.path === 'a.ts')!.removed).toEqual([
      { start: 2, end: 2 },
      { start: 4, end: 4 },
    ]);
    expect(files.find((f) => f.path === 'new.ts')!.removed).toEqual([]);
  });
});

describe('baseFileReader', () => {
  it('reads the HEAD content of a modified file and nothing for new files', async () => {
    write('a.ts', 'old\n');
    commitAll('init');
    write('a.ts', 'new\n');
    write('fresh.ts', 'x\n');
    const read = baseFileReader(repo);
    expect(await read('a.ts')).toBe('old\n');
    expect(await read('fresh.ts')).toBeUndefined();
    expect(await read('/etc/passwd')).toBeUndefined();
  });

  it('returns undefined in a repository without commits', async () => {
    write('a.ts', 'x\n');
    expect(await baseFileReader(repo)('a.ts')).toBeUndefined();
  });

  it('resolves paths relative to a subdirectory root', async () => {
    write('pkg/a.ts', 'inner\n');
    write('a.ts', 'outer\n');
    commitAll('init');
    write('pkg/a.ts', 'changed\n');
    expect(await baseFileReader(path.join(repo, 'pkg'))('a.ts')).toBe('inner\n');
  });

  it('reads from the merge base when a ref is given', async () => {
    write('a.ts', 'v1\n');
    commitAll('init');
    git('branch', 'base');
    write('a.ts', 'v2\n');
    commitAll('second');
    const read = baseFileReader(repo, 'base');
    expect(await read('a.ts')).toBe('v1\n');
  });

  it('rejects an unknown ref with a GitError', async () => {
    write('a.ts', 'v1\n');
    commitAll('init');
    await expect(baseFileReader(repo, 'nope')('a.ts')).rejects.toBeInstanceOf(GitError);
    await expect(baseFileReader(repo, '--evil')('a.ts')).rejects.toBeInstanceOf(GitError);
  });
});
