import path from 'node:path';
import { DEFAULT_TESTS_DEPTH, isTestFile, MAX_TESTS_DEPTH } from './affected-tests.js';
import type { SymbolKind } from './chunker/types.js';
import { getChangedSymbols, type ChangedSymbol, type ChangedSymbolsInput } from './changes.js';
import { getFileDependencies } from './deps.js';
import type { GraphEdge, GraphStore } from './graph/types.js';
import { compare, loadFileLinks } from './map/links.js';
import type { VectorStore } from './store/types.js';

export type TestEvidence = 'imported' | 'name-only';

export interface UntestedSymbol {
  path: string;
  name: string;
  parent?: string;
  /** Only functions and methods are checked. */
  kind: SymbolKind;
  change: 'added' | 'modified';
  startLine: number;
  endLine: number;
  changedLines: number;
  callSites: number;
  callerFiles: number;
}

export interface TestedSymbol extends UntestedSymbol {
  evidence: TestEvidence;
  /** Test files that call the symbol by name, sorted with compare, at most MAX_TEST_FILES_LISTED. */
  testFiles: string[];
  testFileCount: number;
}

export interface UntestedChanges {
  base: string;
  /** `checked` = tested + nameOnly + untested; `skipped` counts changed symbols that are not checked. */
  counts: {
    checked: number;
    tested: number;
    nameOnly: number;
    untested: number;
    skipped: number;
  };
  /** Sorted callerFiles desc, changedLines desc, path (compare), startLine; cut to limit. */
  untested: UntestedSymbol[];
  /** Symbols whose only test callers do not import their file; same order; cut to limit. */
  nameOnly: TestedSymbol[];
  unindexed: string[];
  filteredOut: number;
  /** Changed files whose indexed chunks do not match the working tree, sorted. */
  staleFiles: string[];
  /** True when the changes were cut by a limit or either list was cut to `limit`. */
  truncated: boolean;
}

export interface UntestedChangesInput extends Omit<ChangedSymbolsInput, 'includeTests'> {
  /** Import levels a test may be away from the changed file, 1..MAX_TESTS_DEPTH, default DEFAULT_TESTS_DEPTH. */
  depth?: number;
  /** Max entries in each of untested and nameOnly, 1..MAX_UNTESTED_LIMIT, default DEFAULT_UNTESTED_LIMIT. */
  limit?: number;
}

export const DEFAULT_UNTESTED_LIMIT = 20;
export const MAX_UNTESTED_LIMIT = 50;
export const MAX_TEST_FILES_LISTED = 5;

const MAX_UNINDEXED_LISTED = 20;
const UNTESTED_NOTE =
  'A test counts when it calls the name; calls are matched by name only, so this is a guide, not coverage.';

function checkRange(name: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(`${name} must be an integer from 1 to ${max}`);
  }
}

function isCandidate(
  symbol: ChangedSymbol,
): symbol is ChangedSymbol & { change: 'added' | 'modified' } {
  return (
    (symbol.change === 'added' || symbol.change === 'modified') &&
    (symbol.kind === 'function' || symbol.kind === 'method')
  );
}

function compareSymbols(a: UntestedSymbol, b: UntestedSymbol): number {
  return (
    b.callerFiles - a.callerFiles ||
    b.changedLines - a.changedLines ||
    compare(a.path, b.path) ||
    a.startLine - b.startLine
  );
}

/**
 * Lists the changed functions and methods that no test file calls. It builds on getChangedSymbols
 * (test files in the diff are not checked) and loads the file links once.
 *
 * A test file counts as a caller when a call edge with the symbol's name lives in it and it is not
 * the symbol's own file. The evidence is `imported` when one of those test files imports the
 * symbol's file within `depth` levels, or, for Go, sits in the same directory (Go tests need no
 * import); otherwise `name-only`, because another symbol with the same name may be the one called.
 */
export async function getUntestedChanges(
  store: VectorStore,
  graph: GraphStore,
  input: UntestedChangesInput,
): Promise<UntestedChanges> {
  const limit = input.limit ?? DEFAULT_UNTESTED_LIMIT;
  const depth = input.depth ?? DEFAULT_TESTS_DEPTH;
  checkRange('limit', limit, MAX_UNTESTED_LIMIT);
  checkRange('depth', depth, MAX_TESTS_DEPTH);

  const changes = await getChangedSymbols(store, graph, { ...input, includeTests: false });
  const links = await loadFileLinks(store, graph);

  const testCalls = new Map<string, GraphEdge[]>();
  for (const edge of links.calls) {
    if (!isTestFile(edge.path)) continue;
    const edges = testCalls.get(edge.target);
    if (edges === undefined) testCalls.set(edge.target, [edge]);
    else edges.push(edge);
  }

  const importerCache = new Map<string, Promise<Set<string>>>();
  const importersOf = (file: string): Promise<Set<string>> => {
    let pending = importerCache.get(file);
    if (pending === undefined) {
      pending = getFileDependencies(
        store,
        graph,
        { path: file, direction: 'importers', depth, perLevelLimit: Infinity },
        links,
      ).then((deps) => new Set(deps.importers.map((entry) => entry.path)));
      importerCache.set(file, pending);
    }
    return pending;
  };

  const untested: UntestedSymbol[] = [];
  const nameOnly: TestedSymbol[] = [];
  let checked = 0;
  let tested = 0;
  let skipped = 0;

  for (const file of changes.files) {
    for (const symbol of file.symbols) {
      if (!isCandidate(symbol)) {
        skipped++;
        continue;
      }
      checked++;
      const entry: UntestedSymbol = {
        path: file.path,
        name: symbol.name,
        ...(symbol.parent !== undefined ? { parent: symbol.parent } : {}),
        kind: symbol.kind,
        change: symbol.change,
        startLine: symbol.startLine,
        endLine: symbol.endLine,
        changedLines: symbol.changedLines,
        callSites: symbol.callSites,
        callerFiles: symbol.callerFiles,
      };
      const testFiles = [
        ...new Set(
          (testCalls.get(symbol.name) ?? [])
            .map((edge) => edge.path)
            .filter((testPath) => testPath !== file.path),
        ),
      ].sort(compare);
      if (testFiles.length === 0) {
        untested.push(entry);
        continue;
      }
      const importers = await importersOf(file.path);
      const sameGoPackage = (testPath: string) =>
        file.path.endsWith('.go') && path.posix.dirname(testPath) === path.posix.dirname(file.path);
      const imported = testFiles.some(
        (testPath) => importers.has(testPath) || sameGoPackage(testPath),
      );
      if (imported) {
        tested++;
        continue;
      }
      nameOnly.push({
        ...entry,
        evidence: 'name-only',
        testFiles: testFiles.slice(0, MAX_TEST_FILES_LISTED),
        testFileCount: testFiles.length,
      });
    }
  }

  untested.sort(compareSymbols);
  nameOnly.sort(compareSymbols);
  const listedUntested = untested.slice(0, limit);
  const listedNameOnly = nameOnly.slice(0, limit);

  return {
    base: changes.base,
    counts: {
      checked,
      tested,
      nameOnly: nameOnly.length,
      untested: untested.length,
      skipped,
    },
    untested: listedUntested,
    nameOnly: listedNameOnly,
    unindexed: changes.unindexed,
    filteredOut: changes.filteredOut,
    staleFiles: changes.files
      .filter((file) => file.stale)
      .map((file) => file.path)
      .sort(compare),
    truncated:
      changes.truncated ||
      untested.length > listedUntested.length ||
      nameOnly.length > listedNameOnly.length,
  };
}

function plural(count: number, singular: string, many = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : many}`;
}

function listWithLimit(items: string[], max: number): string {
  const more = items.length - max;
  return `${items.slice(0, max).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

function describeSymbol(symbol: UntestedSymbol): string {
  const name = symbol.parent !== undefined ? `${symbol.parent}.${symbol.name}` : symbol.name;
  const callers =
    symbol.callerFiles === 0
      ? 'not called from other files'
      : `called from ${plural(symbol.callerFiles, 'file')}`;
  return (
    `  ${symbol.path}:${symbol.startLine}-${symbol.endLine}  ${name} ` +
    `(${symbol.kind}, ${symbol.change})  ${callers}`
  );
}

function describeNameOnly(symbol: TestedSymbol): string {
  const more = symbol.testFileCount - symbol.testFiles.length;
  const files = symbol.testFiles.join(', ');
  return `${describeSymbol(symbol)}  tested by name in ${files}${more > 0 ? ` and ${more} more` : ''}`;
}

/** Renders untested changes as text for the terminal and for MCP clients. */
export function formatUntestedChanges(result: UntestedChanges): string {
  const { counts, base } = result;
  if (counts.checked === 0 && result.unindexed.length === 0) {
    return result.filteredOut > 0
      ? `No changed files against ${base} match the filters.`
      : `No changed functions or methods against ${base}.`;
  }
  const lines = [
    `Test coverage of changes against ${base}: ${plural(counts.checked, 'function or method', 'functions and methods')} checked, ` +
      `${counts.tested} tested, ${counts.nameOnly} by name only, ${counts.untested} untested.`,
  ];
  if (result.untested.length > 0) {
    lines.push('Untested (no test calls them):', ...result.untested.map(describeSymbol));
  }
  if (result.nameOnly.length > 0) {
    lines.push(
      'Called by tests only by name (no import found):',
      ...result.nameOnly.map(describeNameOnly),
    );
  }
  if (result.staleFiles.length > 0) {
    lines.push(
      `Index out of date for: ${listWithLimit(result.staleFiles, MAX_UNINDEXED_LISTED)}. Re-index (repolens index or serve --watch).`,
    );
  }
  if (result.unindexed.length > 0) {
    lines.push(`Not indexed: ${listWithLimit(result.unindexed, MAX_UNINDEXED_LISTED)}`);
  }
  if (result.truncated) {
    lines.push('... truncated: some lists were cut to the limit or a lookup hit a limit');
  }
  lines.push(UNTESTED_NOTE);
  return lines.join('\n');
}
