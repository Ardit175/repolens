import {
  describeReason,
  DEFAULT_TESTS_DEPTH,
  getAffectedTests,
  isTestFile,
  MAX_TESTS_DEPTH,
} from './affected-tests.js';
import type { SymbolKind } from './chunker/types.js';
import type { EmbeddingProvider } from './embeddings/index.js';
import type { GraphStore } from './graph/types.js';
import { detectLanguage, type Language } from './language.js';
import { compare, loadFileLinks, type FileLinks } from './map/links.js';
import { describeMatch, searchIndex, type RankedHit, type SearchMode } from './search.js';
import type { SearchFilter, VectorStore } from './store/types.js';

export interface TaskContextInput {
  query: string;
  /** Directory prefix, passed to search as filter.pathPrefix. */
  path?: string;
  /** Language filter passed to search. */
  language?: string;
  /** Search mode, default 'hybrid'. */
  mode?: SearchMode;
  /** Files to return, 1..MAX_TASK_FILES, default DEFAULT_TASK_FILES. */
  files?: number;
  /** Import levels followed for tests, 1..MAX_TESTS_DEPTH, default DEFAULT_TESTS_DEPTH. */
  depth?: number;
  /** Also list test files among the files to look at. Default false. */
  includeTests?: boolean;
  /** Links loaded earlier; read from the index when left out. */
  links?: FileLinks;
}

export interface TaskMatch {
  name: string;
  parent?: string;
  kind: SymbolKind;
  startLine: number;
  endLine: number;
  /** Cosine similarity, or null when the symbol was found only by its name. */
  score: number | null;
  nameMatch: boolean;
}

export interface TaskFile {
  path: string;
  language: Language | 'unknown';
  /** In search order, at most MAX_MATCHES_PER_FILE. */
  matches: TaskMatch[];
  /** All hits in this file before the cut. */
  matchCount: number;
  /** Distinct non-test files that import this file directly (resolved links). */
  importers: number;
  /** Distinct indexed files this file imports directly (resolved links). */
  imports: number;
}

export interface TaskLink {
  from: string;
  to: string;
  line: number;
  module: string;
}

export interface TaskTest {
  path: string;
  /** The strongest reason the test was picked, worded as in `affected_tests`. */
  reason: string;
}

export interface TaskContext {
  /** The query, trimmed. */
  query: string;
  files: TaskFile[];
  /** Resolved imports where both ends are selected files; lowest line per (from,to) pair; sorted by from, then to. */
  links: TaskLink[];
  /** At most MAX_TASK_TESTS. */
  tests: TaskTest[];
  /** hits: search hits kept after the test filter; files: distinct files among them; tests: affected total. */
  counts: { hits: number; files: number; tests: number };
  /** True when files, tests or a composed lookup were left out because of a limit. */
  truncated: boolean;
}

export const DEFAULT_TASK_FILES = 5;
export const MAX_TASK_FILES = 20;
export const TASK_SEARCH_HITS = 50;
export const MAX_MATCHES_PER_FILE = 5;
export const MAX_TASK_TESTS = 10;

const TASK_NOTE =
  'Matches come from semantic and name search; links are resolved by path and test reasons by import or name, so check name-only reasons.';
const NO_MATCH_HINT = 'Try a broader query or drop the path and language filters.';

function checkRange(name: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(`${name} must be an integer from 1 to ${max}`);
  }
}

function describeHit(hit: RankedHit): TaskMatch {
  const { chunk } = hit;
  return {
    name: chunk.name,
    ...(chunk.parent === undefined ? {} : { parent: chunk.parent }),
    kind: chunk.kind,
    startLine: chunk.startLine,
    endLine: chunk.endLine,
    score: hit.score,
    nameMatch: hit.nameMatch,
  };
}

/** Groups hits by path, keeping the order in which each path first appears. */
function groupByPath(hits: RankedHit[]): Map<string, RankedHit[]> {
  const groups = new Map<string, RankedHit[]>();
  for (const hit of hits) {
    const group = groups.get(hit.chunk.path);
    if (group === undefined) groups.set(hit.chunk.path, [hit]);
    else group.push(hit);
  }
  return groups;
}

function selectLinks(links: FileLinks, selected: ReadonlySet<string>): TaskLink[] {
  const lowest = new Map<string, TaskLink>();
  for (const { from, to, edge } of links.resolved) {
    if (!selected.has(from) || !selected.has(to)) continue;
    const key = `${from}\n${to}`;
    const known = lowest.get(key);
    if (known === undefined || edge.line < known.line) {
      lowest.set(key, { from, to, line: edge.line, module: edge.module ?? edge.target });
    }
  }
  return [...lowest.values()].sort((a, b) => compare(a.from, b.from) || compare(a.to, b.to));
}

function describeFile(path: string, hits: RankedHit[], links: FileLinks): TaskFile {
  const importers = new Set<string>();
  const imports = new Set<string>();
  for (const { from, to } of links.resolved) {
    if (to === path && !isTestFile(from)) importers.add(from);
    if (from === path) imports.add(to);
  }
  return {
    path,
    language: detectLanguage(path) ?? 'unknown',
    matches: hits.slice(0, MAX_MATCHES_PER_FILE).map(describeHit),
    matchCount: hits.length,
    importers: importers.size,
    imports: imports.size,
  };
}

/**
 * Gathers where to start for a task written in plain words: the best matching files, the symbols
 * that matched in each, how those files import each other and which tests to run. It composes
 * `searchIndex`, the file links and `getAffectedTests`. Test files are left out of the files to look
 * at unless `includeTests` is set. The links are loaded once unless `input.links` is given.
 */
export async function getTaskContext(
  store: VectorStore,
  graph: GraphStore,
  embeddings: EmbeddingProvider,
  input: TaskContextInput,
): Promise<TaskContext> {
  const query = input.query.trim();
  if (query === '') throw new RangeError('query must not be empty');
  const fileLimit = input.files ?? DEFAULT_TASK_FILES;
  const depth = input.depth ?? DEFAULT_TESTS_DEPTH;
  checkRange('files', fileLimit, MAX_TASK_FILES);
  checkRange('depth', depth, MAX_TESTS_DEPTH);

  const filter: SearchFilter = {
    ...(input.path === undefined ? {} : { pathPrefix: input.path }),
    ...(input.language === undefined ? {} : { language: input.language }),
  };
  const found = await searchIndex({
    store,
    embeddings,
    query,
    limit: TASK_SEARCH_HITS,
    filter,
    ...(input.mode === undefined ? {} : { mode: input.mode }),
  });
  const hits = input.includeTests === true ? found : found.filter((h) => !isTestFile(h.chunk.path));
  const groups = groupByPath(hits);
  const chosen = [...groups.keys()].slice(0, fileLimit);
  const counts = { hits: hits.length, files: groups.size, tests: 0 };
  if (chosen.length === 0) {
    return { query, files: [], links: [], tests: [], counts, truncated: false };
  }

  const links = input.links ?? (await loadFileLinks(store, graph));
  const files = chosen.map((path) => describeFile(path, groups.get(path)!, links));
  const testable = chosen.filter((path) => !isTestFile(path));
  const affected =
    testable.length === 0
      ? undefined
      : await getAffectedTests(store, graph, {
          paths: testable,
          depth,
          links,
          skipUnknown: true,
        });
  counts.tests = affected?.total ?? 0;

  return {
    query,
    files,
    links: selectLinks(links, new Set(chosen)),
    tests: (affected?.tests ?? [])
      .slice(0, MAX_TASK_TESTS)
      .map((test) => ({ path: test.path, reason: describeReason(test.reasons[0]!) })),
    counts,
    truncated:
      counts.files > files.length ||
      counts.tests > MAX_TASK_TESTS ||
      (affected?.truncated ?? false),
  };
}

function plural(count: number, singular: string, many = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : many}`;
}

function describeMatchLine(match: TaskMatch): string {
  const name = match.parent === undefined ? match.name : `${match.parent}.${match.name}`;
  const how = describeMatch(match);
  return `   ${name} (${match.kind}) lines ${match.startLine}-${match.endLine}  ${how}`;
}

function describeFileLines(file: TaskFile, index: number): string[] {
  const importers = file.importers === 0 ? 'no importers' : plural(file.importers, 'importer');
  const rest = file.matchCount - file.matches.length;
  return [
    `${index + 1}. ${file.path} (${file.language})  ${importers}, imports ${plural(file.imports, 'file')}`,
    ...file.matches.map(describeMatchLine),
    ...(rest > 0 ? [`   ... and ${plural(rest, 'more match', 'more matches')}`] : []),
  ];
}

function section(title: string, rows: string[]): string[] {
  return [title, ...(rows.length === 0 ? ['  (none)'] : rows)];
}

/** Renders a task context as text for the terminal and for MCP clients. */
export function formatTaskContext(context: TaskContext): string {
  const head = `Task: ${context.query}`;
  if (context.files.length === 0) {
    return [head, 'No indexed code matches this task.', NO_MATCH_HINT].join('\n');
  }
  const { counts } = context;
  const lines = [
    head,
    `Files to look at (${context.files.length} of ${plural(counts.files, 'matching file')}):`,
    ...context.files.flatMap(describeFileLines),
    ...section(
      'Links between these files:',
      context.links.map(
        (link) => `  ${link.from} imports ${link.to}  line ${link.line}  '${link.module}'`,
      ),
    ),
    ...section(
      `Tests to run (${counts.tests}):`,
      context.tests.map((test) => `  ${test.path}  ${test.reason}`),
    ),
  ];
  if (context.tests.length < counts.tests) {
    lines.push(`  ... and ${counts.tests - context.tests.length} more`);
  }
  if (context.truncated) lines.push('... some results were left out because of a limit');
  lines.push(TASK_NOTE);
  return lines.join('\n');
}
