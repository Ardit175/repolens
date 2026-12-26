import path from 'node:path';
import { DEFAULT_TESTS_DEPTH, isTestFile, MAX_TESTS_DEPTH } from './affected-tests.js';
import type { Chunk, SymbolKind } from './chunker/types.js';
import { getFileDependencies, normalisePath } from './deps.js';
import type { GraphEdge, GraphStore } from './graph/types.js';
import type { Language } from './language.js';
import { compare, loadFileLinks, type FileLinks } from './map/links.js';
import type { VectorStore } from './store/types.js';

export interface SymbolContextInput {
  /** Symbol name, or `Parent.name` to pick a method of one class. */
  name: string;
  /** Only the definition in this file. Needed when the name is defined in several files. */
  path?: string;
  /** Import levels to follow from the symbol's file, 1..MAX_TESTS_DEPTH, default DEFAULT_TESTS_DEPTH. */
  depth?: number;
  /** Max entries in each list, 1..MAX_CONTEXT_LIMIT, default DEFAULT_CONTEXT_LIMIT. */
  limit?: number;
  /** Links loaded earlier; they are read from the index when left out. */
  links?: FileLinks;
}

export type ContextLink = 'same-file' | 'imported' | 'name-only';

export interface ContextDefinition {
  path: string;
  name: string;
  parent?: string;
  kind: SymbolKind;
  language: Language | 'unknown';
  startLine: number;
  endLine: number;
  content: string;
}

export interface ContextTarget {
  path: string;
  qualified: string;
  startLine: number;
  endLine: number;
}

export interface ContextCallee {
  name: string;
  /** Line of the first call inside the symbol. */
  line: number;
  /** Call sites inside the symbol. */
  calls: number;
  link: ContextLink | 'unresolved';
  /** The definitions the link points at, at most MAX_CALLEE_DEFINITIONS. */
  definitions: ContextTarget[];
  definitionCount: number;
}

export interface ContextCaller {
  path: string;
  line: number;
  from?: string;
  fromParent?: string;
  link: ContextLink;
  /** Import levels between the caller's file and the symbol's file, for `imported` callers. */
  importDepth?: number;
}

export interface ContextTest {
  path: string;
  calls: number;
  evidence: 'imported' | 'name-only';
}

export interface SymbolContext {
  definition: ContextDefinition;
  /** Other definitions with the same name in the same file. */
  overloads: number;
  callees: ContextCallee[];
  callers: ContextCaller[];
  tests: ContextTest[];
  /** Full sizes of the lists before they were cut to `limit`. */
  counts: { callees: number; callers: number; callerFiles: number; tests: number };
  truncated: boolean;
}

export const DEFAULT_CONTEXT_LIMIT = 20;
export const MAX_CONTEXT_LIMIT = 50;
export const MAX_CALLEE_DEFINITIONS = 3;

const FIND_LIMIT = 1000;
const CALLEE_FIND_LIMIT = 50;
const MAX_AMBIGUOUS_LISTED = 10;
const CONTEXT_NOTE =
  'Calls are matched by name; name-only links may point at a different symbol with the same name.';

/** Raised when no indexed symbol matches the name. */
export class SymbolNotFoundError extends Error {}

/** Raised when the name is defined in several files and no path was given. */
export class AmbiguousSymbolError extends Error {}

export function checkRange(name: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(`${name} must be an integer from 1 to ${max}`);
  }
}

export function qualify(chunk: { name: string; parent?: string | undefined }): string {
  return chunk.parent !== undefined ? `${chunk.parent}.${chunk.name}` : chunk.name;
}

export function splitName(name: string): { name: string; parent?: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return { name };
  return { name: name.slice(dot + 1), parent: name.slice(0, dot) };
}

export async function resolveDefinition(
  store: VectorStore,
  query: { name: string; parent?: string },
  filePath: string | undefined,
  /** Only symbols of these kinds count, for callers that need a type rather than any symbol. */
  kinds?: ReadonlySet<SymbolKind>,
): Promise<{ chunk: Chunk; overloads: number }> {
  const named = (
    await store.findChunks({
      name: query.name,
      ...(query.parent === undefined ? {} : { parent: query.parent }),
      ...(filePath === undefined ? {} : { path: filePath }),
      limit: FIND_LIMIT,
    })
  ).filter((chunk) => chunk.kind !== 'file');
  const found = kinds === undefined ? named : named.filter((chunk) => kinds.has(chunk.kind));
  const requested = query.parent === undefined ? query.name : `${query.parent}.${query.name}`;
  if (found.length === 0 && named.length > 0) {
    throw new SymbolNotFoundError(
      `Symbol "${requested}" is not a type; it is indexed as a ${named[0]!.kind}. Use search_code to find the right name.`,
    );
  }
  if (found.length === 0) {
    throw new SymbolNotFoundError(
      `Symbol "${requested}" is not indexed${filePath === undefined ? '' : ` in ${filePath}`}. Use search_code to find the right name.`,
    );
  }
  const files = new Set(found.map((chunk) => chunk.path));
  if (files.size > 1) {
    const sorted = [...found].sort((a, b) => compare(a.path, b.path) || a.startLine - b.startLine);
    const listed = sorted
      .slice(0, MAX_AMBIGUOUS_LISTED)
      .map((chunk) => `${chunk.path}:${chunk.startLine} ${qualify(chunk)}`)
      .join(', ');
    const more = sorted.length > MAX_AMBIGUOUS_LISTED ? ', ...' : '';
    throw new AmbiguousSymbolError(
      `Symbol "${requested}" is defined in ${files.size} files: ${listed}${more}. Pass path to pick one.`,
    );
  }
  const ordered = [...found].sort((a, b) => a.startLine - b.startLine);
  return { chunk: ordered[0]!, overloads: ordered.length - 1 };
}

function toTarget(chunk: Chunk): ContextTarget {
  return {
    path: chunk.path,
    qualified: qualify(chunk),
    startLine: chunk.startLine,
    endLine: chunk.endLine,
  };
}

function compareTargets(a: ContextTarget, b: ContextTarget): number {
  return compare(a.path, b.path) || a.startLine - b.startLine;
}

async function describeCallees(
  store: VectorStore,
  links: FileLinks,
  definition: Chunk,
): Promise<ContextCallee[]> {
  const edges = links.calls
    .filter(
      (edge) =>
        edge.path === definition.path &&
        edge.line >= definition.startLine &&
        edge.line <= definition.endLine,
    )
    .sort((a, b) => a.line - b.line);
  const grouped = new Map<string, { line: number; calls: number }>();
  for (const edge of edges) {
    const known = grouped.get(edge.target);
    if (known === undefined) grouped.set(edge.target, { line: edge.line, calls: 1 });
    else known.calls++;
  }
  const directImports = new Set(
    links.resolved.filter((entry) => entry.from === definition.path).map((entry) => entry.to),
  );

  const callees: ContextCallee[] = [];
  for (const [name, { line, calls }] of grouped) {
    const targets = (await store.findChunks({ name, limit: CALLEE_FIND_LIMIT }))
      .filter((chunk) => chunk.kind !== 'file')
      .map(toTarget)
      .sort(compareTargets);
    const sameFile = targets.filter((target) => target.path === definition.path);
    const imported = targets.filter((target) => directImports.has(target.path));
    let link: ContextCallee['link'] = 'unresolved';
    let chosen: ContextTarget[] = [];
    if (sameFile.length > 0) [link, chosen] = ['same-file', sameFile];
    else if (imported.length > 0) [link, chosen] = ['imported', imported];
    else if (targets.length > 0) [link, chosen] = ['name-only', targets];
    callees.push({
      name,
      line,
      calls,
      link,
      definitions: chosen.slice(0, MAX_CALLEE_DEFINITIONS),
      definitionCount: chosen.length,
    });
  }
  return callees;
}

function linkRank(link: ContextLink): number {
  return link === 'same-file' ? 0 : link === 'imported' ? 1 : 2;
}

function describeCallers(
  edges: GraphEdge[],
  definition: Chunk,
  importerDepths: Map<string, number>,
): ContextCaller[] {
  const callers: ContextCaller[] = [];
  for (const edge of edges) {
    if (isTestFile(edge.path)) continue;
    const inside =
      edge.path === definition.path &&
      edge.line >= definition.startLine &&
      edge.line <= definition.endLine;
    if (inside) continue;
    const importDepth = importerDepths.get(edge.path);
    const link: ContextLink =
      edge.path === definition.path
        ? 'same-file'
        : importDepth !== undefined
          ? 'imported'
          : 'name-only';
    callers.push({
      path: edge.path,
      line: edge.line,
      ...(edge.from === undefined ? {} : { from: edge.from }),
      ...(edge.fromParent === undefined ? {} : { fromParent: edge.fromParent }),
      link,
      ...(link === 'imported' ? { importDepth: importDepth! } : {}),
    });
  }
  return callers.sort(
    (a, b) =>
      linkRank(a.link) - linkRank(b.link) ||
      (a.importDepth ?? 0) - (b.importDepth ?? 0) ||
      compare(a.path, b.path) ||
      a.line - b.line,
  );
}

function describeTests(
  edges: GraphEdge[],
  definition: Chunk,
  importerDepths: Map<string, number>,
): ContextTest[] {
  const calls = new Map<string, number>();
  for (const edge of edges) {
    if (!isTestFile(edge.path) || edge.path === definition.path) continue;
    calls.set(edge.path, (calls.get(edge.path) ?? 0) + 1);
  }
  const goPackage = (testPath: string) =>
    definition.path.endsWith('.go') &&
    path.posix.dirname(testPath) === path.posix.dirname(definition.path);
  const tests: ContextTest[] = [...calls].map(([testPath, count]) => ({
    path: testPath,
    calls: count,
    evidence: importerDepths.has(testPath) || goPackage(testPath) ? 'imported' : 'name-only',
  }));
  return tests.sort(
    (a, b) =>
      (a.evidence === 'imported' ? 0 : 1) - (b.evidence === 'imported' ? 0 : 1) ||
      compare(a.path, b.path),
  );
}

/**
 * Gathers what an editor needs before changing one symbol: its code, what it calls, who calls it
 * and which tests call it. Calls are matched by name, so `name-only` links are guesses; a link is
 * stronger when the two files are the same or one imports the other. The links are loaded once
 * unless `input.links` is given.
 */
export async function getSymbolContext(
  store: VectorStore,
  graph: GraphStore,
  input: SymbolContextInput,
): Promise<SymbolContext> {
  const name = input.name.trim();
  if (name === '') throw new RangeError('name must not be empty');
  const depth = input.depth ?? DEFAULT_TESTS_DEPTH;
  const limit = input.limit ?? DEFAULT_CONTEXT_LIMIT;
  checkRange('depth', depth, MAX_TESTS_DEPTH);
  checkRange('limit', limit, MAX_CONTEXT_LIMIT);
  const requestedPath = input.path === undefined ? '' : normalisePath(input.path);

  const { chunk, overloads } = await resolveDefinition(
    store,
    splitName(name),
    requestedPath === '' ? undefined : requestedPath,
  );
  const links = input.links ?? (await loadFileLinks(store, graph));
  const importers = await getFileDependencies(
    store,
    graph,
    { path: chunk.path, direction: 'importers', depth, perLevelLimit: Infinity },
    links,
  );
  const importerDepths = new Map(importers.importers.map((entry) => [entry.path, entry.depth]));

  const callees = await describeCallees(store, links, chunk);
  const sameNameEdges = links.calls.filter((edge) => edge.target === chunk.name);
  const callers = describeCallers(sameNameEdges, chunk, importerDepths);
  const tests = describeTests(sameNameEdges, chunk, importerDepths);
  const callerFiles = new Set(callers.map((caller) => caller.path)).size;

  return {
    definition: {
      path: chunk.path,
      name: chunk.name,
      ...(chunk.parent === undefined ? {} : { parent: chunk.parent }),
      kind: chunk.kind,
      language: chunk.language,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      content: chunk.content,
    },
    overloads,
    callees: callees.slice(0, limit),
    callers: callers.slice(0, limit),
    tests: tests.slice(0, limit),
    counts: {
      callees: callees.length,
      callers: callers.length,
      callerFiles,
      tests: tests.length,
    },
    truncated: callees.length > limit || callers.length > limit || tests.length > limit,
  };
}

function describeCallee(callee: ContextCallee): string {
  const times = callee.calls > 1 ? ` (${callee.calls} calls)` : '';
  const head = `  line ${callee.line}  ${callee.name}${times}  ${callee.link}`;
  if (callee.definitions.length === 0) return head;
  const listed = callee.definitions
    .map((target) => `${target.path}:${target.startLine}-${target.endLine} ${target.qualified}`)
    .join(', ');
  const more = callee.definitionCount - callee.definitions.length;
  return `${head}  ${listed}${more > 0 ? ` and ${more} more` : ''}`;
}

function describeCaller(caller: ContextCaller): string {
  const from =
    caller.from === undefined
      ? ''
      : `  in ${caller.fromParent === undefined ? '' : `${caller.fromParent}.`}${caller.from}`;
  const link =
    caller.importDepth === undefined ? caller.link : `${caller.link} (depth ${caller.importDepth})`;
  return `  ${caller.path}:${caller.line}${from}  ${link}`;
}

function describeTest(test: ContextTest): string {
  return `  ${test.path}  ${test.calls} ${test.calls === 1 ? 'call' : 'calls'}  ${test.evidence}`;
}

function plural(count: number, singular: string): string {
  return `${count} ${count === 1 ? singular : `${singular}s`}`;
}

function section(title: string, rows: string[], total: number): string[] {
  return [
    title,
    ...(rows.length === 0 ? ['  (none)'] : rows),
    ...(rows.length < total ? ['  ... more, raise limit'] : []),
  ];
}

/** Renders a symbol context as text for the terminal and for MCP clients. */
export function formatSymbolContext(context: SymbolContext): string {
  const { definition, counts } = context;
  const overloads =
    context.overloads > 0
      ? `, ${context.overloads} ${context.overloads === 1 ? 'overload' : 'overloads'} in this file`
      : '';
  return [
    `${definition.path}:${definition.startLine}-${definition.endLine}  ${qualify(definition)} ` +
      `(${definition.kind}, ${definition.language})${overloads}`,
    '```',
    definition.content,
    '```',
    ...section(`Calls (${counts.callees}):`, context.callees.map(describeCallee), counts.callees),
    ...section(
      `Called from (${plural(counts.callers, 'call site')} in ${plural(counts.callerFiles, 'file')}):`,
      context.callers.map(describeCaller),
      counts.callers,
    ),
    ...section(`Tests (${counts.tests}):`, context.tests.map(describeTest), counts.tests),
    CONTEXT_NOTE,
  ].join('\n');
}
