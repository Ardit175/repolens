import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { compare } from './map/links.js';

const execFileAsync = promisify(execFile);
const MAX_GIT_OUTPUT_BYTES = 64 * 1024 * 1024;

/** A git command failed in a way the user can fix: not a repository, unknown ref, git missing. */
export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitError';
  }
}

/** Runs git without a shell, so arguments are never interpreted. */
async function git(root: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', root, ...args], {
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
  });
  return stdout;
}

function splitNul(output: string): string[] {
  return output.split('\0').filter((name) => name !== '');
}

async function hasCommits(root: string): Promise<boolean> {
  try {
    await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

/** The commit to diff against: HEAD, or the merge base of `ref` and HEAD. */
async function diffBase(root: string, ref: string | undefined): Promise<string | undefined> {
  if (ref === undefined) return (await hasCommits(root)) ? 'HEAD' : undefined;
  if (ref.startsWith('-')) throw new GitError(`invalid git ref "${ref}"`);
  try {
    return (await git(root, ['merge-base', ref, 'HEAD'])).trim();
  } catch {
    throw new GitError(`unknown git ref "${ref}"`);
  }
}

/**
 * Files changed in the working tree, relative to `root` with posix separators, sorted.
 * Without `ref` the comparison is against HEAD (staged and unstaged changes). With a `ref` it is
 * against the merge base of `ref` and HEAD, so the branch's own commits are included but newer
 * commits on `ref` are not. Untracked files that are not ignored are always included. A renamed
 * file is listed under its old and its new path.
 */
export async function changedFiles(root: string, ref?: string): Promise<string[]> {
  try {
    await git(root, ['rev-parse', '--show-toplevel']);
  } catch {
    throw new GitError(`${root} is not inside a git repository`);
  }
  const base = await diffBase(root, ref);
  // --no-renames lists a moved file under both paths: the old one is what the index still holds.
  const tracked =
    base === undefined
      ? ''
      : await git(root, ['diff', '--name-only', '--no-renames', '--relative', '-z', base]);
  const untracked = await git(root, ['ls-files', '--others', '--exclude-standard', '-z']);
  const names = [...splitNul(tracked), ...splitNul(untracked)].map((name) =>
    name.replaceAll('\\', '/'),
  );
  return [...new Set(names)].sort();
}

/** Churn of one file over a stretch of git history. */
export interface FileChurn {
  /** Path relative to `root`, posix separators. */
  path: string;
  /** Non-merge commits that changed the file. */
  commits: number;
  /** Lines added and deleted over those commits (binary changes count 0). */
  added: number;
  deleted: number;
  /** Committer date (ISO 8601, strict) of the most recent of those commits. */
  lastChanged: string;
}

export interface ChurnOptions {
  /** Only commits newer than this, passed to git as --since (e.g. "6 months ago", "2026-01-01"). */
  since?: string;
  /** Read at most this many commits, newest first. Default DEFAULT_MAX_CHURN_COMMITS = 5000. */
  maxCommits?: number;
}

export const DEFAULT_MAX_CHURN_COMMITS = 5000;

/** Starts every commit in the log output (git's `%x01`): a character no path or date contains. */
const COMMIT_MARKER = '\x01';

/**
 * Sums churn per file from `git log --numstat -z` output whose commits start with
 * `COMMIT_MARKER`, the commit hash, a space and the committer date, newest commit first. The
 * date of the first commit that names a file becomes its `lastChanged`. Binary files, shown as
 * `-` for both counts, add a commit and no lines. The result is sorted by path.
 */
export function parseNumstatLog(output: string): FileChurn[] {
  const byPath = new Map<string, FileChurn>();
  for (const block of output.split(COMMIT_MARKER).slice(1)) {
    const [header = '', ...entries] = block.split('\0');
    const date = header.slice(header.indexOf(' ') + 1);
    if (entries[0] !== undefined) entries[0] = entries[0].replace(/^\n/, '');
    for (const entry of entries) {
      const match = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(entry);
      if (match === null) continue;
      const file = match[3]!.replaceAll('\\', '/');
      const churn = byPath.get(file) ?? {
        path: file,
        commits: 0,
        added: 0,
        deleted: 0,
        lastChanged: date,
      };
      churn.commits += 1;
      churn.added += match[1] === '-' ? 0 : Number(match[1]);
      churn.deleted += match[2] === '-' ? 0 : Number(match[2]);
      byPath.set(file, churn);
    }
  }
  return [...byPath.values()].sort((a, b) => compare(a.path, b.path));
}

/**
 * Runs `git log` for the shared history window of `fileChurn` and `commitFiles`: non-merge commits
 * without rename detection, files relative to `root`, newest first. Returns '' for a repository
 * without commits.
 */
async function historyLog(
  root: string,
  options: ChurnOptions,
  listing: string,
  format: string,
): Promise<string> {
  const { since } = options;
  if (since !== undefined && (since.trim() === '' || since.startsWith('-'))) {
    throw new GitError(`invalid --since value "${since}"`);
  }
  try {
    await git(root, ['rev-parse', '--show-toplevel']);
  } catch {
    throw new GitError(`${root} is not inside a git repository`);
  }
  if (!(await hasCommits(root))) return '';
  const requested = options.maxCommits ?? DEFAULT_MAX_CHURN_COMMITS;
  const maxCommits = Number.isFinite(requested) ? Math.max(Math.floor(requested), 1) : 1;
  const args = [
    'log',
    '--no-merges',
    '--no-renames',
    listing,
    '--relative',
    '-z',
    `--format=${format}`,
    `--max-count=${maxCommits}`,
  ];
  if (since !== undefined) args.push(`--since=${since}`);
  args.push('--', '.');
  return git(root, args);
}

/**
 * How often each file under `root` changed in git history, sorted by path. Merge commits are
 * skipped and renames are not followed (`--no-renames`), so a moved file counts under its new path
 * from the move on and its old path keeps the history up to it, with the move itself counted as a
 * deletion there. Files outside `root` are left out. A repository without commits gives `[]`.
 */
export async function fileChurn(root: string, options: ChurnOptions = {}): Promise<FileChurn[]> {
  return parseNumstatLog(await historyLog(root, options, '--numstat', '%x01%H %cI'));
}

/** One non-merge commit and the files it changed. */
export interface CommitFiles {
  hash: string;
  /** Committer date, ISO 8601 strict. */
  date: string;
  /** Changed paths relative to root, posix separators, deduplicated, sorted with compare. */
  files: string[];
}

/**
 * Reads commits from `git log --name-only -z` output whose commits start with `COMMIT_MARKER`,
 * the commit hash, a space and the committer date, followed by NUL-separated paths. The commit
 * order of the output (newest first) is kept. A commit without files is kept with `files: []`.
 */
export function parseNameOnlyLog(output: string): CommitFiles[] {
  return output
    .split(COMMIT_MARKER)
    .slice(1)
    .map((block) => {
      const [header = '', ...names] = block.split('\0');
      const space = header.indexOf(' ');
      if (names[0] !== undefined) names[0] = names[0].replace(/^\n/, '');
      const files = names.filter((name) => name !== '').map((name) => name.replaceAll('\\', '/'));
      return {
        hash: header.slice(0, space),
        date: header.slice(space + 1),
        files: [...new Set(files)].sort(compare),
      };
    });
}

/**
 * The files each non-merge commit changed under `root`, newest commit first, with the same
 * history window, rename handling and errors as `fileChurn`. A repository without commits gives `[]`.
 */
export async function commitFiles(
  root: string,
  options: ChurnOptions = {},
): Promise<CommitFiles[]> {
  return parseNameOnlyLog(await historyLog(root, options, '--name-only', '%x01%H %cI'));
}

/** Lines added and deleted in one file by one commit. */
export interface FileChange {
  path: string;
  added: number;
  deleted: number;
}

/** One non-merge commit with its author and per-file line counts. */
export interface AuthorCommit {
  hash: string;
  /** Author date, ISO 8601 strict (%aI). */
  date: string;
  /** Author name after .mailmap (%aN). Emails are never read. */
  author: string;
  /** Changed files relative to root, posix separators, sorted with compare. Binary changes count 0 lines. */
  files: FileChange[];
}

/**
 * Reads commits from `git log --numstat -z` output whose commits start with `COMMIT_MARKER`, the
 * commit hash, a space, the author date, a space and the author name (which may contain spaces),
 * followed by NUL-separated numstat entries. The commit order of the output (newest first) is
 * kept. A commit without files is kept with `files: []`. Binary files, shown as `-` for both
 * counts, count as 0 lines.
 */
export function parseAuthorLog(output: string): AuthorCommit[] {
  return output
    .split(COMMIT_MARKER)
    .slice(1)
    .map((block) => {
      const [header = '', ...entries] = block.split('\0');
      const firstSpace = header.indexOf(' ');
      const secondSpace = header.indexOf(' ', firstSpace + 1);
      if (entries[0] !== undefined) entries[0] = entries[0].replace(/^\n/, '');
      const byPath = new Map<string, FileChange>();
      for (const entry of entries) {
        const match = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(entry);
        if (match === null) continue;
        const file = match[3]!.replaceAll('\\', '/');
        const change = byPath.get(file) ?? { path: file, added: 0, deleted: 0 };
        change.added += match[1] === '-' ? 0 : Number(match[1]);
        change.deleted += match[2] === '-' ? 0 : Number(match[2]);
        byPath.set(file, change);
      }
      return {
        hash: header.slice(0, firstSpace),
        date: header.slice(firstSpace + 1, secondSpace),
        author: header.slice(secondSpace + 1),
        files: [...byPath.values()].sort((a, b) => compare(a.path, b.path)),
      };
    });
}

/**
 * The author and the changed files with line counts of each non-merge commit under `root`, newest
 * commit first, with the same history window, rename handling and errors as `fileChurn`. A
 * repository without commits gives `[]`.
 */
export async function authorCommits(
  root: string,
  options: ChurnOptions = {},
): Promise<AuthorCommit[]> {
  return parseAuthorLog(await historyLog(root, options, '--numstat', '%x01%H %aI %aN'));
}

/** 1-based inclusive line range: on the new (working tree) side of a diff unless a field says it is the base side. */
export interface LineRange {
  start: number;
  end: number;
}

/** One file of a diff, reduced to the line ranges that matter on the new side. */
export interface FileDiff {
  /** Posix path relative to root: the new path, or the old path for a deleted file. */
  path: string;
  status: 'added' | 'modified' | 'deleted';
  /** New-side ranges of added or replaced lines, sorted, merged when adjacent. Empty for deleted and binary files. */
  changed: LineRange[];
  /** Base-side ranges of deleted or replaced lines, sorted, merged when adjacent. Empty for added and untracked files. */
  removed: LineRange[];
  /** Pure deletions (old lines removed, nothing added in their place): the new-side line after which they were removed (0 = before line 1). Sorted, unique. */
  removedAfter: number[];
  /** Lines added. */
  added: number;
  /** Lines deleted. */
  deleted: number;
  binary: boolean;
}

const SIMPLE_ESCAPES: Record<string, string> = {
  a: '\x07',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
  '\\': '\\',
  '"': '"',
};

/**
 * Decodes a path in git's C-style quoting, including the surrounding double quotes: octal escapes
 * are UTF-8 bytes, and `\"`, `\\`, `\t`, `\n` and the other single-letter escapes are as in C.
 * An unquoted path is returned as it is.
 */
export function unquoteGitPath(quoted: string): string {
  if (!(quoted.length >= 2 && quoted.startsWith('"') && quoted.endsWith('"'))) return quoted;
  const inner = quoted.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i]!;
    if (char !== '\\') {
      bytes.push(...Buffer.from(char, 'utf8'));
      continue;
    }
    const octal = /^[0-7]{1,3}/.exec(inner.slice(i + 1, i + 4));
    if (octal !== null) {
      bytes.push(parseInt(octal[0], 8) & 0xff);
      i += octal[0].length;
      continue;
    }
    const next = inner[++i] ?? '';
    bytes.push(...Buffer.from(SIMPLE_ESCAPES[next] ?? next, 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

/**
 * The path of a `diff --git a/P b/P` header (both sides are equal because renames are off). The
 * `a/` and `b/` prefixes are passed explicitly, so `diff.noprefix` or `diff.mnemonicPrefix` in the
 * user's git config cannot change them.
 */
function headerPath(rest: string): string {
  if (rest.startsWith('"')) {
    let end = 1;
    while (end < rest.length && rest[end] !== '"') end += rest[end] === '\\' ? 2 : 1;
    return unquoteGitPath(rest.slice(0, end + 1)).slice(2);
  }
  const length = Math.floor((rest.length - 5) / 2);
  return rest.slice(2, 2 + length);
}

function mergeRanges(ranges: LineRange[]): LineRange[] {
  const merged: LineRange[] = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = merged[merged.length - 1];
    if (last !== undefined && range.start <= last.end + 1) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

/**
 * Parses `git diff -U0 --no-renames` output. The path comes from the `diff --git` header, the
 * status from `new file mode` / `deleted file mode`, and the lines from the `@@ -a,b +c,d @@`
 * hunk headers (an omitted count means 1; `+c,0` is a pure deletion after line c). Files with
 * neither hunks nor a binary change, such as mode-only changes, are skipped. Sorted by path.
 */
export function parseUnifiedDiff(output: string): FileDiff[] {
  const files: FileDiff[] = [];
  let current: FileDiff | undefined;
  let ranges: LineRange[] = [];
  let oldRanges: LineRange[] = [];
  let hunks = 0;
  const finish = (): void => {
    if (current === undefined) return;
    current.changed = mergeRanges(ranges);
    current.removed = mergeRanges(oldRanges);
    current.removedAfter = [...new Set(current.removedAfter)].sort((a, b) => a - b);
    if (hunks > 0 || current.binary || current.status !== 'modified') files.push(current);
    current = undefined;
  };
  for (const line of output.split('\n')) {
    if (line.startsWith('diff --git ')) {
      finish();
      ranges = [];
      oldRanges = [];
      hunks = 0;
      current = {
        path: headerPath(line.slice('diff --git '.length)).replaceAll('\\', '/'),
        status: 'modified',
        changed: [],
        removed: [],
        removedAfter: [],
        added: 0,
        deleted: 0,
        binary: false,
      };
    } else if (current === undefined) {
      continue;
    } else if (line.startsWith('new file mode')) {
      current.status = 'added';
    } else if (line.startsWith('deleted file mode')) {
      current.status = 'deleted';
    } else if (line.startsWith('Binary files ')) {
      current.binary = true;
    } else if (line.startsWith('@@ ')) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (match === null) continue;
      hunks++;
      const oldStart = Number(match[1]);
      const removed = match[2] === undefined ? 1 : Number(match[2]);
      const start = Number(match[3]);
      const added = match[4] === undefined ? 1 : Number(match[4]);
      if (removed > 0) oldRanges.push({ start: oldStart, end: oldStart + removed - 1 });
      current.deleted += removed;
      current.added += added;
      if (added === 0) current.removedAfter.push(start);
      else ranges.push({ start, end: start + added - 1 });
    }
  }
  finish();
  return files.sort((a, b) => compare(a.path, b.path));
}

/** Lines in a text: a trailing newline does not start another line. */
function countLines(text: string): number {
  if (text === '') return 0;
  let count = 1;
  for (const char of text) if (char === '\n') count++;
  return text.endsWith('\n') ? count - 1 : count;
}

/** An untracked file as an all-added diff; binary when a NUL byte is in its first 8000 bytes. */
async function untrackedDiff(root: string, name: string): Promise<FileDiff | undefined> {
  let data: Buffer;
  try {
    data = await readFile(path.join(root, name));
  } catch {
    return undefined; // a directory (nested repository) or a broken symlink
  }
  const file: FileDiff = {
    path: name,
    status: 'added',
    changed: [],
    removed: [],
    removedAfter: [],
    added: 0,
    deleted: 0,
    binary: data.subarray(0, 8000).includes(0),
  };
  if (file.binary) return file;
  const lines = countLines(data.toString('utf8'));
  if (lines > 0) file.changed = [{ start: 1, end: lines }];
  file.added = lines;
  return file;
}

/**
 * Line level changes of the working tree with the same scope, base and errors as `changedFiles`
 * (HEAD, or the merge base with `ref`; untracked files that are not ignored count as added).
 * A moved file is a deleted old path plus an added new path. Sorted by path.
 */
export async function diffHunks(root: string, ref?: string): Promise<FileDiff[]> {
  try {
    await git(root, ['rev-parse', '--show-toplevel']);
  } catch {
    throw new GitError(`${root} is not inside a git repository`);
  }
  const base = await diffBase(root, ref);
  const tracked =
    base === undefined
      ? []
      : parseUnifiedDiff(
          await git(root, [
            '-c',
            'core.quotePath=false',
            'diff',
            '-U0',
            '--no-renames',
            '--relative',
            '--no-color',
            '--no-ext-diff',
            '--src-prefix=a/',
            '--dst-prefix=b/',
            base,
          ]),
        );
  const known = new Set(tracked.map((file) => file.path));
  const untracked = await git(root, ['ls-files', '--others', '--exclude-standard', '-z']);
  const files = [...tracked];
  for (const name of splitNul(untracked)) {
    const posix = name.replaceAll('\\', '/');
    if (known.has(posix)) continue;
    const file = await untrackedDiff(root, name);
    if (file !== undefined) files.push({ ...file, path: posix });
  }
  return files.sort((a, b) => compare(a.path, b.path));
}

/**
 * Reads files as they are at the diff base (HEAD, or the merge base with `ref`), for `FileDiff.removed`
 * ranges. The base is resolved once, on the first call. The path is posix relative to `root`, as in
 * `FileDiff.path`. Returns undefined when the repository has no commits, the path does not exist at
 * the base, or the path is absolute; an unknown `ref` throws a GitError.
 */
export function baseFileReader(
  root: string,
  ref?: string,
): (file: string) => Promise<string | undefined> {
  let base: Promise<string | undefined> | undefined;
  return async (file) => {
    if (path.posix.isAbsolute(file) || path.win32.isAbsolute(file)) return undefined;
    base ??= diffBase(root, ref);
    const commit = await base;
    if (commit === undefined) return undefined;
    try {
      return await git(root, ['show', `${commit}:./${file}`]);
    } catch {
      return undefined;
    }
  };
}
