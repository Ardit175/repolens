import { isTestFile } from './affected-tests.js';
import { normalisePath } from './deps.js';
import type { GraphStore } from './graph/types.js';
import { detectLanguage, type Language } from './language.js';
import { compare, loadFileLinks, type FileLinks } from './map/links.js';
import type { VectorStore } from './store/types.js';

export interface HubFile {
  path: string;
  language: Language | 'unknown';
  /** Distinct files that import this file directly. */
  importers: number;
  /** Distinct files that import it directly or through other files, not counting itself. */
  reach: number;
  /** Distinct files this file imports. */
  imports: number;
}

export interface HubFiles {
  /** Ranked by direct importers, then reach, then path, cut to the limit. */
  files: HubFile[];
  /** Files with at least one importer after the filters, counted before the cut. */
  total: number;
  /** Files that take part in at least one counted import, as importer or as imported file. */
  linked: number;
  /** True when `total` is larger than `files.length`. */
  truncated: boolean;
  /** True when imports from test files were counted. */
  testsCounted: boolean;
  /** True when a path prefix or a language filter was given. */
  filtered: boolean;
}

export interface HubFilesInput {
  /** Only report files under this directory prefix. Imports are still counted everywhere. */
  pathPrefix?: string;
  /** Only report files of this language, e.g. `typescript`. */
  language?: string;
  /** Count imports from test files and report test files. Left out by default. */
  includeTests?: boolean;
  /** How many files to report, clamped to 1..MAX_HUB_LIMIT. */
  limit?: number;
  /** Reuse links that were already loaded instead of reading the index again. */
  links?: FileLinks;
}

export const DEFAULT_HUB_LIMIT = 20;
export const MAX_HUB_LIMIT = 100;

const HUBS_NOTE =
  'Imports resolve by path only, so files used through packages, C# namespaces or Swift modules have lower counts than they should';

/** The files each file is imported by, and the files each file imports, as sets of paths. */
interface ImportGraph {
  importedBy: Map<string, Set<string>>;
  importsOf: Map<string, Set<string>>;
}

function addEdge(map: Map<string, Set<string>>, key: string, value: string): void {
  const set = map.get(key);
  if (set === undefined) map.set(key, new Set([value]));
  else set.add(value);
}

/**
 * Distinct import pairs from the resolved links. Duplicate edges collapse to one, and imports
 * that involve a test file are dropped unless `includeTests` is set.
 */
function buildImportGraph(links: FileLinks, includeTests: boolean): ImportGraph {
  const importedBy = new Map<string, Set<string>>();
  const importsOf = new Map<string, Set<string>>();
  for (const { from, to } of links.resolved) {
    if (from === to) continue;
    if (!includeTests && (isTestFile(from) || isTestFile(to))) continue;
    addEdge(importedBy, to, from);
    addEdge(importsOf, from, to);
  }
  return { importedBy, importsOf };
}

/**
 * How many files depend on `start` directly or through other files. A breadth-first walk over
 * the importer direction with a visited set, so a cycle ends the walk and never counts `start`.
 */
function countReach(start: string, importedBy: ReadonlyMap<string, ReadonlySet<string>>): number {
  const seen = new Set([start]);
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    for (const importer of importedBy.get(queue[head]!) ?? []) {
      if (seen.has(importer)) continue;
      seen.add(importer);
      queue.push(importer);
    }
  }
  return seen.size - 1;
}

/** Distinct direct importers per file, over the same import graph hub_files counts. */
export function importerCounts(links: FileLinks, includeTests: boolean): Map<string, number> {
  const { importedBy } = buildImportGraph(links, includeTests);
  return new Map([...importedBy].map(([file, importers]) => [file, importers.size]));
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_HUB_LIMIT;
  return Math.min(Math.max(Math.floor(limit), 1), MAX_HUB_LIMIT);
}

/**
 * The indexed files that most other files depend on, as a guide to what is central, risky to
 * change and worth reading first. Counting always covers the whole index; the path and language
 * filters only choose which files are reported. Test files are not counted unless asked for.
 */
export async function getHubFiles(
  store: VectorStore,
  graph: GraphStore,
  input: HubFilesInput = {},
): Promise<HubFiles> {
  const prefix = input.pathPrefix === undefined ? '' : normalisePath(input.pathPrefix);
  const limit = clampLimit(input.limit);
  const links = input.links ?? (await loadFileLinks(store, graph));
  const { importedBy, importsOf } = buildImportGraph(links, input.includeTests === true);

  const hubs: HubFile[] = [];
  for (const [file, importers] of importedBy) {
    if (!file.startsWith(prefix)) continue;
    const language = detectLanguage(file) ?? 'unknown';
    if (input.language !== undefined && language !== input.language) continue;
    hubs.push({
      path: file,
      language,
      importers: importers.size,
      reach: countReach(file, importedBy),
      imports: importsOf.get(file)?.size ?? 0,
    });
  }
  hubs.sort((a, b) => b.importers - a.importers || b.reach - a.reach || compare(a.path, b.path));

  const files = hubs.slice(0, limit);
  return {
    files,
    total: hubs.length,
    linked: new Set([...importedBy.keys(), ...importsOf.keys()]).size,
    truncated: hubs.length > files.length,
    testsCounted: input.includeTests === true,
    filtered: input.pathPrefix !== undefined || input.language !== undefined,
  };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** Renders the hub files as text for the terminal and for MCP clients. */
export function formatHubFiles(result: HubFiles): string {
  const note = result.testsCounted ? `${HUBS_NOTE}.` : `${HUBS_NOTE}; test files are not counted.`;
  if (result.files.length === 0) {
    const scope = result.filtered ? ' that matches the filters' : '';
    return [`No indexed file${scope} is imported by another indexed file.`, note].join('\n');
  }
  const lines = [
    `Hub files (${result.files.length} of ${plural(result.total, 'file')} with importers, ranked by direct importers):`,
  ];
  for (const f of result.files) {
    lines.push(
      `  ${f.path} (${f.language}): ${plural(f.importers, 'importer')}, reach ${f.reach}, imports ${f.imports}`,
    );
  }
  lines.push(`Counted over ${result.linked} linked files. ${note}`);
  return lines.join('\n');
}
