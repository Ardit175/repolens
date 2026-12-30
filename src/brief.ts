import {
  describeReason,
  getAffectedTests,
  DEFAULT_TESTS_DEPTH,
  isTestFile,
  MAX_TESTS_DEPTH,
} from './affected-tests.js';
import type { SymbolKind } from './chunker/types.js';
import { getFileDependencies, type DependencyEntry } from './deps.js';
import type { GraphStore } from './graph/types.js';
import { getChangeImpact, type ImpactedFile } from './impact.js';
import { detectLanguage, type Language } from './language.js';
import { compare, loadFileLinks, type FileLinks } from './map/links.js';
import type { VectorStore } from './store/types.js';

export interface FileBriefInput {
  path: string;
  /** Import levels for importers and tests, 1..MAX_TESTS_DEPTH, default DEFAULT_TESTS_DEPTH. */
  depth?: number;
  /** Max entries in each list, 1..MAX_BRIEF_LIMIT, default DEFAULT_BRIEF_LIMIT. */
  limit?: number;
  /** Links loaded earlier; they are read from the index when left out. */
  links?: FileLinks;
}

export interface BriefSymbol {
  name: string;
  parent?: string;
  kind: SymbolKind;
  startLine: number;
  endLine: number;
  /** Distinct non-test files that call the name and import this file, directly or within depth. */
  importedBy: number;
  /** Distinct non-test files that call the name without importing this file. */
  nameOnlyBy: number;
  /** Distinct test files that call the name, whether or not they import this file. */
  testedBy: number;
  /** Distinct non-test files with a type that directly extends or implements this one. */
  extendedBy: number;
}

export interface BriefImport {
  path: string;
  line: number;
  module: string;
}

export interface BriefImporter {
  path: string;
  line: number;
  module: string;
}

export interface BriefTest {
  path: string;
  /** The strongest reason the test was picked, worded as in `affected_tests`. */
  reason: string;
}

export interface FileBrief {
  path: string;
  language: Language | 'unknown';
  /** The last line of the file's last chunk. */
  lines: number;
  /** Import levels that were followed for importers and tests. */
  depth: number;
  /** In source order, at most MAX_BRIEF_SYMBOLS. */
  symbols: BriefSymbol[];
  /** Direct imports that resolve to an indexed file, by line. */
  imports: BriefImport[];
  unresolved: { module: string; line: number }[];
  /** Direct importers that are not test files, by path. */
  importers: BriefImporter[];
  tests: BriefTest[];
  /** Full sizes of the lists before they were cut. */
  counts: {
    symbols: number;
    imports: number;
    unresolved: number;
    /** Direct importers that are not test files. */
    importers: number;
    /** Non-test files that import this file within `depth` levels. */
    transitiveImporters: number;
    /** Direct importers that are test files. */
    testImporters: number;
    tests: number;
  };
  /** True when a list was cut or when a composed lookup left results out because of a limit. */
  truncated: boolean;
}

export const DEFAULT_BRIEF_LIMIT = 20;
export const MAX_BRIEF_LIMIT = 50;
export const MAX_BRIEF_SYMBOLS = 200;

const CHUNK_LIMIT = 1000;
const BRIEF_NOTE =
  'Calls are matched by name; counts may include unrelated symbols with the same name, most often the name-only ones.';

function checkRange(name: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(`${name} must be an integer from 1 to ${max}`);
  }
}

interface SymbolUsers {
  imported: Set<string>;
  nameOnly: Set<string>;
  tests: Set<string>;
  subtypes: Set<string>;
}

/** For each qualified symbol name, the distinct files that use it, split by how they relate. */
function groupUsers(files: ImpactedFile[]): Map<string, SymbolUsers> {
  const users = new Map<string, SymbolUsers>();
  const usersOf = (symbol: string): SymbolUsers => {
    const known = users.get(symbol) ?? {
      imported: new Set<string>(),
      nameOnly: new Set<string>(),
      tests: new Set<string>(),
      subtypes: new Set<string>(),
    };
    users.set(symbol, known);
    return known;
  };
  for (const file of files) {
    const test = isTestFile(file.path);
    for (const call of file.calls) {
      const known = usersOf(call.symbol);
      if (test) known.tests.add(file.path);
      else if (file.importDepth === undefined) known.nameOnly.add(file.path);
      else known.imported.add(file.path);
    }
    if (test) continue;
    for (const subtype of file.subtypes) usersOf(subtype.symbol).subtypes.add(file.path);
  }
  return users;
}

function describeEntry(entry: DependencyEntry): BriefImport {
  return { path: entry.path, line: entry.line, module: entry.module };
}

/**
 * Gathers what an editor needs to know before changing one file: its symbols and how many files use
 * each, what it imports, who imports it and which tests to run. It is the file-level sibling of
 * `getSymbolContext`. Calls are matched by name, so `nameOnlyBy` counts may be unrelated symbols.
 * The links are loaded once unless `input.links` is given.
 */
export async function getFileBrief(
  store: VectorStore,
  graph: GraphStore,
  input: FileBriefInput,
): Promise<FileBrief> {
  const depth = input.depth ?? DEFAULT_TESTS_DEPTH;
  const limit = input.limit ?? DEFAULT_BRIEF_LIMIT;
  checkRange('depth', depth, MAX_TESTS_DEPTH);
  checkRange('limit', limit, MAX_BRIEF_LIMIT);
  const links = input.links ?? (await loadFileLinks(store, graph));

  const impact = await getChangeImpact(
    store,
    graph,
    { path: input.path, depth, unbounded: true, skipOverrides: true },
    links,
  );
  const start = impact.path;
  const deps = await getFileDependencies(
    store,
    graph,
    { path: start, direction: 'both', depth: 1, perLevelLimit: Infinity },
    links,
  );
  const affected = await getAffectedTests(store, graph, { paths: [start], depth, links });
  const chunks = await store.findChunks({ path: start, limit: CHUNK_LIMIT });

  const users = groupUsers(impact.files);
  const symbols: BriefSymbol[] = impact.symbols.map((symbol) => {
    const qualified = symbol.parent === undefined ? symbol.name : `${symbol.parent}.${symbol.name}`;
    const found = users.get(qualified);
    return {
      name: symbol.name,
      ...(symbol.parent === undefined ? {} : { parent: symbol.parent }),
      kind: symbol.kind,
      startLine: symbol.startLine,
      endLine: symbol.endLine,
      importedBy: found?.imported.size ?? 0,
      nameOnlyBy: found?.nameOnly.size ?? 0,
      testedBy: found?.tests.size ?? 0,
      extendedBy: found?.subtypes.size ?? 0,
    };
  });

  const imports = deps.imports
    .map(describeEntry)
    .sort((a, b) => a.line - b.line || compare(a.path, b.path));
  const directImporters = deps.importers.map(describeEntry);
  const importers = directImporters.filter((entry) => !isTestFile(entry.path));
  const transitiveImporters = impact.files.filter(
    (file) => file.importDepth !== undefined && !isTestFile(file.path),
  ).length;
  const tests: BriefTest[] = affected.tests.map((test) => ({
    path: test.path,
    reason: describeReason(test.reasons[0]!),
  }));

  const counts = {
    symbols: symbols.length,
    imports: imports.length,
    unresolved: deps.unresolved.length,
    importers: importers.length,
    transitiveImporters,
    testImporters: directImporters.length - importers.length,
    tests: affected.total,
  };
  const cut =
    symbols.length > MAX_BRIEF_SYMBOLS ||
    imports.length > limit ||
    deps.unresolved.length > limit ||
    importers.length > limit ||
    affected.total > limit;

  return {
    path: start,
    language: detectLanguage(start) ?? 'unknown',
    lines: Math.max(0, ...chunks.map((chunk) => chunk.endLine)),
    depth,
    symbols: symbols.slice(0, MAX_BRIEF_SYMBOLS),
    imports: imports.slice(0, limit),
    unresolved: deps.unresolved.slice(0, limit),
    importers: importers.slice(0, limit),
    tests: tests.slice(0, limit),
    counts,
    truncated: cut || impact.truncated || deps.truncated || affected.truncated,
  };
}

function plural(count: number, singular: string, many = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : many}`;
}

function describeSymbol(symbol: BriefSymbol): string {
  const name = symbol.parent === undefined ? symbol.name : `${symbol.parent}.${symbol.name}`;
  const head = `  ${name} (${symbol.kind}) lines ${symbol.startLine}-${symbol.endLine}`;
  const parts = [
    ...(symbol.importedBy > 0 ? [plural(symbol.importedBy, 'importing file')] : []),
    ...(symbol.nameOnlyBy > 0 ? [`${symbol.nameOnlyBy} by name only`] : []),
    ...(symbol.testedBy > 0 ? [plural(symbol.testedBy, 'test')] : []),
  ];
  const uses = [
    ...(parts.length > 0 ? [`used by ${parts.join(', ')}`] : []),
    ...(symbol.extendedBy > 0 ? [`extended by ${plural(symbol.extendedBy, 'file')}`] : []),
  ];
  return `${head}  ${uses.length === 0 ? 'not called from other files' : uses.join(', ')}`;
}

function section(title: string, rows: string[], total: number): string[] {
  return [
    title,
    ...(rows.length === 0 ? ['  (none)'] : rows),
    ...(rows.length < total ? [`  ... and ${total - rows.length} more`] : []),
  ];
}

/** Renders a file brief as text for the terminal and for MCP clients. */
export function formatFileBrief(brief: FileBrief): string {
  const { counts } = brief;
  const importedBy =
    `Imported by (${counts.importers} direct, ` +
    `${counts.transitiveImporters} within depth ${brief.depth}):`;
  const lines = [
    `${brief.path} (${brief.language}, ${brief.lines} lines)`,
    ...section(`Symbols (${counts.symbols}):`, brief.symbols.map(describeSymbol), counts.symbols),
    ...section(
      `Imports (${counts.imports}):`,
      brief.imports.map((entry) => `  ${entry.path}  line ${entry.line}  '${entry.module}'`),
      counts.imports,
    ),
    ...section(
      `Unresolved imports (${counts.unresolved}):`,
      brief.unresolved.map((entry) => `  '${entry.module}'  line ${entry.line}`),
      counts.unresolved,
    ),
    ...section(
      importedBy,
      brief.importers.map((entry) => `  ${entry.path}  line ${entry.line}  '${entry.module}'`),
      counts.importers,
    ),
  ];
  if (counts.testImporters > 0) {
    lines.push(`  plus ${plural(counts.testImporters, 'test file')} importing it directly`);
  }
  lines.push(
    ...section(
      `Tests to run (${counts.tests}):`,
      brief.tests.map((test) => `  ${test.path}  ${test.reason}`),
      counts.tests,
    ),
  );
  if (brief.truncated) lines.push('... some results were left out because of a limit');
  lines.push(BRIEF_NOTE);
  return lines.join('\n');
}
