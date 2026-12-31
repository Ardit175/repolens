import { formatAffectedTests, getAffectedTests } from '../affected-tests.js';
import { formatFileBrief, getFileBrief } from '../brief.js';
import type { Chunk, SymbolKind } from '../chunker/types.js';
import { formatTaskContext, getTaskContext } from '../task.js';
import { formatImportCycles, getImportCycles } from '../cycles.js';
import {
  formatFileDependencies,
  getFileDependencies,
  UnknownFileError,
  type DependencyDirection,
} from '../deps.js';
import type { GraphEdge } from '../graph/types.js';
import { formatChangeImpact, getChangeImpact, UnknownSymbolError } from '../impact.js';
import type { Runtime } from '../runtime.js';
import { describeMatch, searchIndex, type SearchMode } from '../search.js';
import { formatIndexStatus, getIndexStatus } from '../status.js';
import { formatSymbolOutline, getSymbolOutline } from '../outline.js';
import {
  authorCommits,
  baseFileReader,
  commitFiles,
  diffHunks,
  fileChurn,
  GitError,
} from '../git.js';
import { formatSymbolContext, getSymbolContext } from '../context.js';
import { AmbiguousSymbolError, SymbolNotFoundError } from '../symbols.js';
import { formatCallPaths, getCallPaths } from '../callpath.js';
import { formatTypeHierarchy, getTypeHierarchy, type HierarchyDirection } from '../hierarchy.js';
import { formatMethodImplementations, getMethodImplementations } from '../implementations.js';
import { formatCoChangePairs, getCoChangePairs } from '../cochange.js';
import { formatChangedSymbols, getChangedSymbols, workingTreeReader } from '../changes.js';
import { formatReviewSummary, getReviewSummary } from '../review.js';
import { formatUntestedChanges, getUntestedChanges } from '../untested.js';
import { formatFileExperts, getFileExperts } from '../experts.js';
import { formatChangeHotspots, getChangeHotspots } from '../hotspots.js';
import {
  formatBoundaryViolations,
  getBoundaryViolations,
  NO_BOUNDARY_RULES_MESSAGE,
} from '../boundaries.js';
import { formatHubFiles, getHubFiles } from '../hubs.js';
import { findDuplicateCode, formatDuplicateCode } from '../duplicates.js';
import { findSimilarCode, formatSimilarCode } from '../similar.js';
import { formatUnimportedFiles, getUnimportedFiles } from '../orphans.js';
import { formatUnusedSymbols, getUnusedSymbols } from '../unused.js';

/** Raised for a request that is valid but has no answer, for example an unknown symbol. */
export class ToolError extends Error {}

export const MAX_SEARCH_RESULTS = 20;
export const DEFAULT_SEARCH_RESULTS = 5;
export const DEFAULT_LIST_LIMIT = 200;
export const MAX_LIST_LIMIT = 1000;
export const DEFAULT_REFERENCE_LIMIT = 50;
export const MAX_REFERENCE_LIMIT = 200;
export const DEFAULT_GRAPH_DEPTH = 2;
export const MAX_GRAPH_DEPTH = 5;
/** Most nodes shown on one level of a call graph; the rest are summarised as "... N more". */
export const MAX_GRAPH_LEVEL_NODES = 25;

const NAME_ONLY_NOTE =
  'Matching is by name only (not type-resolved), so unrelated symbols that share a name can appear.';

function qualifiedName(chunk: Chunk): string {
  return chunk.parent ? `${chunk.parent}.${chunk.name}` : chunk.name;
}

function location(chunk: Chunk): string {
  return `${chunk.path}:${chunk.startLine}-${chunk.endLine}`;
}

function describeChunk(chunk: Chunk): string {
  return `${location(chunk)}  ${qualifiedName(chunk)} (${chunk.kind}, ${chunk.language})`;
}

function withCode(chunk: Chunk, heading: string): string {
  return `${heading}\n\`\`\`${chunk.language === 'unknown' ? '' : chunk.language}\n${chunk.content}\n\`\`\``;
}

export interface SearchCodeInput {
  query: string;
  limit?: number | undefined;
  path?: string | undefined;
  language?: string | undefined;
  mode?: SearchMode | undefined;
}

/** Search: exact symbol-name matches first (hybrid mode), then the closest chunks, with full code. */
export async function searchCode(runtime: Runtime, input: SearchCodeInput): Promise<string> {
  const filter = {
    ...(input.path === undefined ? {} : { pathPrefix: input.path }),
    ...(input.language === undefined ? {} : { language: input.language }),
  };
  const hits = await searchIndex({
    store: runtime.store,
    embeddings: runtime.embeddings,
    query: input.query,
    limit: input.limit ?? DEFAULT_SEARCH_RESULTS,
    filter,
    ...(input.mode === undefined ? {} : { mode: input.mode }),
  });
  if (hits.length === 0) return 'No results.';
  return hits
    .map((hit, i) =>
      withCode(hit.chunk, `${i + 1}. ${describeChunk(hit.chunk)}  ${describeMatch(hit)}`),
    )
    .join('\n\n');
}

export interface GetSymbolInput {
  name: string;
  path?: string | undefined;
}

/**
 * Looks a symbol up by exact name. `Class.method` is accepted and matches on the parent too.
 * Every match is returned because names are not unique across files.
 */
export async function getSymbol(runtime: Runtime, input: GetSymbolInput): Promise<string> {
  const requested = input.name.trim();
  const dot = requested.lastIndexOf('.');
  const parent = dot > 0 ? requested.slice(0, dot) : undefined;
  const name = dot > 0 ? requested.slice(dot + 1) : requested;
  if (name === '') throw new ToolError('Symbol name must not be empty');
  const found = await runtime.store.findChunks({
    name,
    ...(input.path === undefined ? {} : { path: input.path }),
  });
  const matches = parent === undefined ? found : found.filter((c) => c.parent === parent);
  if (matches.length === 0) {
    throw new ToolError(
      `No symbol named "${requested}"${input.path === undefined ? '' : ` in ${input.path}`} is indexed. Try search_code for a fuzzy match.`,
    );
  }
  return matches.map((chunk) => withCode(chunk, describeChunk(chunk))).join('\n\n');
}

export interface ListFilesInput {
  path?: string | undefined;
  limit?: number | undefined;
}

/** Lists indexed files, optionally under a directory prefix, in alphabetical order. */
export async function listFiles(runtime: Runtime, input: ListFilesInput): Promise<string> {
  const limit = input.limit ?? DEFAULT_LIST_LIMIT;
  const prefix = input.path ?? '';
  const paths = [...(await runtime.store.listIdsByPath()).keys()]
    .filter((p) => p.startsWith(prefix))
    .sort();
  if (paths.length === 0) {
    return prefix === '' ? 'The index is empty. Run `repolens index <path>` first.' : 'No files.';
  }
  const shown = paths.slice(0, limit);
  const lines = [`${paths.length} file${paths.length === 1 ? '' : 's'}`, ...shown];
  if (paths.length > shown.length) lines.push(`... ${paths.length - shown.length} more`);
  return lines.join('\n');
}

export interface FileContextInput {
  path: string;
}

/** An outline of one file followed by its chunks in line order. */
export async function fileContext(runtime: Runtime, input: FileContextInput): Promise<string> {
  const chunks = await runtime.store.findChunks({ path: input.path, limit: MAX_LIST_LIMIT });
  if (chunks.length === 0) {
    throw new ToolError(`${input.path} is not indexed. Use list_files to see indexed paths.`);
  }
  const outline = chunks.map(
    (c) => `- ${qualifiedName(c)} (${c.kind}) lines ${c.startLine}-${c.endLine}`,
  );
  const sections = chunks.map((c) => withCode(c, `${location(c)}  ${qualifiedName(c)}`));
  return [input.path, `Outline:\n${outline.join('\n')}`, ...sections].join('\n\n');
}

export interface FindReferencesInput {
  name: string;
  limit?: number | undefined;
}

function describeReference(edge: GraphEdge): string {
  if (edge.kind === 'import') {
    const alias = edge.alias === undefined ? '' : ` as ${edge.alias}`;
    return `${edge.path}:${edge.line}  import from "${edge.module ?? ''}"${alias}`;
  }
  const parent = edge.fromParent === undefined ? '' : `${edge.fromParent}.`;
  const where = edge.from === undefined ? 'top level' : `${parent}${edge.from}`;
  return `${edge.path}:${edge.line}  ${edge.kind === 'inherit' ? 'base type of' : 'call in'} ${where}`;
}

/** Every import of, call to and subtype of `name` in the symbol graph, ordered by path then line. */
export async function findReferences(
  runtime: Runtime,
  input: FindReferencesInput,
): Promise<string> {
  const name = input.name.trim();
  if (name === '') throw new ToolError('Symbol name must not be empty');
  const limit = input.limit ?? DEFAULT_REFERENCE_LIMIT;
  const edges = await runtime.graph.findEdges({ target: name, limit: limit + 1 });
  if (edges.length === 0) return `No references to "${name}" found. ${NAME_ONLY_NOTE}`;
  const shown = edges.slice(0, limit);
  const lines = [
    `References to "${name}"${edges.length > limit ? ` (first ${limit})` : ` (${edges.length})`}`,
    ...shown.map(describeReference),
  ];
  if (edges.length > limit)
    lines.push(`... more; raise limit (max ${MAX_REFERENCE_LIMIT}) to see them`);
  lines.push(NAME_ONLY_NOTE);
  return lines.join('\n');
}

export interface CallGraphInput {
  name: string;
  direction?: 'callers' | 'callees' | undefined;
  depth?: number | undefined;
}

interface GraphNode {
  name: string;
  label: string;
  seen: boolean;
  children: GraphNode[];
  omitted: number;
}

/** The names one step away from `name`, each with the call site that links them. */
async function neighbours(
  runtime: Runtime,
  name: string,
  direction: 'callers' | 'callees',
  scope: Chunk[] | undefined,
): Promise<Map<string, GraphEdge>> {
  const found = new Map<string, GraphEdge>();
  if (direction === 'callers') {
    const edges = await runtime.graph.findEdges({ kind: 'call', target: name });
    for (const edge of edges) {
      if (edge.from !== undefined && !found.has(edge.from)) found.set(edge.from, edge);
    }
    return found;
  }
  const edges = await runtime.graph.findEdges({ kind: 'call', from: name });
  for (const edge of edges) {
    if (scope !== undefined && !scope.some((c) => sameScope(c, edge))) continue;
    if (!found.has(edge.target)) found.set(edge.target, edge);
  }
  return found;
}

function sameScope(chunk: Chunk, edge: GraphEdge): boolean {
  if (chunk.path !== edge.path) return false;
  return (
    chunk.parent === undefined || edge.fromParent === undefined || chunk.parent === edge.fromParent
  );
}

function renderTree(node: GraphNode, depth: number, out: string[]): void {
  out.push(`${'  '.repeat(depth)}${node.label}${node.seen ? ' (seen)' : ''}`);
  for (const child of node.children) renderTree(child, depth + 1, out);
  if (node.omitted > 0) out.push(`${'  '.repeat(depth + 1)}... ${node.omitted} more`);
}

/**
 * Breadth-first call graph around `name`, rendered as an indented tree. A name that already
 * appeared is marked "(seen)" and not expanded, which also stops cycles.
 */
export async function callGraph(runtime: Runtime, input: CallGraphInput): Promise<string> {
  const name = input.name.trim();
  if (name === '') throw new ToolError('Symbol name must not be empty');
  const direction = input.direction ?? 'callers';
  const maxDepth = input.depth ?? DEFAULT_GRAPH_DEPTH;
  let scope: Chunk[] | undefined;
  if (direction === 'callees') {
    scope = await runtime.store.findChunks({ name });
    if (scope.length === 0) {
      throw new ToolError(`Symbol "${name}" not found. Try search_code to find the right name.`);
    }
  }
  const root: GraphNode = { name, label: name, seen: false, children: [], omitted: 0 };
  const visited = new Set([name]);
  let level: GraphNode[] = [root];
  for (let depth = 1; depth <= maxDepth && level.length > 0; depth++) {
    const next: GraphNode[] = [];
    let added = 0;
    for (const parent of level) {
      const found = await neighbours(
        runtime,
        parent.name,
        direction,
        depth === 1 ? scope : undefined,
      );
      for (const [label, edge] of found) {
        if (added >= MAX_GRAPH_LEVEL_NODES) {
          parent.omitted++;
          continue;
        }
        added++;
        const seen = visited.has(label);
        const child: GraphNode = {
          name: label,
          label: `${label}  ${edge.path}:${edge.line}`,
          seen,
          children: [],
          omitted: 0,
        };
        parent.children.push(child);
        if (!seen) {
          visited.add(label);
          next.push(child);
        }
      }
    }
    level = next;
  }
  const out: string[] = [];
  renderTree(root, 0, out);
  if (root.children.length === 0 && root.omitted === 0) {
    out.push(`  (no ${direction} found)`);
    out.push(NAME_ONLY_NOTE);
  }
  return out.join('\n');
}

/** Describes the index this server answers from and whether a watcher keeps it fresh. */
export async function indexStatus(runtime: Runtime): Promise<string> {
  const status = await getIndexStatus({
    index: runtime.index,
    store: runtime.store,
    graph: runtime.graph,
    embeddings: runtime.embeddings,
    watch: runtime.watch,
  });
  return formatIndexStatus(status);
}

export interface FileDependenciesInput {
  path: string;
  direction?: DependencyDirection | undefined;
  depth?: number | undefined;
}

/** The files a file imports and the files that import it, resolved by path against the index. */
export async function fileDependencies(
  runtime: Runtime,
  input: FileDependenciesInput,
): Promise<string> {
  try {
    const deps = await getFileDependencies(runtime.store, runtime.graph, {
      path: input.path,
      ...(input.direction === undefined ? {} : { direction: input.direction }),
      ...(input.depth === undefined ? {} : { depth: input.depth }),
    });
    return formatFileDependencies(deps);
  } catch (error) {
    if (error instanceof UnknownFileError) throw new ToolError(error.message);
    throw error;
  }
}

export interface ChangeImpactInput {
  path: string;
  symbol?: string | undefined;
  depth?: number | undefined;
}

/** What a change to a file, or to one of its symbols, can reach through imports and calls. */
export async function changeImpact(runtime: Runtime, input: ChangeImpactInput): Promise<string> {
  try {
    const impact = await getChangeImpact(runtime.store, runtime.graph, {
      path: input.path,
      ...(input.symbol === undefined ? {} : { symbol: input.symbol }),
      ...(input.depth === undefined ? {} : { depth: input.depth }),
    });
    return formatChangeImpact(impact);
  } catch (error) {
    if (error instanceof UnknownFileError || error instanceof UnknownSymbolError) {
      throw new ToolError(error.message);
    }
    throw error;
  }
}

export interface SymbolContextToolInput {
  name: string;
  path?: string | undefined;
  depth?: number | undefined;
  limit?: number | undefined;
}

/** One symbol's code with what it calls, who calls it and which tests call it. */
export async function symbolContext(
  runtime: Runtime,
  input: SymbolContextToolInput,
): Promise<string> {
  try {
    const context = await getSymbolContext(runtime.store, runtime.graph, {
      name: input.name,
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(input.depth === undefined ? {} : { depth: input.depth }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
    return formatSymbolContext(context);
  } catch (error) {
    if (
      error instanceof SymbolNotFoundError ||
      error instanceof AmbiguousSymbolError ||
      error instanceof RangeError
    ) {
      throw new ToolError(error.message);
    }
    throw error;
  }
}

export interface CallPathToolInput {
  from: string;
  to: string;
  path?: string | undefined;
  maxDepth?: number | undefined;
  limit?: number | undefined;
}

/** The shortest chains of calls from one symbol to another. */
export async function callPath(runtime: Runtime, input: CallPathToolInput): Promise<string> {
  try {
    const result = await getCallPaths(runtime.store, runtime.graph, {
      from: input.from,
      to: input.to,
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(input.maxDepth === undefined ? {} : { maxDepth: input.maxDepth }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
    return formatCallPaths(result);
  } catch (error) {
    if (
      error instanceof SymbolNotFoundError ||
      error instanceof AmbiguousSymbolError ||
      error instanceof RangeError
    ) {
      throw new ToolError(error.message);
    }
    throw error;
  }
}

export interface TypeHierarchyInput {
  name: string;
  path?: string | undefined;
  direction?: HierarchyDirection | undefined;
  depth?: number | undefined;
  limit?: number | undefined;
}

/** What a type extends or implements, and what extends or implements it. */
export async function typeHierarchy(runtime: Runtime, input: TypeHierarchyInput): Promise<string> {
  try {
    const result = await getTypeHierarchy(runtime.store, runtime.graph, {
      name: input.name,
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(input.direction === undefined ? {} : { direction: input.direction }),
      ...(input.depth === undefined ? {} : { depth: input.depth }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
    return formatTypeHierarchy(result);
  } catch (error) {
    if (
      error instanceof SymbolNotFoundError ||
      error instanceof AmbiguousSymbolError ||
      error instanceof RangeError
    ) {
      throw new ToolError(error.message);
    }
    throw error;
  }
}

export interface MethodImplementationsToolInput {
  name: string;
  path?: string | undefined;
  depth?: number | undefined;
  limit?: number | undefined;
}

/** The methods that implement or override a method, and the base methods it overrides. */
export async function methodImplementations(
  runtime: Runtime,
  input: MethodImplementationsToolInput,
): Promise<string> {
  try {
    const result = await getMethodImplementations(runtime.store, runtime.graph, {
      name: input.name,
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(input.depth === undefined ? {} : { depth: input.depth }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
    return formatMethodImplementations(result);
  } catch (error) {
    if (
      error instanceof SymbolNotFoundError ||
      error instanceof AmbiguousSymbolError ||
      error instanceof RangeError
    ) {
      throw new ToolError(error.message);
    }
    throw error;
  }
}

export interface AffectedTestsToolInput {
  paths: string[];
  depth?: number | undefined;
}

/** The test files to run after changing files, each with the reasons it was picked. */
export async function affectedTests(
  runtime: Runtime,
  input: AffectedTestsToolInput,
): Promise<string> {
  try {
    const result = await getAffectedTests(runtime.store, runtime.graph, {
      paths: input.paths,
      ...(input.depth === undefined ? {} : { depth: input.depth }),
    });
    return formatAffectedTests(result);
  } catch (error) {
    if (error instanceof UnknownFileError || error instanceof RangeError) {
      throw new ToolError(error.message);
    }
    throw error;
  }
}

export interface UnusedSymbolsToolInput {
  path?: string | undefined;
  language?: string | undefined;
  include_tests?: boolean | undefined;
}

/** The functions and methods nothing in the index calls or imports by name: likely dead code. */
export async function unusedSymbols(
  runtime: Runtime,
  input: UnusedSymbolsToolInput,
): Promise<string> {
  const result = await getUnusedSymbols(runtime.store, runtime.graph, {
    ...(input.path === undefined ? {} : { pathPrefix: input.path }),
    ...(input.language === undefined ? {} : { language: input.language }),
    ...(input.include_tests === undefined ? {} : { includeTests: input.include_tests }),
  });
  return formatUnusedSymbols(result);
}

export interface ImportCyclesToolInput {
  path?: string | undefined;
}

/** The groups of indexed files that import each other in a ring, each with one shortest loop. */
export async function importCycles(
  runtime: Runtime,
  input: ImportCyclesToolInput,
): Promise<string> {
  const result = await getImportCycles(runtime.store, runtime.graph, {
    ...(input.path === undefined ? {} : { pathPrefix: input.path }),
  });
  return formatImportCycles(result);
}

export interface UnimportedFilesToolInput {
  path?: string | undefined;
  language?: string | undefined;
  include_tests?: boolean | undefined;
}

/** The source files no other indexed file imports: likely dead files. */
export async function unimportedFiles(
  runtime: Runtime,
  input: UnimportedFilesToolInput,
): Promise<string> {
  const result = await getUnimportedFiles(runtime.store, runtime.graph, {
    ...(input.path === undefined ? {} : { pathPrefix: input.path }),
    ...(input.language === undefined ? {} : { language: input.language }),
    ...(input.include_tests === undefined ? {} : { includeTests: input.include_tests }),
  });
  return formatUnimportedFiles(result);
}

export interface SymbolOutlineToolInput {
  path?: string | undefined;
  language?: string | undefined;
  kinds?: SymbolKind[] | undefined;
}

/** The symbols of one file or of every file under a directory, without their code. */
export async function symbolOutline(
  runtime: Runtime,
  input: SymbolOutlineToolInput,
): Promise<string> {
  const outline = await getSymbolOutline(runtime.store, {
    ...(input.path === undefined ? {} : { path: input.path }),
    ...(input.language === undefined ? {} : { language: input.language }),
    ...(input.kinds === undefined ? {} : { kinds: input.kinds }),
  });
  if (outline.files.length === 0) {
    throw new ToolError(
      `Nothing is indexed${outline.path === '' ? '' : ` under ${outline.path}`}${input.language === undefined ? '' : ` for language ${input.language}`}. Use list_files to see indexed paths.`,
    );
  }
  return formatSymbolOutline(outline);
}

export interface HubFilesToolInput {
  path?: string | undefined;
  language?: string | undefined;
  include_tests?: boolean | undefined;
  limit?: number | undefined;
}

/** The files most other files import, ranked by direct importers with their transitive reach. */
export async function hubFiles(runtime: Runtime, input: HubFilesToolInput): Promise<string> {
  const result = await getHubFiles(runtime.store, runtime.graph, {
    ...(input.path === undefined ? {} : { pathPrefix: input.path }),
    ...(input.language === undefined ? {} : { language: input.language }),
    ...(input.include_tests === undefined ? {} : { includeTests: input.include_tests }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
  });
  return formatHubFiles(result);
}

export interface BoundaryViolationsToolInput {
  path?: string | undefined;
  include_tests?: boolean | undefined;
}

/** Imports that break the boundary rules declared in repolens.json. */
export async function boundaryViolations(
  runtime: Runtime,
  input: BoundaryViolationsToolInput,
): Promise<string> {
  const rules = runtime.boundaries;
  if (rules === undefined || rules.length === 0) throw new ToolError(NO_BOUNDARY_RULES_MESSAGE);
  const result = await getBoundaryViolations(runtime.store, runtime.graph, {
    rules,
    ...(input.path === undefined ? {} : { pathPrefix: input.path }),
    ...(input.include_tests === undefined ? {} : { includeTests: input.include_tests }),
  });
  return formatBoundaryViolations(result);
}

export interface ChangeHotspotsToolInput {
  since?: string | undefined;
  path?: string | undefined;
  language?: string | undefined;
  include_tests?: boolean | undefined;
  limit?: number | undefined;
}

/** The indexed files git changed most, weighted by how many files import them. */
export async function changeHotspots(
  runtime: Runtime,
  input: ChangeHotspotsToolInput,
): Promise<string> {
  if (runtime.root === undefined) {
    throw new ToolError(
      'change_hotspots reads git history, so it needs the repository checkout: start the server with `repolens serve --root <path>` (or `--watch <path>`).',
    );
  }
  try {
    const churn = await fileChurn(
      runtime.root,
      input.since === undefined ? {} : { since: input.since },
    );
    const result = await getChangeHotspots(runtime.store, runtime.graph, {
      churn,
      ...(input.since === undefined ? {} : { since: input.since }),
      ...(input.path === undefined ? {} : { pathPrefix: input.path }),
      ...(input.language === undefined ? {} : { language: input.language }),
      ...(input.include_tests === undefined ? {} : { includeTests: input.include_tests }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
    return formatChangeHotspots(result);
  } catch (error) {
    if (error instanceof GitError) throw new ToolError(error.message);
    throw error;
  }
}

export interface CoChangePairsToolInput {
  since?: string | undefined;
  path?: string | undefined;
  language?: string | undefined;
  include_tests?: boolean | undefined;
  include_linked?: boolean | undefined;
  min_together?: number | undefined;
  min_coupling?: number | undefined;
  limit?: number | undefined;
}

/** Indexed files git usually changes in the same commits although neither imports the other. */
export async function coChangePairs(
  runtime: Runtime,
  input: CoChangePairsToolInput,
): Promise<string> {
  if (runtime.root === undefined) {
    throw new ToolError(
      'co_change_pairs reads git history, so it needs the repository checkout: start the server with `repolens serve --root <path>` (or `--watch <path>`).',
    );
  }
  try {
    const commits = await commitFiles(
      runtime.root,
      input.since === undefined ? {} : { since: input.since },
    );
    const result = await getCoChangePairs(runtime.store, runtime.graph, {
      commits,
      ...(input.since === undefined ? {} : { since: input.since }),
      ...(input.path === undefined ? {} : { pathPrefix: input.path }),
      ...(input.language === undefined ? {} : { language: input.language }),
      ...(input.include_tests === undefined ? {} : { includeTests: input.include_tests }),
      ...(input.include_linked === undefined ? {} : { includeLinked: input.include_linked }),
      ...(input.min_together === undefined ? {} : { minTogether: input.min_together }),
      ...(input.min_coupling === undefined ? {} : { minCoupling: input.min_coupling }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
    return formatCoChangePairs(result);
  } catch (error) {
    if (error instanceof GitError) throw new ToolError(error.message);
    throw error;
  }
}

export interface FileExpertsToolInput {
  path?: string | undefined;
  since?: string | undefined;
  language?: string | undefined;
  include_tests?: boolean | undefined;
  limit?: number | undefined;
}

/** Who wrote and maintains an indexed file or directory, from git history. */
export async function fileExperts(runtime: Runtime, input: FileExpertsToolInput): Promise<string> {
  if (runtime.root === undefined) {
    throw new ToolError(
      'file_experts reads git history, so it needs the repository checkout: start the server with `repolens serve --root <path>` (or `--watch <path>`).',
    );
  }
  try {
    const commits = await authorCommits(
      runtime.root,
      input.since === undefined ? {} : { since: input.since },
    );
    const result = await getFileExperts(runtime.store, {
      commits,
      ...(input.since === undefined ? {} : { since: input.since }),
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(input.language === undefined ? {} : { language: input.language }),
      ...(input.include_tests === undefined ? {} : { includeTests: input.include_tests }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
    return formatFileExperts(result);
  } catch (error) {
    if (error instanceof GitError || error instanceof UnknownFileError) {
      throw new ToolError(error.message);
    }
    throw error;
  }
}

export interface ChangedSymbolsToolInput {
  ref?: string | undefined;
  path?: string | undefined;
  language?: string | undefined;
  includeTests?: boolean | undefined;
}

/** The symbols changed in the working tree (or since a branch point) and how many files call them. */
export async function changedSymbols(
  runtime: Runtime,
  input: ChangedSymbolsToolInput,
): Promise<string> {
  if (runtime.root === undefined) {
    throw new ToolError(
      'changed_symbols reads git history, so it needs the repository checkout: start the server with `repolens serve --root <path>` (or `--watch <path>`).',
    );
  }
  try {
    const diffs = await diffHunks(runtime.root, input.ref);
    const result = await getChangedSymbols(runtime.store, runtime.graph, {
      diffs,
      base: input.ref ?? 'HEAD',
      readFile: workingTreeReader(runtime.root),
      readBaseFile: baseFileReader(runtime.root, input.ref),
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(input.language === undefined ? {} : { language: input.language }),
      ...(input.includeTests === undefined ? {} : { includeTests: input.includeTests }),
    });
    return formatChangedSymbols(result);
  } catch (error) {
    if (error instanceof GitError) throw new ToolError(error.message);
    throw error;
  }
}

export interface ReviewSummaryToolInput {
  ref?: string | undefined;
  path?: string | undefined;
  language?: string | undefined;
  includeTests?: boolean | undefined;
  depth?: number | undefined;
  limit?: number | undefined;
}

/** One review page for a pending change: called symbols, files by importers and tests to run. */
export async function reviewSummary(
  runtime: Runtime,
  input: ReviewSummaryToolInput,
): Promise<string> {
  if (runtime.root === undefined) {
    throw new ToolError(
      'review_summary reads git history, so it needs the repository checkout: start the server with `repolens serve --root <path>` (or `--watch <path>`).',
    );
  }
  try {
    const diffs = await diffHunks(runtime.root, input.ref);
    const result = await getReviewSummary(runtime.store, runtime.graph, {
      diffs,
      base: input.ref ?? 'HEAD',
      readFile: workingTreeReader(runtime.root),
      readBaseFile: baseFileReader(runtime.root, input.ref),
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(input.language === undefined ? {} : { language: input.language }),
      ...(input.includeTests === undefined ? {} : { includeTests: input.includeTests }),
      ...(input.depth === undefined ? {} : { depth: input.depth }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
    return formatReviewSummary(result);
  } catch (error) {
    if (error instanceof GitError || error instanceof RangeError) {
      throw new ToolError(error.message);
    }
    throw error;
  }
}

export interface SimilarCodeToolInput {
  path: string;
  symbol?: string | undefined;
  scope?: string | undefined;
  language?: string | undefined;
  include_same_file?: boolean | undefined;
  limit?: number | undefined;
  min_score?: number | undefined;
}

/** Code elsewhere in the index that is close in meaning to a file or one of its symbols. */
export async function similarCode(runtime: Runtime, input: SimilarCodeToolInput): Promise<string> {
  try {
    const result = await findSimilarCode(runtime.store, {
      path: input.path,
      ...(input.symbol === undefined ? {} : { symbol: input.symbol }),
      ...(input.scope === undefined ? {} : { scope: input.scope }),
      ...(input.language === undefined ? {} : { language: input.language }),
      ...(input.include_same_file === undefined
        ? {}
        : { includeSameFile: input.include_same_file }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(input.min_score === undefined ? {} : { minScore: input.min_score }),
    });
    return formatSimilarCode(result);
  } catch (error) {
    if (error instanceof UnknownFileError || error instanceof UnknownSymbolError) {
      throw new ToolError(error.message);
    }
    throw error;
  }
}

export interface DuplicateCodeToolInput {
  path?: string | undefined;
  language?: string | undefined;
  include_tests?: boolean | undefined;
  min_score?: number | undefined;
  limit?: number | undefined;
}

/** Groups of near-duplicate chunks across the index, found from the stored vectors. */
export async function duplicateCode(
  runtime: Runtime,
  input: DuplicateCodeToolInput,
): Promise<string> {
  const result = await findDuplicateCode(runtime.store, {
    ...(input.path === undefined ? {} : { pathPrefix: input.path }),
    ...(input.language === undefined ? {} : { language: input.language }),
    ...(input.include_tests === undefined ? {} : { includeTests: input.include_tests }),
    ...(input.min_score === undefined ? {} : { minScore: input.min_score }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
  });
  return formatDuplicateCode(result);
}

export interface UntestedChangesToolInput {
  ref?: string | undefined;
  path?: string | undefined;
  language?: string | undefined;
  depth?: number | undefined;
  limit?: number | undefined;
}

/** The changed functions and methods that no test calls, and those tests call only by name. */
export async function untestedChanges(
  runtime: Runtime,
  input: UntestedChangesToolInput,
): Promise<string> {
  if (runtime.root === undefined) {
    throw new ToolError(
      'untested_changes reads git history, so it needs the repository checkout: start the server with `repolens serve --root <path>` (or `--watch <path>`).',
    );
  }
  try {
    const diffs = await diffHunks(runtime.root, input.ref);
    const result = await getUntestedChanges(runtime.store, runtime.graph, {
      diffs,
      base: input.ref ?? 'HEAD',
      readFile: workingTreeReader(runtime.root),
      readBaseFile: baseFileReader(runtime.root, input.ref),
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(input.language === undefined ? {} : { language: input.language }),
      ...(input.depth === undefined ? {} : { depth: input.depth }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
    return formatUntestedChanges(result);
  } catch (error) {
    if (error instanceof GitError || error instanceof RangeError) {
      throw new ToolError(error.message);
    }
    throw error;
  }
}

export interface FileBriefToolInput {
  path: string;
  depth?: number | undefined;
  limit?: number | undefined;
}

/** One file's symbols with how many files use each, its imports, its importers and the tests to run. */
export async function fileBrief(runtime: Runtime, input: FileBriefToolInput): Promise<string> {
  try {
    const brief = await getFileBrief(runtime.store, runtime.graph, {
      path: input.path,
      ...(input.depth === undefined ? {} : { depth: input.depth }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
    return formatFileBrief(brief);
  } catch (error) {
    if (error instanceof UnknownFileError || error instanceof RangeError) {
      throw new ToolError(error.message);
    }
    throw error;
  }
}

export interface TaskContextToolInput {
  query: string;
  path?: string | undefined;
  language?: string | undefined;
  mode?: SearchMode | undefined;
  files?: number | undefined;
  depth?: number | undefined;
  include_tests?: boolean | undefined;
}

/** Where to start for a task in plain words: matching files, how they import each other and the tests to run. */
export async function taskContext(runtime: Runtime, input: TaskContextToolInput): Promise<string> {
  try {
    const context = await getTaskContext(runtime.store, runtime.graph, runtime.embeddings, {
      query: input.query,
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(input.language === undefined ? {} : { language: input.language }),
      ...(input.mode === undefined ? {} : { mode: input.mode }),
      ...(input.files === undefined ? {} : { files: input.files }),
      ...(input.depth === undefined ? {} : { depth: input.depth }),
      ...(input.include_tests === undefined ? {} : { includeTests: input.include_tests }),
    });
    return formatTaskContext(context);
  } catch (error) {
    if (error instanceof RangeError) throw new ToolError(error.message);
    throw error;
  }
}
