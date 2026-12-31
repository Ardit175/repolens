import type { Chunk, SymbolKind } from './chunker/types.js';
import { checkRange, qualify } from './symbols.js';
import { normalisePath } from './deps.js';
import type { GraphEdge, GraphStore } from './graph/types.js';
import type { Language } from './language.js';
import { compare, EDGE_LIMIT, loadFileLinks, type FileLinks } from './map/links.js';
import type { VectorStore } from './store/types.js';
import { createTypeIndex, resolveType, type TypeIndex, type TypeRef } from './type-index.js';

export type HierarchyDirection = 'supertypes' | 'subtypes' | 'both';

/** How a type name written in one file was tied to its definition. */
export type HierarchyLink = 'same-file' | 'imported' | 'name-only' | 'external';

export interface TypeHierarchyInput {
  /** Type name, or `Parent.name` to pick a nested type. */
  name: string;
  /** Only the definition in this file. Needed when the name is defined in several files. */
  path?: string;
  /** Which side to list, default both. */
  direction?: HierarchyDirection;
  /** Inheritance levels to follow, 1..MAX_HIERARCHY_DEPTH, default DEFAULT_HIERARCHY_DEPTH. */
  depth?: number;
  /** Max entries per direction, 1..MAX_HIERARCHY_LIMIT, default DEFAULT_HIERARCHY_LIMIT. */
  limit?: number;
  /** Links loaded earlier; they are read from the index when left out. */
  links?: FileLinks;
}

export interface HierarchyType {
  path: string;
  name: string;
  parent?: string;
  kind: SymbolKind;
  language: Language | 'unknown';
  startLine: number;
  endLine: number;
  /** The other parts of a C# partial type, absent for every other type. */
  otherParts?: { path: string; startLine: number; endLine: number }[];
}

export interface HierarchyEntry {
  name: string;
  parent?: string;
  /** Kind and place of the definition; absent when the type has no indexed chunk. */
  kind?: SymbolKind;
  path?: string;
  startLine?: number;
  endLine?: number;
  /** Inheritance steps from the start type, 1 for direct relatives. */
  depth: number;
  link: HierarchyLink;
  /** The type this one was reached from, absent at depth 1. */
  via?: string;
  /** Where the relation is written. */
  at: { path: string; line: number };
}

export interface TypeHierarchy {
  type: HierarchyType;
  direction: HierarchyDirection;
  depth: number;
  supertypes: HierarchyEntry[];
  subtypes: HierarchyEntry[];
  /** Full sizes of the lists before they were cut to `limit`. */
  counts: { supertypes: number; subtypes: number };
  truncated: boolean;
  /** False when the graph has no inherit edges at all, so empty lists mean nothing. */
  inheritanceIndexed: boolean;
}

export const DEFAULT_HIERARCHY_DEPTH = 3;
export const MAX_HIERARCHY_DEPTH = 10;
export const DEFAULT_HIERARCHY_LIMIT = 50;
export const MAX_HIERARCHY_LIMIT = 200;

/** Import levels searched for a type name, enough to pass through barrel re-exports. */
const IMPORT_LEVELS = 3;
const MAX_PARTS_LISTED = 10;
const LINK_RANK: Record<HierarchyLink, number> = {
  'same-file': 0,
  imported: 1,
  'name-only': 2,
  external: 3,
};

interface Resolution {
  link: HierarchyLink;
  definitions: Chunk[];
}

interface ResolveOptions {
  /** A definition the name cannot mean. */
  except?: TypeRef | undefined;
  /** The import the name came through under another name; other imports are not searched. */
  module?: string | undefined;
}

export type Resolve = (
  typeName: string,
  fromPath: string,
  options?: ResolveOptions,
) => Promise<Resolution>;

/** One relative found by a single step, before duplicates are dropped. */
interface Step {
  key: string;
  entry: HierarchyEntry;
  /** The definition to walk on from, absent for types without a chunk. */
  chunk?: Chunk;
}

type Expand = (type: TypeRef) => Promise<Step[]>;

interface Lookup {
  types: TypeIndex;
  resolve: Resolve;
}

const importKey = (path: string, module: string) => `${path}\n${module}`;

/** Files each file imports directly, by file and by file and module specifier. */
function importsByFile(links: FileLinks): Map<string, Set<string>> {
  const imports = new Map<string, Set<string>>();
  for (const { from, to, edge } of links.resolved) {
    for (const key of [from, importKey(from, edge.module ?? '')]) {
      const known = imports.get(key);
      if (known) known.add(to);
      else imports.set(key, new Set([to]));
    }
  }
  return imports;
}

/** Keeps the first chunk of each type, so the parts of a partial type count once. */
function firstPerId(chunks: Chunk[], idOf: (chunk: Chunk) => string): Chunk[] {
  const first = new Map<string, Chunk>();
  for (const chunk of chunks) if (!first.has(idOf(chunk))) first.set(idOf(chunk), chunk);
  return [...first.values()];
}

/**
 * The one place a type name is tied to definitions, for both ends of every edge. A definition in
 * the same file wins, then the nearest one reached through imports, then every other one by name.
 * A renamed import never means a type of the same file, and only its own module is followed, since
 * a file often renames an import exactly because it has another type with that name. A partial type
 * is one definition, shown by the part in the same file if there is one, else by its first part.
 */
function createResolver(typesNamed: TypeIndex, links: FileLinks): Resolve {
  const imports = importsByFile(links);
  return async (typeName, fromPath, { except, module } = {}) => {
    const { chunks, idOf } = await typesNamed(typeName);
    const excluded = except === undefined ? undefined : idOf(except);
    const types = chunks.filter(
      (chunk) => idOf(chunk) !== excluded && (module === undefined || chunk.path !== fromPath),
    );
    const onePerType = (found: Chunk[]) => firstPerId(found, idOf);
    if (types.length === 0) return { link: 'external', definitions: [] };
    const local = types.filter((chunk) => chunk.path === fromPath);
    if (local.length > 0) return { link: 'same-file', definitions: onePerType(local) };
    const seen = new Set([fromPath]);
    let frontier = [module === undefined ? fromPath : importKey(fromPath, module)];
    for (let level = 1; level <= IMPORT_LEVELS && frontier.length > 0; level++) {
      const next: string[] = [];
      for (const file of frontier) {
        for (const target of imports.get(file) ?? []) {
          if (seen.has(target)) continue;
          seen.add(target);
          next.push(target);
        }
      }
      const reached = new Set(next);
      const imported = types.filter((chunk) => reached.has(chunk.path));
      if (imported.length > 0) return { link: 'imported', definitions: onePerType(imported) };
      frontier = next;
    }
    return { link: 'name-only', definitions: onePerType(types) };
  };
}

/** Picks between same-named types of one file by the type that encloses the edge's subtype. */
function narrowByParent(resolution: Resolution, edge: GraphEdge): Chunk[] {
  if (resolution.link !== 'same-file') return resolution.definitions;
  const matching = resolution.definitions.filter((chunk) => chunk.parent === edge.fromParent);
  return matching.length > 0 ? matching : resolution.definitions;
}

function definitionStep(key: string, chunk: Chunk, link: HierarchyLink, edge: GraphEdge): Step {
  return {
    key,
    chunk,
    entry: {
      name: chunk.name,
      ...(chunk.parent === undefined ? {} : { parent: chunk.parent }),
      kind: chunk.kind,
      path: chunk.path,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      depth: 0,
      link,
      at: { path: edge.path, line: edge.line },
    },
  };
}

function groupBy(edges: GraphEdge[], key: (edge: GraphEdge) => string | undefined) {
  const groups = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    const name = key(edge);
    if (name === undefined) continue;
    const group = groups.get(name);
    if (group) group.push(edge);
    else groups.set(name, [edge]);
  }
  return groups;
}

/** Base types of `type`: the edges it is the subtype of, each target resolved to its definitions. */
async function supertypeSteps(
  { types, resolve }: Lookup,
  edges: GraphEdge[],
  type: TypeRef,
): Promise<Step[]> {
  const steps: Step[] = [];
  const { idOf } = await types(type.name);
  for (const edge of edges) {
    const subtype = narrowByParent(await resolve(type.name, edge.path), edge);
    if (!subtype.some((chunk) => idOf(chunk) === idOf(type))) continue;
    // A type never extends itself, so `class Error extends lib.Error` looks past its own chunk.
    const base = await resolve(edge.target, edge.path, {
      except: type,
      module: edge.module,
    });
    if (base.definitions.length === 0) {
      steps.push({
        key: `external:${edge.target}`,
        entry: {
          name: edge.target,
          depth: 0,
          link: 'external',
          at: { path: edge.path, line: edge.line },
        },
      });
    }
    const bases = await types(edge.target);
    for (const chunk of base.definitions) {
      steps.push(definitionStep(bases.idOf(chunk), chunk, base.link, edge));
    }
  }
  return steps;
}

/** Types that extend or implement `type`: edges whose base name resolves to it from where they are. */
async function subtypeSteps(
  { types, resolve }: Lookup,
  edges: GraphEdge[],
  type: TypeRef,
): Promise<Step[]> {
  const steps: Step[] = [];
  const { idOf } = await types(type.name);
  const wanted = idOf(type);
  const linkTo = async (edge: GraphEdge, subtype?: Chunk): Promise<HierarchyLink | undefined> => {
    const base = await resolve(edge.target, edge.path, {
      except: subtype,
      module: edge.module,
    });
    // A removed type has no definition left, so its subtypes are the ones whose base is now missing.
    if (type.base === true) return base.definitions.length === 0 ? 'name-only' : undefined;
    return base.definitions.some((chunk) => idOf(chunk) === wanted) ? base.link : undefined;
  };
  for (const edge of edges) {
    if (edge.from === undefined) continue;
    const subtypes = narrowByParent(await resolve(edge.from, edge.path), edge);
    for (const chunk of subtypes) {
      const link = await linkTo(edge, chunk);
      if (link === undefined) continue;
      const key = (await types(edge.from)).idOf(chunk);
      steps.push(definitionStep(key, chunk, link, edge));
    }
    if (subtypes.length > 0) continue;
    const link = await linkTo(edge);
    if (link === undefined) continue;
    const parent = edge.fromParent === undefined ? {} : { parent: edge.fromParent };
    steps.push({
      key: `leaf:${edge.path}:${qualify({ name: edge.from, ...parent })}`,
      entry: {
        name: edge.from,
        ...parent,
        depth: 0,
        link,
        at: { path: edge.path, line: edge.line },
      },
    });
  }
  return steps;
}

function compareEntries(a: HierarchyEntry, b: HierarchyEntry): number {
  return (
    a.depth - b.depth ||
    LINK_RANK[a.link] - LINK_RANK[b.link] ||
    compare(a.path ?? a.at.path, b.path ?? b.at.path) ||
    (a.startLine ?? a.at.line) - (b.startLine ?? b.at.line) ||
    compare(qualify(a), qualify(b)) ||
    compare(a.via ?? '', b.via ?? '') ||
    compare(a.at.path, b.at.path) ||
    a.at.line - b.at.line
  );
}

/**
 * Breadth first over one direction, by definition rather than name. Each type is listed once, at
 * its smallest depth and by its strongest link, which also ends cycles.
 */
async function walk(
  types: TypeIndex,
  start: TypeRef,
  maxDepth: number,
  expand: Expand,
): Promise<HierarchyEntry[]> {
  const entries: HierarchyEntry[] = [];
  const seen = new Set([(await types(start.name)).idOf(start)]);
  let frontier = [start];
  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
    const level: Step[] = [];
    for (const type of frontier) {
      for (const step of await expand(type)) {
        const via = depth === 1 ? {} : { via: qualify(type) };
        level.push({ ...step, entry: { ...step.entry, depth, ...via } });
      }
    }
    frontier = [];
    for (const step of level.sort((a, b) => compareEntries(a.entry, b.entry))) {
      if (seen.has(step.key)) continue;
      seen.add(step.key);
      entries.push(step.entry);
      if (step.chunk !== undefined) frontier.push(step.chunk);
    }
  }
  return entries;
}

/** The inheritance side of the graph, read once and walked from any type. */
export interface TypeRelations {
  /** False when the graph has no inherit edges at all, so empty lists mean nothing. */
  indexed: boolean;
  supertypes(type: TypeRef, depth: number): Promise<HierarchyEntry[]>;
  subtypes(type: TypeRef, depth: number): Promise<HierarchyEntry[]>;
}

/** Reads all inherit edges, for callers that follow them more than one level or both ways. */
export async function loadTypeRelations(
  store: VectorStore,
  graph: GraphStore,
  links?: FileLinks,
  types: TypeIndex = createTypeIndex(store, graph),
): Promise<TypeRelations> {
  const edges = await graph.findEdges({ kind: 'inherit', limit: EDGE_LIMIT });
  if (edges.length === 0) {
    return {
      indexed: false,
      supertypes: () => Promise.resolve([]),
      subtypes: () => Promise.resolve([]),
    };
  }
  const resolve = createResolver(types, links ?? (await loadFileLinks(store, graph)));
  const lookup = { types, resolve };
  const byFrom = groupBy(edges, (edge) => edge.from);
  const byTarget = groupBy(edges, (edge) => edge.target);
  return {
    indexed: true,
    supertypes: (type, depth) =>
      walk(types, type, depth, (t) => supertypeSteps(lookup, byFrom.get(t.name) ?? [], t)),
    subtypes: (type, depth) =>
      walk(types, type, depth, (t) => subtypeSteps(lookup, byTarget.get(t.name) ?? [], t)),
  };
}

/** Finds subtypes by reading only the edges that name a visited type. */
export interface SubtypeFinder {
  types: TypeIndex;
  resolve: Resolve;
  subtypes(type: TypeRef, depth: number): Promise<HierarchyEntry[]>;
}

/**
 * For callers that start from the types of a changed file: most of those have no subtypes, so it is
 * cheaper to ask for the edges of each one than to read all inherit edges.
 */
export function createSubtypeFinder(
  store: VectorStore,
  graph: GraphStore,
  links: FileLinks,
): SubtypeFinder {
  const types = createTypeIndex(store, graph);
  const resolve = createResolver(types, links);
  const cache = new Map<string, Promise<GraphEdge[]>>();
  const edgesTo = (target: string): Promise<GraphEdge[]> => {
    const known =
      cache.get(target) ?? graph.findEdges({ kind: 'inherit', target, limit: EDGE_LIMIT });
    cache.set(target, known);
    return known;
  };
  return {
    types,
    resolve,
    async subtypes(type, depth) {
      if ((await edgesTo(type.name)).length === 0) return [];
      return walk(types, type, depth, async (t) =>
        subtypeSteps({ types, resolve }, await edgesTo(t.name), t),
      );
    },
  };
}

/** Describes a type by one of its chunks, with the places of its other parts if it is partial. */
export async function describeType(types: TypeIndex, chunk: Chunk): Promise<HierarchyType> {
  const { path, name, parent, kind, language, startLine, endLine } = chunk;
  const otherParts = (await types(name))
    .partsOf(chunk)
    .filter((part) => part.path !== path || part.startLine !== startLine)
    .map((part) => ({ path: part.path, startLine: part.startLine, endLine: part.endLine }));
  return {
    path,
    name,
    ...(parent === undefined ? {} : { parent }),
    kind,
    language,
    startLine,
    endLine,
    ...(otherParts.length === 0 ? {} : { otherParts }),
  };
}

/**
 * Answers what a type extends or implements and what extends or implements it, from the inherit
 * edges of the graph. Edges name types only, so each end is tied to a definition through the file
 * it is written in and that file's imports. All inherit edges are read once.
 */
export async function getTypeHierarchy(
  store: VectorStore,
  graph: GraphStore,
  input: TypeHierarchyInput,
): Promise<TypeHierarchy> {
  const name = input.name.trim();
  if (name === '') throw new RangeError('name must not be empty');
  const direction = input.direction ?? 'both';
  const depth = input.depth ?? DEFAULT_HIERARCHY_DEPTH;
  const limit = input.limit ?? DEFAULT_HIERARCHY_LIMIT;
  checkRange('depth', depth, MAX_HIERARCHY_DEPTH);
  checkRange('limit', limit, MAX_HIERARCHY_LIMIT);
  const requestedPath = input.path === undefined ? '' : normalisePath(input.path);

  const types = createTypeIndex(store, graph);
  const chunk = await resolveType(store, types, name, requestedPath || undefined);
  const relations = await loadTypeRelations(store, graph, input.links, types);
  const supertypes = direction === 'subtypes' ? [] : await relations.supertypes(chunk, depth);
  const subtypes = direction === 'supertypes' ? [] : await relations.subtypes(chunk, depth);

  return {
    type: await describeType(types, chunk),
    direction,
    depth,
    supertypes: supertypes.slice(0, limit),
    subtypes: subtypes.slice(0, limit),
    counts: { supertypes: supertypes.length, subtypes: subtypes.length },
    truncated: supertypes.length > limit || subtypes.length > limit,
    inheritanceIndexed: relations.indexed,
  };
}

const HIERARCHY_NOTE =
  'Types are matched by name, so name-only links may be another type with that name.';
export const NO_INHERITANCE_NOTE =
  'The index has no inheritance data, so relatives of this type cannot be listed. If it was built by an older version, run `repolens index` again.';

/** The line that lists the other parts of a partial type; nothing for every other type. */
export function describeOtherParts({
  otherParts = [],
}: Pick<HierarchyType, 'otherParts'>): string[] {
  if (otherParts.length === 0) return [];
  const listed = otherParts
    .slice(0, MAX_PARTS_LISTED)
    .map((part) => `${part.path}:${part.startLine}-${part.endLine}`);
  const more = otherParts.length > listed.length ? `, ... (${otherParts.length} in total)` : '';
  return [`Other parts of this partial type: ${listed.join(', ')}${more}`];
}

function describeEntry(entry: HierarchyEntry): string {
  const kind = entry.kind === undefined ? '' : ` (${entry.kind})`;
  const place =
    entry.path === undefined ? '' : `  ${entry.path}:${entry.startLine}-${entry.endLine}`;
  const via = entry.via === undefined ? '' : `  (depth ${entry.depth} via ${entry.via})`;
  return `  ${qualify(entry)}${kind}${place}  ${entry.link}  at ${entry.at.path}:${entry.at.line}${via}`;
}

function section(title: string, entries: HierarchyEntry[], total: number): string[] {
  return [
    `${title} (${total}):`,
    ...(entries.length === 0 ? ['  (none)'] : entries.map(describeEntry)),
    ...(entries.length < total ? ['  ... more, raise limit'] : []),
  ];
}

/** Renders a type hierarchy as text for the terminal and for MCP clients. */
export function formatTypeHierarchy(result: TypeHierarchy): string {
  const { type, counts, direction } = result;
  const head = `${type.path}:${type.startLine}-${type.endLine}  ${qualify(type)} (${type.kind}, ${type.language})`;
  const parts = describeOtherParts(type);
  if (!result.inheritanceIndexed) return [head, ...parts, NO_INHERITANCE_NOTE].join('\n');
  return [
    head,
    ...parts,
    ...(direction === 'subtypes'
      ? []
      : section('Supertypes', result.supertypes, counts.supertypes)),
    ...(direction === 'supertypes' ? [] : section('Subtypes', result.subtypes, counts.subtypes)),
    HIERARCHY_NOTE,
  ].join('\n');
}
