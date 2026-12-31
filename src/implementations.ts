import { checkRange, qualify, splitName, SymbolNotFoundError } from './symbols.js';
import { normalisePath } from './deps.js';
import type { GraphStore } from './graph/types.js';
import {
  describeOtherParts,
  describeType,
  loadTypeRelations,
  MAX_HIERARCHY_DEPTH,
  NO_INHERITANCE_NOTE,
  type HierarchyEntry,
  type HierarchyLink,
  type HierarchyType,
} from './hierarchy.js';
import { loadFileLinks, type FileLinks } from './map/links.js';
import { createMethodFinder, siteKey, type MethodSite } from './method-finder.js';
import type { VectorStore } from './store/types.js';
import { createTypeIndex, resolveType, type TypeRef } from './type-index.js';

export interface MethodImplementationsInput {
  /** `Type.method`; the type part may itself be `Outer.Inner`. */
  name: string;
  /** Only the type defined in this file. */
  path?: string;
  /** Inheritance levels to follow, 1..MAX_HIERARCHY_DEPTH, default DEFAULT_IMPLEMENTATIONS_DEPTH. */
  depth?: number;
  /** Max entries per list, 1..MAX_IMPLEMENTATIONS_LIMIT, default DEFAULT_IMPLEMENTATIONS_LIMIT. */
  limit?: number;
  /** Links loaded earlier; they are read from the index when left out. */
  links?: FileLinks;
}

export interface MethodEntry extends MethodSite {
  /** Qualified name of the type that has the method. */
  type: string;
  /** Inheritance steps from the named type, 1 for direct relatives. */
  depth: number;
  link: HierarchyLink;
  /** The type this one was reached from, absent at depth 1. */
  via?: string;
}

export interface SubtypeWithoutMethod {
  name: string;
  parent?: string;
  path: string;
  startLine: number;
  endLine: number;
  depth: number;
}

export interface MethodImplementations {
  method: string;
  type: HierarchyType;
  /** The named type's own definitions, several for overloads, empty when only relatives have it. */
  definitions: MethodSite[];
  depth: number;
  overrides: MethodEntry[];
  implementations: MethodEntry[];
  /** Subtypes that inherit the method or do not implement it. */
  without: SubtypeWithoutMethod[];
  /** Full sizes of the lists before they were cut to `limit`. */
  counts: { overrides: number; implementations: number; without: number };
  truncated: boolean;
  /** False when the graph has no inherit edges at all, so empty lists mean nothing. */
  inheritanceIndexed: boolean;
}

export const DEFAULT_IMPLEMENTATIONS_DEPTH = MAX_HIERARCHY_DEPTH;
export const DEFAULT_IMPLEMENTATIONS_LIMIT = 50;
export const MAX_IMPLEMENTATIONS_LIMIT = 200;

/** A relative that has a definition; the others are library types or types without a chunk. */
type Relative = HierarchyEntry & { path: string; startLine: number; endLine: number };

function isDefined(entry: HierarchyEntry): entry is Relative {
  return entry.path !== undefined && entry.startLine !== undefined && entry.endLine !== undefined;
}

/**
 * The methods of one side of the hierarchy and the types on it that have none. The entries come
 * ordered by depth and link strength, so keeping the first of a method keeps its best one.
 */
async function collect(
  entries: HierarchyEntry[],
  find: (type: TypeRef) => Promise<MethodSite[]>,
  own: MethodSite[],
) {
  const seen = new Set(own.map(siteKey));
  const methods: MethodEntry[] = [];
  const without = new Map<string, SubtypeWithoutMethod>();
  for (const entry of entries.filter(isDefined)) {
    const { name, parent, path, startLine, endLine, depth, link, via } = entry;
    const sites = await find(entry);
    if (sites.length === 0) {
      const key = `${path}:${qualify(entry)}`;
      if (!without.has(key)) {
        const outer = parent === undefined ? {} : { parent };
        without.set(key, { name, ...outer, path, startLine, endLine, depth });
      }
      continue;
    }
    for (const site of sites) {
      if (seen.has(siteKey(site))) continue;
      seen.add(siteKey(site));
      const reached = via === undefined ? {} : { via };
      methods.push({ type: qualify(entry), ...site, depth, link, ...reached });
    }
  }
  return { methods, without: [...without.values()] };
}

function notFound(method: string, type: string, indexed: boolean): SymbolNotFoundError {
  const where = indexed
    ? `in ${type}, its supertypes or its subtypes`
    : `in ${type}, and the index has no inheritance data to look further (run \`repolens index\` again if an older version built it)`;
  return new SymbolNotFoundError(
    `Method "${method}" was not found ${where}. Check the method name with symbol_outline or search_code.`,
  );
}

function parseName(input: string): { type: string; method: string } {
  const name = input.trim();
  if (name === '') throw new RangeError('name must not be empty');
  const { name: method, parent } = splitName(name);
  if (parent === undefined) {
    throw new RangeError('name must be "Type.method", e.g. "Shape.area"');
  }
  return { type: parent, method };
}

/**
 * Answers which methods implement or override a method of a type, and which base methods it
 * overrides, by looking the method up in every relative of the type.
 */
export async function getMethodImplementations(
  store: VectorStore,
  graph: GraphStore,
  input: MethodImplementationsInput,
): Promise<MethodImplementations> {
  const wanted = parseName(input.name);
  const depth = input.depth ?? DEFAULT_IMPLEMENTATIONS_DEPTH;
  const limit = input.limit ?? DEFAULT_IMPLEMENTATIONS_LIMIT;
  checkRange('depth', depth, MAX_HIERARCHY_DEPTH);
  checkRange('limit', limit, MAX_IMPLEMENTATIONS_LIMIT);
  const requestedPath = input.path === undefined ? '' : normalisePath(input.path);

  const types = createTypeIndex(store, graph);
  const chunk = await resolveType(store, types, wanted.type, requestedPath || undefined);

  let loading: Promise<FileLinks> | undefined;
  const getLinks = () =>
    (loading ??= input.links ? Promise.resolve(input.links) : loadFileLinks(store, graph));
  // Without inheritance data the links are only needed if a method has to be found by import.
  const inherits = await graph.findEdges({ kind: 'inherit', limit: 1 });
  const links = inherits.length > 0 ? await getLinks() : undefined;
  const relations = await loadTypeRelations(store, graph, links, types);

  const findMethod = createMethodFinder(store, types, getLinks);
  const find = (type: TypeRef) => findMethod(type, wanted.method);
  const definitions = await find(chunk);
  const up = await collect(await relations.supertypes(chunk, depth), find, definitions);
  const down = await collect(await relations.subtypes(chunk, depth), find, definitions);
  if (definitions.length + up.methods.length + down.methods.length === 0) {
    throw notFound(wanted.method, qualify(chunk), relations.indexed);
  }

  const counts = {
    overrides: up.methods.length,
    implementations: down.methods.length,
    without: down.without.length,
  };
  return {
    method: wanted.method,
    type: await describeType(types, chunk),
    definitions,
    depth,
    overrides: up.methods.slice(0, limit),
    implementations: down.methods.slice(0, limit),
    without: down.without.slice(0, limit),
    counts,
    truncated: Math.max(counts.overrides, counts.implementations, counts.without) > limit,
    inheritanceIndexed: relations.indexed,
  };
}

const DECLARED_MARK = '  (declared only)';

function describeSite(site: MethodSite): string {
  return site.declared
    ? `declared at line ${site.startLine}`
    : `defined at lines ${site.startLine}-${site.endLine}`;
}

/** The definitions of the named type, which may sit in another file than the type (C++). */
function describeOwn(result: MethodImplementations): string {
  if (result.definitions.length === 0) return `${result.method} is not written in this type`;
  return result.definitions
    .map((site) =>
      site.path === result.type.path ? describeSite(site) : `${describeSite(site)} of ${site.path}`,
    )
    .join(', ');
}

function describeMethod(entry: MethodEntry, method: string): string {
  const mark = entry.declared ? DECLARED_MARK : '';
  const via = entry.via === undefined ? '' : `  (depth ${entry.depth} via ${entry.via})`;
  return `  ${entry.type}.${method}  ${entry.path}:${entry.startLine}-${entry.endLine}  ${entry.link}${mark}${via}`;
}

function describeWithout(entry: SubtypeWithoutMethod): string {
  return `  ${qualify(entry)}  ${entry.path}:${entry.startLine}-${entry.endLine}  (depth ${entry.depth})`;
}

function section(title: string, lines: string[], total: number): string[] {
  return [
    `${title} (${total}):`,
    ...(lines.length === 0 ? ['  (none)'] : lines),
    ...(lines.length < total ? ['  ... more, raise limit'] : []),
  ];
}

/** Renders the implementations of a method as text for the terminal and for MCP clients. */
export function formatMethodImplementations(result: MethodImplementations): string {
  const { type, method, counts } = result;
  const head = `${type.path}:${type.startLine}-${type.endLine}  ${qualify(type)}.${method} (${type.kind}, ${type.language}), ${describeOwn(result)}`;
  const parts = describeOtherParts(type);
  if (!result.inheritanceIndexed) return [head, ...parts, NO_INHERITANCE_NOTE].join('\n');
  const describe = (entry: MethodEntry) => describeMethod(entry, method);
  return [
    head,
    ...parts,
    ...section('Overrides', result.overrides.map(describe), counts.overrides),
    ...section('Implementations', result.implementations.map(describe), counts.implementations),
    ...section(
      `Subtypes without their own ${method}`,
      result.without.map(describeWithout),
      counts.without,
    ),
    `Types are matched by name, so a listed type may be another with that name. A subtype listed without its own ${method} may inherit it or be missing it.`,
  ].join('\n');
}
