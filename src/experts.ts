import { isTestFile } from './affected-tests.js';
import { MAX_FILES_PER_COMMIT } from './cochange.js';
import { normalisePath, toDirectoryPrefix, UnknownFileError } from './deps.js';
import type { AuthorCommit } from './git.js';
import { detectLanguage } from './language.js';
import { compare } from './map/links.js';
import type { VectorStore } from './store/types.js';

export interface FileExpert {
  author: string;
  /** Counted commits by this author that touched the scope. */
  commits: number;
  /** Distinct scope files this author changed. */
  files: number;
  added: number;
  deleted: number;
  /** commits / FileExperts.commits, rounded to 2 decimals. */
  share: number;
  /** Author dates (ISO strict) of their oldest and newest counted commit in scope. */
  firstChange: string;
  lastChange: string;
}

export interface FileExperts {
  /** The requested path, normalised; '.' for the whole index. */
  path: string;
  scope: 'file' | 'directory';
  /** Ranked by commits, then added+deleted, then author (compare); cut to the limit. */
  experts: FileExpert[];
  /** Authors before the cut. */
  total: number;
  /** True when `total` is larger than `experts.length`. */
  truncated: boolean;
  /** Indexed files in scope after the test and language filters. */
  files: number;
  /** Of those, files with at least one counted commit. */
  filesChanged: number;
  /** Of those, files whose counted commits all have one author. */
  soleAuthorFiles: number;
  /** Counted commits that touched the scope. */
  commits: number;
  /**
   * Fewest top-ranked authors whose commits together are more than half of `commits`; 0 without
   * commits. Computed over all authors, not just the reported ones.
   */
  busFactor: number;
  /** Commits in the input. */
  commitsRead: number;
  /** Commits with more than MAX_FILES_PER_COMMIT considered files, which are not counted at all. */
  largeCommitsSkipped: number;
  /** The history window the commits were read for, as it was given to git. */
  since?: string;
  /** True when test files were counted. */
  testsCounted: boolean;
  /** True when a language filter was given. */
  filtered: boolean;
}

export interface FileExpertsInput {
  /** Commits newest first, as read by `authorCommits` for the same root the index was built from. */
  commits: AuthorCommit[];
  /** The `since` the commits were read with. Only used to say so in the result. */
  since?: string;
  /** An indexed file or a directory. Defaults to the whole index. */
  path?: string;
  /** Only count files of this language, e.g. `typescript`. Not applied to a single file. */
  language?: string;
  /** Count test files too. Left out by default. */
  includeTests?: boolean;
  /** How many authors to report, clamped to 1..MAX_EXPERTS_LIMIT. */
  limit?: number;
}

export const DEFAULT_EXPERTS_LIMIT = 10;
export const MAX_EXPERTS_LIMIT = 50;

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || Number.isNaN(limit)) return DEFAULT_EXPERTS_LIMIT;
  return Math.min(Math.max(Math.floor(limit), 1), MAX_EXPERTS_LIMIT);
}

interface AuthorCount {
  author: string;
  commits: number;
  files: Set<string>;
  added: number;
  deleted: number;
  firstChange: string;
  lastChange: string;
}

/**
 * Who wrote and maintains a file or a directory, from git history. Only commits in `input.commits`
 * count. Commits that change more than MAX_FILES_PER_COMMIT considered files are ignored
 * entirely. By default test files are not counted, except a test file that is asked for directly.
 * Throws `UnknownFileError` when `path` is neither an indexed file nor a directory with indexed files.
 */
export async function getFileExperts(
  store: VectorStore,
  input: FileExpertsInput,
): Promise<FileExperts> {
  const includeTests = input.includeTests === true;
  const limit = clampLimit(input.limit);
  const indexed = [...(await store.listIdsByPath()).keys()];
  const requested = normalisePath(input.path ?? '');
  const isFile = requested !== '' && indexed.includes(requested);

  let scopeFiles: Set<string>;
  if (isFile) {
    scopeFiles = new Set([requested]);
  } else {
    const prefix = toDirectoryPrefix(requested);
    const underPrefix = indexed.filter((file) => file.startsWith(prefix));
    if (requested !== '' && underPrefix.length === 0) {
      throw new UnknownFileError(`${requested} is not an indexed file or directory`);
    }
    scopeFiles = new Set(
      underPrefix.filter(
        (file) =>
          (includeTests || !isTestFile(file)) &&
          (input.language === undefined || (detectLanguage(file) ?? 'unknown') === input.language),
      ),
    );
  }

  const indexedSet = new Set(indexed);
  const isConsidered = (file: string) =>
    indexedSet.has(file) && (includeTests || !isTestFile(file) || (isFile && file === requested));

  const byAuthor = new Map<string, AuthorCount>();
  const authorsByFile = new Map<string, Set<string>>();
  let commits = 0;
  let largeCommitsSkipped = 0;
  for (const commit of input.commits) {
    const changes = new Map(
      commit.files
        .map((change) => ({ ...change, path: normalisePath(change.path) }))
        .filter((change) => isConsidered(change.path))
        .map((change) => [change.path, change]),
    );
    if (changes.size > MAX_FILES_PER_COMMIT) {
      largeCommitsSkipped++;
      continue;
    }
    const inScope = [...changes.values()].filter((change) => scopeFiles.has(change.path));
    if (inScope.length === 0) continue;
    commits++;
    const count = byAuthor.get(commit.author) ?? {
      author: commit.author,
      commits: 0,
      files: new Set<string>(),
      added: 0,
      deleted: 0,
      firstChange: commit.date,
      lastChange: commit.date,
    };
    count.commits++;
    if (Date.parse(commit.date) < Date.parse(count.firstChange)) count.firstChange = commit.date;
    if (Date.parse(commit.date) > Date.parse(count.lastChange)) count.lastChange = commit.date;
    for (const change of inScope) {
      count.files.add(change.path);
      count.added += change.added;
      count.deleted += change.deleted;
      const authors = authorsByFile.get(change.path) ?? new Set<string>();
      authors.add(commit.author);
      authorsByFile.set(change.path, authors);
    }
    byAuthor.set(commit.author, count);
  }

  const ranked = [...byAuthor.values()].sort(
    (x, y) =>
      y.commits - x.commits ||
      y.added + y.deleted - (x.added + x.deleted) ||
      compare(x.author, y.author),
  );

  let busFactor = 0;
  let covered = 0;
  for (const author of ranked) {
    busFactor++;
    covered += author.commits;
    if (covered * 2 > commits) break;
  }
  if (commits === 0) busFactor = 0;

  const experts: FileExpert[] = ranked.slice(0, limit).map((a) => ({
    author: a.author,
    commits: a.commits,
    files: a.files.size,
    added: a.added,
    deleted: a.deleted,
    share: Math.round((a.commits / commits) * 100) / 100,
    firstChange: a.firstChange,
    lastChange: a.lastChange,
  }));

  return {
    path: requested === '' ? '.' : requested,
    scope: isFile ? 'file' : 'directory',
    experts,
    total: ranked.length,
    truncated: ranked.length > experts.length,
    files: scopeFiles.size,
    filesChanged: authorsByFile.size,
    soleAuthorFiles: [...authorsByFile.values()].filter((authors) => authors.size === 1).length,
    commits,
    busFactor,
    commitsRead: input.commits.length,
    largeCommitsSkipped,
    ...(input.since === undefined ? {} : { since: input.since }),
    testsCounted: includeTests,
    filtered: input.language !== undefined,
  };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** Renders the file experts as text for the terminal and for MCP clients. */
export function formatFileExperts(result: FileExperts): string {
  const window = result.since === undefined ? '' : ` since ${result.since}`;
  const parts = [];
  if (result.largeCommitsSkipped > 0) {
    const verb = result.largeCommitsSkipped === 1 ? 'has' : 'have';
    parts.push(
      `${plural(result.largeCommitsSkipped, 'commit')} with more than ${MAX_FILES_PER_COMMIT} indexed files ${verb} been skipped.`,
    );
  }
  parts.push(
    `Renames are not followed${result.testsCounted ? '.' : '; test files are not counted.'}`,
  );
  const note = parts.join(' ');
  if (result.commits === 0)
    return [`No commits found for ${result.path}${window}.`, note].join('\n');

  const shown = result.truncated
    ? ` (showing ${result.experts.length} of ${plural(result.total, 'author')})`
    : '';
  const lines = [
    `Experts for ${result.path} (${result.scope}, ${plural(result.commits, 'commit')}${window}, bus factor ${result.busFactor})${shown}:`,
  ];
  for (const e of result.experts) {
    const files = result.scope === 'directory' ? `${plural(e.files, 'file')}, ` : '';
    lines.push(
      `  ${e.author}: ${plural(e.commits, 'commit')} (${Math.round(e.share * 100)}%), ${files}+${e.added} -${e.deleted}, ${e.firstChange.slice(0, 10)} to ${e.lastChange.slice(0, 10)}`,
    );
  }
  if (result.scope === 'directory') {
    lines.push(`Single-author files: ${result.soleAuthorFiles} of ${result.filesChanged} changed.`);
  }
  lines.push(note);
  return lines.join('\n');
}
