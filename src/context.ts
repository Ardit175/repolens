import path from 'node:path';
import { DEFAULT_TESTS_DEPTH, isTestFile, MAX_TESTS_DEPTH } from './affected-tests.js';
import type { Chunk, SymbolKind } from './chunker/types.js';
import { getFileDependencies, normalisePath } from './deps.js';
import type { GraphEdge, GraphStore } from './graph/types.js';
import { describeOtherParts } from './hierarchy.js';
import type { Language } from './language.js';
import { compare, loadFileLinks, type FileLinks } from './map/links.js';
import { membersOfType } from './members.js';
import type { VectorStore } from './store/types.js';
import { checkRange, findSymbols, qualify, resolveDefinition, splitName } from './symbols.js';
import { createTypeIndex, TYPE_KINDS, type TypeIndex } from './type-index.js';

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

/**
 * A further place that belongs to the described symbol: another part of a C# partial type, another
 * declaration of a method in such a type, or more members of a type.
 */
export interface ContextPart {
  path: string;
  startLine: number;
  endLine: number;
  /** Absent for parts left out because one was asked for by path, and beyond MAX_PARTS_WITH_CODE. */
  content?: string;
}

export interface ContextCallee {
  name: string;
  /** File of the first call, set only when several parts of a partial type are described. */
  path?: string;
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
  /**
   * For a partial type its first part, or the one in the requested file. For a method written in
   * several parts of a partial type, its first declaration.
   */
  definition: ContextDefinition;
  /** Set only for a partial type with more than one part, and for a method of one with several. */
  otherParts?: ContextPart[];
  /**
   * Code of the described type that is written after its first method or nested type, by path and
   * line; code for at most MAX_PARTS_WITH_CODE of them.
   */
  members?: ContextPart[];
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
/** Parts of a partial type whose code is shown; the places of the others are listed. */
export const MAX_PARTS_WITH_CODE = 10;

const FIND_LIMIT = 1000;
const CALLEE_FIND_LIMIT = 50;
const CONTEXT_NOTE =
  'Calls are matched by name; name-only links may point at a different symbol with the same name.';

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

interface Subject {
  /** The symbols to describe: one, every part of a partial type, or every place of its method. */
  chunks: Chunk[];
  /** Other definitions with the same name in the same file. */
  overloads: number;
  /** Parts of the type that are only listed, because one part was asked for by path. */
  listedParts: Chunk[];
}

/** Every part of the partial type called `name`, or nothing when the name means anything else too. */
async function findPartialType(
  store: VectorStore,
  types: TypeIndex,
  query: { name: string; parent?: string },
): Promise<Subject | undefined> {
  const { chunks, idOf } = await types(query.name);
  const parts = chunks.filter((c) => query.parent === undefined || c.parent === query.parent);
  if (parts.length < 2 || new Set(parts.map(idOf)).size > 1) return undefined;
  const paths = new Set(parts.map((part) => part.path));
  const named = await findSymbols(store, query);
  if (named.some((chunk) => !paths.has(chunk.path))) return undefined;
  return { chunks: parts, overloads: named.length - parts.length, listedParts: [] };
}

/** The part of a type that a method is written in: the last one above it in its file. */
function partAround(parts: Chunk[], method: Chunk): Chunk | undefined {
  return parts
    .filter((part) => part.path === method.path && part.startLine <= method.startLine)
    .sort((a, b) => b.startLine - a.startLine)[0];
}

/**
 * Every place of a method that is written in several files of one partial type, such as a C#
 * partial method or overloads split over the parts. Nothing when the name means anything else too.
 */
async function findPartialMethod(
  store: VectorStore,
  types: TypeIndex,
  query: { name: string; parent?: string },
): Promise<Subject | undefined> {
  const methods = await findSymbols(store, query);
  if (new Set(methods.map((method) => method.path)).size < 2) return undefined;
  const owners = new Set<string>();
  for (const method of methods) {
    if (method.kind !== 'method' || method.parent === undefined) return undefined;
    const { chunks, idOf } = await types(method.parent);
    const part = partAround(chunks, method);
    if (part === undefined) return undefined;
    owners.add(idOf(part));
  }
  return owners.size === 1 ? { chunks: methods, overloads: 0, listedParts: [] } : undefined;
}

/**
 * Ties the name to one symbol. Without a path, a partial type is described with all its parts, and
 * a method of one with all its places.
 */
async function resolveSubject(
  store: VectorStore,
  graph: GraphStore,
  name: string,
  filePath: string | undefined,
): Promise<Subject> {
  const query = splitName(name);
  const types = createTypeIndex(store, graph);
  if (filePath === undefined) {
    const partial =
      (await findPartialType(store, types, query)) ??
      (await findPartialMethod(store, types, query));
    if (partial !== undefined) return partial;
  }
  const { chunk, overloads } = await resolveDefinition(store, query, filePath);
  if (!TYPE_KINDS.has(chunk.kind)) return { chunks: [chunk], overloads, listedParts: [] };
  const listedParts = (await types(chunk.name))
    .partsOf(chunk)
    .filter((part) => part.path !== chunk.path || part.startLine !== chunk.startLine);
  const partsInFile = listedParts.filter((part) => part.path === chunk.path).length;
  return { chunks: [chunk], overloads: overloads - partsInFile, listedParts };
}

/** The `members` chunks of the described types, and of no other part of them. */
async function loadMembers(store: VectorStore, chunks: Chunk[]): Promise<Chunk[]> {
  const members: Chunk[] = [];
  for (const type of chunks.filter((chunk) => TYPE_KINDS.has(chunk.kind))) {
    const named = await store.findChunks({ name: type.name, path: type.path, limit: FIND_LIMIT });
    members.push(...membersOfType(type, named));
  }
  return members;
}

function isWithin(edge: GraphEdge, chunk: Chunk): boolean {
  return edge.path === chunk.path && edge.line >= chunk.startLine && edge.line <= chunk.endLine;
}

async function describeCallees(
  store: VectorStore,
  links: FileLinks,
  /** The described symbols with the `members` chunks of the types among them. */
  code: Chunk[],
  severalParts: boolean,
): Promise<ContextCallee[]> {
  const files = new Set(code.map((chunk) => chunk.path));
  const edges = links.calls
    .filter((edge) => code.some((chunk) => isWithin(edge, chunk)))
    .sort((a, b) => compare(a.path, b.path) || a.line - b.line);
  const grouped = new Map<string, { path: string; line: number; calls: number }>();
  for (const edge of edges) {
    const known = grouped.get(edge.target);
    if (known === undefined)
      grouped.set(edge.target, { path: edge.path, line: edge.line, calls: 1 });
    else known.calls++;
  }
  const directImports = new Set(
    links.resolved.filter((entry) => files.has(entry.from)).map((entry) => entry.to),
  );

  const callees: ContextCallee[] = [];
  for (const [name, { path: file, line, calls }] of grouped) {
    const targets = (await findSymbols(store, { name }, CALLEE_FIND_LIMIT))
      .map(toTarget)
      .sort(compareTargets);
    const sameFile = targets.filter((target) => files.has(target.path));
    const imported = targets.filter((target) => directImports.has(target.path));
    let link: ContextCallee['link'] = 'unresolved';
    let chosen: ContextTarget[] = [];
    if (sameFile.length > 0) [link, chosen] = ['same-file', sameFile];
    else if (imported.length > 0) [link, chosen] = ['imported', imported];
    else if (targets.length > 0) [link, chosen] = ['name-only', targets];
    callees.push({
      name,
      ...(severalParts ? { path: file } : {}),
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
  chunks: Chunk[],
  importerDepths: Map<string, number>,
): ContextCaller[] {
  const files = new Set(chunks.map((chunk) => chunk.path));
  const callers: ContextCaller[] = [];
  for (const edge of edges) {
    if (isTestFile(edge.path)) continue;
    if (chunks.some((chunk) => isWithin(edge, chunk))) continue;
    const importDepth = importerDepths.get(edge.path);
    const link: ContextLink = files.has(edge.path)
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
  chunks: Chunk[],
  importerDepths: Map<string, number>,
): ContextTest[] {
  const files = new Set(chunks.map((chunk) => chunk.path));
  const calls = new Map<string, number>();
  for (const edge of edges) {
    if (!isTestFile(edge.path) || files.has(edge.path)) continue;
    calls.set(edge.path, (calls.get(edge.path) ?? 0) + 1);
  }
  const goPackage = (testPath: string) =>
    testPath.endsWith('.go') &&
    chunks.some((chunk) => path.posix.dirname(testPath) === path.posix.dirname(chunk.path));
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

/** Import levels from each importing file to the nearest of the described files. */
async function loadImporterDepths(
  store: VectorStore,
  graph: GraphStore,
  chunks: Chunk[],
  depth: number,
  links: FileLinks,
): Promise<Map<string, number>> {
  const depths = new Map<string, number>();
  for (const file of new Set(chunks.map((chunk) => chunk.path))) {
    const { importers } = await getFileDependencies(
      store,
      graph,
      { path: file, direction: 'importers', depth, perLevelLimit: Infinity },
      links,
    );
    for (const entry of importers) {
      depths.set(entry.path, Math.min(entry.depth, depths.get(entry.path) ?? Infinity));
    }
  }
  return depths;
}

function describePart(chunk: Chunk, withCode: boolean): ContextPart {
  const { path: file, startLine, endLine, content } = chunk;
  return { path: file, startLine, endLine, ...(withCode ? { content } : {}) };
}

/**
 * Gathers what an editor needs before changing one symbol: its code, what it calls, who calls it
 * and which tests call it. Calls are matched by name, so `name-only` links are guesses; a link is
 * stronger when the two files are the same or one imports the other. The parts of a C# partial type,
 * and a method written in several of them, are described as one symbol unless `path` picks one. A
 * type comes with its `members` chunks. The links are loaded once unless `input.links` is given.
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

  const { chunks, overloads, listedParts } = await resolveSubject(
    store,
    graph,
    name,
    requestedPath === '' ? undefined : requestedPath,
  );
  const chunk = chunks[0]!;
  const otherParts = [
    ...chunks.slice(1).map((part, i) => describePart(part, i + 1 < MAX_PARTS_WITH_CODE)),
    ...listedParts.map((part) => describePart(part, false)),
  ];
  const members = await loadMembers(store, chunks);
  const code = [...chunks, ...members];
  const links = input.links ?? (await loadFileLinks(store, graph));
  const importerDepths = await loadImporterDepths(store, graph, chunks, depth, links);

  const callees = await describeCallees(store, links, code, chunks.length > 1);
  const sameNameEdges = links.calls.filter((edge) => edge.target === chunk.name);
  const callers = describeCallers(sameNameEdges, code, importerDepths);
  const tests = describeTests(sameNameEdges, chunks, importerDepths);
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
    ...(otherParts.length === 0 ? {} : { otherParts }),
    ...(members.length === 0
      ? {}
      : { members: members.map((part, i) => describePart(part, i < MAX_PARTS_WITH_CODE)) }),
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
  const place = callee.path === undefined ? `line ${callee.line}` : `${callee.path}:${callee.line}`;
  const head = `  ${place}  ${callee.name}${times}  ${callee.link}`;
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

/** The code of each part under a header line, for the parts that come with code. */
function codeBlocks(parts: ContextPart[], label: string): string[] {
  return parts
    .filter((part) => part.content !== undefined)
    .flatMap((part) => [
      `${part.path}:${part.startLine}-${part.endLine}  ${label}`,
      '```',
      part.content!,
      '```',
    ]);
}

function withoutCode(parts: ContextPart[]): ContextPart[] {
  return parts.filter((part) => part.content === undefined);
}

/** `path:start-end` of the first parts, with the total when there are more. */
function listPlaces(parts: ContextPart[]): string {
  const listed = parts
    .slice(0, MAX_PARTS_WITH_CODE)
    .map((part) => `${part.path}:${part.startLine}-${part.endLine}`);
  const more = parts.length > listed.length ? `, ... (${parts.length} in total)` : '';
  return `${listed.join(', ')}${more}`;
}

/** The other parts of a partial type, or the other places of a method of one. */
function describeParts(otherParts: ContextPart[], kind: SymbolKind): string[] {
  const isMethod = kind === 'method';
  const label = isMethod ? 'also in this partial type' : 'another part of this partial type';
  const listed = withoutCode(otherParts);
  return [
    ...codeBlocks(otherParts, label),
    ...(isMethod && listed.length > 0
      ? [`Also in this partial type: ${listPlaces(listed)}`]
      : describeOtherParts({ otherParts: listed })),
  ];
}

/** The code of a type that follows its first method or nested type. */
function describeMembers(members: ContextPart[], type: string): string[] {
  const listed = withoutCode(members);
  return [
    ...codeBlocks(members, `more members of ${type}`),
    ...(listed.length > 0 ? [`More members of ${type} without code: ${listPlaces(listed)}`] : []),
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
    ...describeParts(context.otherParts ?? [], definition.kind),
    ...describeMembers(context.members ?? [], qualify(definition)),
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
