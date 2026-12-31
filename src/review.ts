import {
  DEFAULT_TESTS_DEPTH,
  describeReason,
  getAffectedTests,
  MAX_CHANGED_FILES,
  MAX_TESTS_DEPTH,
  type AffectedTest,
} from './affected-tests.js';
import type { SymbolKind } from './chunker/types.js';
import {
  getChangedSymbols,
  passesFilters,
  type ChangedFile,
  type ChangedSymbols,
  type ChangedSymbolsInput,
  type SymbolChange,
} from './changes.js';
import { qualify } from './symbols.js';
import type { GraphStore } from './graph/types.js';
import { createSubtypeFinder, type SubtypeFinder } from './hierarchy.js';
import { importerCounts } from './hubs.js';
import { compare, loadFileLinks } from './map/links.js';
import { createOverrideFinder, type FindOverrides } from './overrides.js';
import type { VectorStore } from './store/types.js';
import { TYPE_KINDS } from './type-index.js';

export interface ReviewSymbol {
  path: string;
  name: string;
  parent?: string;
  kind: SymbolKind;
  change: SymbolChange;
  startLine: number;
  endLine: number;
  /** Set for a symbol removed from a file that still exists: the lines are lines of the base version. */
  base?: true;
  changedLines: number;
  callSites: number;
  callerFiles: number;
}

/** A changed type, or one with changed members, that types in other files extend or implement. */
export interface ReviewExtendedType {
  path: string;
  name: string;
  parent?: string;
  kind: SymbolKind;
  change: SymbolChange;
  startLine: number;
  endLine: number;
  /** Set for a removed type: the lines are lines of the base version. */
  base?: true;
  /** Direct subtypes in other files, and the number of files they are in. */
  subtypes: number;
  subtypeFiles: number;
}

/** A changed method that methods in other files implement or override. */
export interface ReviewOverriddenMethod {
  path: string;
  name: string;
  parent?: string;
  change: SymbolChange;
  startLine: number;
  endLine: number;
  /** Set for a removed method: the lines are lines of the base version. */
  base?: true;
  /** Overriding methods in other files, and the number of files they are in. */
  overrides: number;
  overrideFiles: number;
  /** The nearest overrides by inheritance depth, at most MAX_OVERRIDES_LISTED. */
  overriddenBy: { name: string; path: string; line: number }[];
}

export interface ReviewFile {
  path: string;
  status: ChangedFile['status'];
  added: number;
  deleted: number;
  /** Changed symbols in this file. */
  symbols: number;
  /** Indexed non-test files that import this file directly (importerCounts with includeTests false). */
  importers: number;
  stale: boolean;
}

export interface ReviewSummary {
  base: string;
  counts: ChangedSymbols['counts'] & {
    tests: number;
    staleFiles: number;
    extendedTypes: number;
    overriddenMethods: number;
  };
  /** Changed symbols called from at least one other file, ordered by callerFiles desc, callSites desc, path, startLine; cut to limit. */
  calledSymbols: ReviewSymbol[];
  /** Ordered by subtypeFiles desc, subtypes desc, path, startLine; cut to limit. */
  extendedTypes: ReviewExtendedType[];
  /** Ordered by overrideFiles desc, overrides desc, path, startLine; cut to limit. */
  overriddenMethods: ReviewOverriddenMethod[];
  /** Changed indexed files ordered by importers desc, then added+deleted desc, then path; cut to limit. */
  files: ReviewFile[];
  /** From getAffectedTests, cut to MAX_REVIEW_TESTS. */
  tests: AffectedTest[];
  unindexed: string[];
  testsSkipped: number;
  filteredOut: number;
  /** Changed files whose indexed chunks do not match the working tree, sorted. */
  staleFiles: string[];
  /** True when changes, tests, calledSymbols, extendedTypes, overriddenMethods or files were cut by any limit. */
  truncated: boolean;
}

export interface ReviewSummaryInput extends ChangedSymbolsInput {
  /** Import levels for affected tests, 1..MAX_TESTS_DEPTH, default DEFAULT_TESTS_DEPTH. */
  depth?: number;
  /** Max entries in each list but the tests, 1..MAX_REVIEW_LIMIT, default DEFAULT_REVIEW_LIMIT. */
  limit?: number;
}

export const DEFAULT_REVIEW_LIMIT = 10;
export const MAX_REVIEW_LIMIT = 50;
export const MAX_REVIEW_TESTS = 50;
export const MAX_OVERRIDES_LISTED = 5;

const MAX_UNINDEXED_LISTED = 20;
const REVIEW_NOTE =
  'Call sites and name-based test matches are found by name only and may be unrelated.';

function checkRange(name: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(`${name} must be an integer from 1 to ${max}`);
  }
}

type TypeCandidate = Omit<ReviewExtendedType, 'subtypes' | 'subtypeFiles'>;

function typeKey(path: string, type: { name: string; parent?: string }): string {
  return `${path}\n${qualify(type)}`;
}

/**
 * The changed types, plus the types that only had members changed: changed lines are attributed
 * to the innermost symbol, yet a change to a base class method reaches its subtypes too.
 */
async function changedTypes(store: VectorStore, files: ChangedFile[]): Promise<TypeCandidate[]> {
  const types = new Map<string, TypeCandidate>();
  const symbols = files.flatMap((file) =>
    file.symbols.map((symbol) => ({ path: file.path, symbol })),
  );
  for (const { path, symbol } of symbols) {
    if (!TYPE_KINDS.has(symbol.kind)) continue;
    // A class turned into an interface is one removed and one added symbol; the current one counts.
    const known = types.get(typeKey(path, symbol));
    if (known !== undefined && known.base !== true) continue;
    types.set(typeKey(path, symbol), {
      path,
      name: symbol.name,
      ...(symbol.parent !== undefined ? { parent: symbol.parent } : {}),
      kind: symbol.kind,
      change: symbol.change,
      startLine: symbol.startLine,
      endLine: symbol.endLine,
      ...(symbol.base === true ? { base: true as const } : {}),
    });
  }
  for (const { path, symbol } of symbols) {
    if (symbol.parent === undefined) continue;
    const chunks = await store.findChunks({ name: symbol.parent, path });
    const chunk = chunks.find((c) => TYPE_KINDS.has(c.kind));
    if (chunk === undefined || types.has(typeKey(path, chunk))) continue;
    types.set(typeKey(path, chunk), {
      path,
      name: chunk.name,
      ...(chunk.parent !== undefined ? { parent: chunk.parent } : {}),
      kind: chunk.kind,
      change: 'modified',
      startLine: chunk.startLine,
      endLine: chunk.endLine,
    });
  }
  return [...types.values()];
}

/** The changed types that have direct subtypes in another file, the most widely extended first. */
async function findExtendedTypes(
  store: VectorStore,
  finder: SubtypeFinder,
  files: ChangedFile[],
): Promise<ReviewExtendedType[]> {
  const extended: ReviewExtendedType[] = [];
  for (const type of await changedTypes(store, files)) {
    const entries = await finder.subtypes(type, 1);
    const outside = entries.filter((entry) => entry.at.path !== type.path);
    if (outside.length === 0) continue;
    extended.push({
      ...type,
      subtypes: new Set(outside.map((entry) => typeKey(entry.at.path, entry))).size,
      subtypeFiles: new Set(outside.map((entry) => entry.at.path)).size,
    });
  }
  return extended.sort(
    (a, b) =>
      b.subtypeFiles - a.subtypeFiles ||
      b.subtypes - a.subtypes ||
      compare(a.path, b.path) ||
      a.startLine - b.startLine,
  );
}

/** The changed methods that a method in another file overrides, the most widely overridden first. */
async function findOverriddenMethods(
  find: FindOverrides,
  files: ChangedFile[],
): Promise<ReviewOverriddenMethod[]> {
  const overridden = new Map<string, ReviewOverriddenMethod>();
  for (const { path, symbols } of files) {
    for (const symbol of symbols) {
      // Changed overloads have the same overrides; the first one stands for all of them.
      const key = typeKey(path, symbol);
      if (overridden.has(key)) continue;
      const found = await find({ ...symbol, path });
      if (found.length === 0) continue;
      overridden.set(key, {
        path,
        name: symbol.name,
        ...(symbol.parent !== undefined ? { parent: symbol.parent } : {}),
        change: symbol.change,
        startLine: symbol.startLine,
        endLine: symbol.endLine,
        ...(symbol.base === true ? { base: true as const } : {}),
        overrides: found.length,
        overrideFiles: new Set(found.map((override) => override.path)).size,
        overriddenBy: found.slice(0, MAX_OVERRIDES_LISTED).map((override) => ({
          name: override.name,
          path: override.path,
          line: override.startLine,
        })),
      });
    }
  }
  return [...overridden.values()].sort(
    (a, b) =>
      b.overrideFiles - a.overrideFiles ||
      b.overrides - a.overrides ||
      compare(a.path, b.path) ||
      a.startLine - b.startLine,
  );
}

/**
 * One review page for a diff: the changed symbols that other files call, the changed types that
 * other files extend or implement, the changed methods that other files override, the changed files
 * that the most files import, and the tests to run. It builds on getChangedSymbols and
 * getAffectedTests and loads the file links once for all of them.
 *
 * Tests are looked up for every indexed changed file that passes the path and language filters,
 * including changed test files when `includeTests` is false, because a changed test must run. At
 * most MAX_CHANGED_FILES paths are looked up. Importer counts ignore test files.
 */
export async function getReviewSummary(
  store: VectorStore,
  graph: GraphStore,
  input: ReviewSummaryInput,
): Promise<ReviewSummary> {
  const limit = input.limit ?? DEFAULT_REVIEW_LIMIT;
  const depth = input.depth ?? DEFAULT_TESTS_DEPTH;
  checkRange('limit', limit, MAX_REVIEW_LIMIT);
  checkRange('depth', depth, MAX_TESTS_DEPTH);

  const changes = await getChangedSymbols(store, graph, input);
  const links = await loadFileLinks(store, graph);
  const importers = importerCounts(links, false);
  let truncated = changes.truncated;

  let testPaths = [
    ...new Set(
      input.diffs
        .map((diff) => diff.path)
        .filter((file) => links.indexed.has(file) && passesFilters(file, input)),
    ),
  ].sort(compare);
  if (testPaths.length > MAX_CHANGED_FILES) {
    testPaths = testPaths.slice(0, MAX_CHANGED_FILES);
    truncated = true;
  }
  const affected =
    testPaths.length === 0
      ? undefined
      : await getAffectedTests(store, graph, { paths: testPaths, depth, skipUnknown: true, links });
  const tests = (affected?.tests ?? []).slice(0, MAX_REVIEW_TESTS);
  const totalTests = affected?.total ?? 0;
  if (affected?.truncated === true || totalTests > tests.length) truncated = true;

  const called: ReviewSymbol[] = changes.files
    .flatMap((file) => file.symbols.map((symbol) => ({ path: file.path, symbol })))
    .filter(({ symbol }) => symbol.callerFiles > 0)
    .map(({ path, symbol }) => ({
      path,
      name: symbol.name,
      ...(symbol.parent !== undefined ? { parent: symbol.parent } : {}),
      kind: symbol.kind,
      change: symbol.change,
      startLine: symbol.startLine,
      endLine: symbol.endLine,
      ...(symbol.base === true ? { base: true as const } : {}),
      changedLines: symbol.changedLines,
      callSites: symbol.callSites,
      callerFiles: symbol.callerFiles,
    }))
    .sort(
      (a, b) =>
        b.callerFiles - a.callerFiles ||
        b.callSites - a.callSites ||
        compare(a.path, b.path) ||
        a.startLine - b.startLine,
    );
  const calledSymbols = called.slice(0, limit);

  const finder = createSubtypeFinder(store, graph, links);
  const extended = await findExtendedTypes(store, finder, changes.files);
  const extendedTypes = extended.slice(0, limit);
  if (extended.length > extendedTypes.length) truncated = true;

  const findOverrides = createOverrideFinder(store, finder, links);
  const overridden = await findOverriddenMethods(findOverrides, changes.files);
  const overriddenMethods = overridden.slice(0, limit);
  if (overridden.length > overriddenMethods.length) truncated = true;

  const allFiles: ReviewFile[] = changes.files
    .map((file) => ({
      path: file.path,
      status: file.status,
      added: file.added,
      deleted: file.deleted,
      symbols: file.symbols.length,
      importers: importers.get(file.path) ?? 0,
      stale: file.stale,
    }))
    .sort(
      (a, b) =>
        b.importers - a.importers ||
        b.added + b.deleted - (a.added + a.deleted) ||
        compare(a.path, b.path),
    );
  const files = allFiles.slice(0, limit);
  if (called.length > calledSymbols.length || allFiles.length > files.length) truncated = true;

  const staleFiles = changes.files
    .filter((file) => file.stale)
    .map((file) => file.path)
    .sort(compare);

  return {
    base: changes.base,
    counts: {
      ...changes.counts,
      tests: totalTests,
      staleFiles: staleFiles.length,
      extendedTypes: extended.length,
      overriddenMethods: overridden.length,
    },
    calledSymbols,
    extendedTypes,
    overriddenMethods,
    files,
    tests,
    unindexed: changes.unindexed,
    testsSkipped: changes.testsSkipped,
    filteredOut: changes.filteredOut,
    staleFiles,
    truncated,
  };
}

function plural(count: number, singular: string, many = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : many}`;
}

function describeCalled(symbol: ReviewSymbol): string {
  const name = symbol.parent !== undefined ? `${symbol.parent}.${symbol.name}` : symbol.name;
  const where = symbol.base === true ? ' in base' : '';
  return (
    `  ${symbol.path}:${symbol.startLine}-${symbol.endLine}  ${name} (${symbol.kind}, ${symbol.change})  ` +
    `${plural(symbol.callSites, 'call site')} in ${plural(symbol.callerFiles, 'file')}${where}`
  );
}

function describeExtended(type: ReviewExtendedType): string {
  const where = type.base === true ? ' in base' : '';
  return (
    `  ${type.path}:${type.startLine}-${type.endLine}  ${qualify(type)} (${type.kind}, ${type.change})  ` +
    `${plural(type.subtypes, 'subtype')} in ${plural(type.subtypeFiles, 'file')}${where}`
  );
}

function describeOverridden(method: ReviewOverriddenMethod): string {
  const where = method.base === true ? ' in base' : '';
  const listed = method.overriddenBy.map(({ name, path, line }) => `${name} ${path}:${line}`);
  const more = method.overrides - listed.length;
  return (
    `  ${method.path}:${method.startLine}-${method.endLine}  ${qualify(method)} (method, ${method.change})  ` +
    `${plural(method.overrides, 'override')} in ${plural(method.overrideFiles, 'file')}${where}: ` +
    `${listed.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
  );
}

function describeReviewFile(file: ReviewFile): string {
  return (
    `  ${file.path} (${file.status}, +${file.added} -${file.deleted}, ${plural(file.symbols, 'symbol')}) ` +
    `imported by ${plural(file.importers, 'file')}`
  );
}

function describeTest(test: AffectedTest): string {
  const [first, ...rest] = test.reasons;
  const more = rest.length > 0 ? ` and ${rest.length} more` : '';
  return `  ${test.path}  ${first === undefined ? 'picked by name' : describeReason(first)}${more}`;
}

function listWithLimit(items: string[], max: number): string {
  const more = items.length - max;
  return `${items.slice(0, max).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** Renders a review summary as text for the terminal and for MCP clients. */
export function formatReviewSummary(result: ReviewSummary): string {
  const { counts, base } = result;
  const skipped =
    result.testsSkipped > 0
      ? [`${plural(result.testsSkipped, 'test file')} skipped (pass includeTests)`]
      : [];
  if (counts.files === 0 && result.unindexed.length === 0) {
    if (result.filteredOut === 0 && result.testsSkipped === 0) {
      return `No changes against ${base}.`;
    }
    return [`No changed files against ${base} match the filters.`, ...skipped].join('\n');
  }
  const symbols = counts.added + counts.modified + counts.removed;
  const lines = [
    `Review of the working tree against ${base}: ${plural(counts.files, 'file')}, ${plural(symbols, 'symbol')} changed ` +
      `(${counts.added} added, ${counts.modified} modified, ${counts.removed} removed), ` +
      `${plural(counts.callSites, 'call site')} from other files, ${plural(counts.tests, 'test')} to run.`,
  ];
  if (result.calledSymbols.length > 0) {
    lines.push(
      'Changed symbols called from other files:',
      ...result.calledSymbols.map(describeCalled),
    );
  }
  if (result.extendedTypes.length > 0) {
    lines.push(
      'Changed types extended or implemented in other files:',
      ...result.extendedTypes.map(describeExtended),
    );
  }
  if (result.overriddenMethods.length > 0) {
    lines.push(
      'Changed methods implemented or overridden in other files:',
      ...result.overriddenMethods.map(describeOverridden),
    );
  }
  if (result.files.length > 0) {
    lines.push('Changed files by importers:', ...result.files.map(describeReviewFile));
  }
  if (result.tests.length > 0) {
    lines.push('Tests to run:', ...result.tests.map(describeTest));
  }
  if (result.staleFiles.length > 0) {
    lines.push(
      `Index out of date for: ${listWithLimit(result.staleFiles, MAX_UNINDEXED_LISTED)}. Re-index (repolens index or serve --watch).`,
    );
  }
  if (result.unindexed.length > 0) {
    lines.push(`Not indexed: ${listWithLimit(result.unindexed, MAX_UNINDEXED_LISTED)}`);
  }
  lines.push(...skipped);
  if (result.truncated) {
    lines.push(
      `... truncated: some lists were cut to the limit (at most ${MAX_REVIEW_TESTS} tests) or a lookup hit a limit`,
    );
  }
  lines.push(REVIEW_NOTE);
  return lines.join('\n');
}
