import type { Chunk, SymbolKind } from './chunker/types.js';
import {
  checkRange,
  qualify,
  resolveDefinition,
  splitName,
  SymbolNotFoundError,
} from './context.js';
import { normalisePath } from './deps.js';
import type { GraphStore } from './graph/types.js';
import {
  loadTypeRelations,
  MAX_HIERARCHY_DEPTH,
  NO_INHERITANCE_NOTE,
  TYPE_KINDS,
  type HierarchyEntry,
  type HierarchyLink,
  type HierarchyType,
} from './hierarchy.js';
import { loadFileLinks, type FileLinks } from './map/links.js';
import type { VectorStore } from './store/types.js';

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

/** Where one method is written. `declared` marks a declaration found in the type's own code. */
export interface MethodSite {
  path: string;
  startLine: number;
  endLine: number;
  declared: boolean;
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

const FIND_LIMIT = 1000;
const METHOD_KINDS: ReadonlySet<SymbolKind> = new Set(['method', 'function']);

/** A type as far as finding its methods needs it. */
interface Owner {
  path: string;
  name: string;
  startLine: number;
}

type FindMethod = (owner: Owner) => Promise<MethodSite[]>;

/** A line of code without its comment; empty for a line that is only a comment. */
function withoutComment(line: string): string {
  return /^\s*(\/\/|\/\*|\*|#)/.test(line) ? '' : line.split('//')[0]!;
}

/**
 * The line of a type's code that declares `method`, as an offset into the code. Several languages
 * keep interface and abstract declarations inside the type's chunk instead of chunking them.
 */
function declarationLine(content: string, method: string): number | undefined {
  const escaped = method.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  const word = '[\\p{L}\\p{N}_$]';
  const name = new RegExp(`(?<!${word})${escaped}(?!${word})`, 'gu');
  const lines = content.split('\n').map(withoutComment);
  const index = lines.findIndex((code, i) => {
    // The value of a declaration that a formatter moved to its own line.
    if (/=>?\s*$/.test(lines[i - 1] ?? '')) return false;
    return [...code.matchAll(name)].some((match) =>
      declares(code.slice(0, match.index), code.slice(match.index + method.length)),
    );
  });
  return index === -1 ? undefined : index;
}

/** Tells a declaration from a use by what surrounds the name on its line. */
function declares(before: string, after: string): boolean {
  // `this.area()` is a call, and a name inside parentheses is a parameter or an argument.
  if (/(\.|->|::)$/.test(before)) return false;
  if (before.split('(').length > before.split(')').length) return false;
  if (/\b(def|fun|fn|func)\s+$/.test(before)) return true;
  return !isValue(before) && /^\s*[(<:?!=]/.test(after);
}

/** Drops `(...)` and `<...>` groups from the inside out, so nested ones go too. */
function withoutGroups(code: string): string {
  let current = code;
  let previous: string;
  do {
    previous = current;
    current = previous.replace(/\([^()]*\)|<[^<>]*>/g, '');
  } while (current !== previous);
  return current;
}

/** Whether what follows `before` is a value: `size = area(1)` and `return area(1)` use the name. */
function isValue(before: string): boolean {
  // `=` inside an annotation or a default type argument assigns nothing on this level.
  const statement = withoutGroups(before.slice(before.lastIndexOf(';') + 1));
  // The members of `type Shape = { area(): number }` are declarations.
  if (/^\s*(export\s+)?(declare\s+)?type\s+[\p{L}_$]/u.test(statement)) return false;
  return /=|\breturn\b/.test(statement);
}

/** Files that import `path` directly. */
function importersOf(links: FileLinks, path: string): Set<string> {
  return new Set(links.resolved.filter(({ to }) => to === path).map(({ from }) => from));
}

function createFinder(
  store: VectorStore,
  method: string,
  getLinks: () => Promise<FileLinks>,
): FindMethod {
  const cache = new Map<string, Chunk[]>();
  const methodsOf = async (typeName: string): Promise<Chunk[]> => {
    let found = cache.get(typeName);
    if (found === undefined) {
      const named = await store.findChunks({ name: method, parent: typeName, limit: FIND_LIMIT });
      found = named.filter((chunk) => METHOD_KINDS.has(chunk.kind));
      cache.set(typeName, found);
    }
    return found;
  };

  /**
   * C++ defines `C::area` in a file that includes the header. An importer with its own type of
   * that name is left out, since its methods belong to that other type.
   */
  const fromImporters = async (owner: Owner, methods: Chunk[]): Promise<Chunk[]> => {
    if (methods.length === 0) return [];
    const importers = importersOf(await getLinks(), owner.path);
    const types = await store.findChunks({ name: owner.name, limit: FIND_LIMIT });
    for (const type of types) if (TYPE_KINDS.has(type.kind)) importers.delete(type.path);
    return methods.filter((chunk) => importers.has(chunk.path));
  };

  const declaration = async (owner: Owner): Promise<MethodSite[]> => {
    const chunks = await store.findChunks({
      name: owner.name,
      path: owner.path,
      limit: FIND_LIMIT,
    });
    const type = chunks.find((c) => c.startLine === owner.startLine && TYPE_KINDS.has(c.kind));
    const offset = type === undefined ? undefined : declarationLine(type.content, method);
    if (offset === undefined) return [];
    const line = owner.startLine + offset;
    return [{ path: owner.path, startLine: line, endLine: line, declared: true }];
  };

  return async (owner) => {
    const methods = await methodsOf(owner.name);
    let found = methods.filter((chunk) => chunk.path === owner.path);
    if (found.length === 0) found = await fromImporters(owner, methods);
    if (found.length === 0) return declaration(owner);
    return found
      .map(({ path, startLine, endLine }) => ({ path, startLine, endLine, declared: false }))
      .sort((a, b) => a.startLine - b.startLine);
  };
}

/** A relative that has a definition; the others are library types or types without a chunk. */
type Relative = HierarchyEntry & { path: string; startLine: number; endLine: number };

function isDefined(entry: HierarchyEntry): entry is Relative {
  return entry.path !== undefined && entry.startLine !== undefined && entry.endLine !== undefined;
}

function siteKey(site: MethodSite): string {
  return `${site.path}:${site.startLine}`;
}

/**
 * The methods of one side of the hierarchy and the types on it that have none. The entries come
 * ordered by depth and link strength, so keeping the first of a method keeps its best one.
 */
async function collect(entries: HierarchyEntry[], find: FindMethod, own: MethodSite[]) {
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

function describeType(chunk: Chunk): HierarchyType {
  const { path, name, parent, kind, language, startLine, endLine } = chunk;
  const outer = parent === undefined ? {} : { parent };
  return { path, name, ...outer, kind, language, startLine, endLine };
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

  const { chunk } = await resolveDefinition(
    store,
    splitName(wanted.type),
    requestedPath === '' ? undefined : requestedPath,
    TYPE_KINDS,
  );

  let loading: Promise<FileLinks> | undefined;
  const getLinks = () =>
    (loading ??= input.links ? Promise.resolve(input.links) : loadFileLinks(store, graph));
  // Without inheritance data the links are only needed if a method has to be found by import.
  const inherits = await graph.findEdges({ kind: 'inherit', limit: 1 });
  const links = inherits.length > 0 ? await getLinks() : undefined;
  const relations = await loadTypeRelations(store, graph, links);

  const find = createFinder(store, wanted.method, getLinks);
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
    type: describeType(chunk),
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
  if (!result.inheritanceIndexed) return [head, NO_INHERITANCE_NOTE].join('\n');
  const describe = (entry: MethodEntry) => describeMethod(entry, method);
  return [
    head,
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
