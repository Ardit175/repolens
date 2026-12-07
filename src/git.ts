import { execFile } from 'node:child_process';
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
