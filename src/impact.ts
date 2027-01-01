import type { Chunk, SymbolKind } from './chunker/types.js';
import { qualify, splitName } from './symbols.js';
import { getFileDependencies } from './deps.js';
import type { GraphStore } from './graph/types.js';
import { createSubtypeFinder, type HierarchyLink, type SubtypeFinder } from './hierarchy.js';
import { compare, loadFileLinks, type FileLinks } from './map/links.js';
import { isSymbol } from './members.js';
import { declaredMethodLine } from './method-finder.js';
import { createOverrideFinder, type FindOverrides } from './overrides.js';
import type { VectorStore } from './store/types.js';
import { TYPE_KINDS } from './type-index.js';

export type ImpactLink = 'direct' | 'transitive' | 'subtype' | 'override' | 'name-only';

export interface ImpactSymbol {
  name: string;
  parent?: string;
  kind: SymbolKind;
  startLine: number;
  endLine: number;
  /** Calls to this symbol's name from other files. */
  callSites: number;
  /** Types in other files that directly extend or implement this one; 0 for anything but a type. */
  subtypes: number;
  /** Methods in other files that implement or override this one; 0 for anything but a method. */
  overrides: number;
}

export interface ImpactSubtype {
  /** Qualified name of the changed type that is extended or implemented. */
  symbol: string;
  /** Qualified name of the subtype. */
  name: string;
  /** Line of the file where the relation is written. */
  line: number;
  link: HierarchyLink;
}

export interface ImpactOverride {
  /** Qualified name of the changed method that is implemented or overridden. */
  symbol: string;
  /** Qualified name of the method in the subtype. */
  name: string;
  line: number;
  /** Inheritance steps from the changed method's type, 1 for a direct subtype. */
  depth: number;
  link: HierarchyLink;
}

export interface ImpactCallSite {
  /** Qualified name (`Class.method` or `name`) of the symbol that is called. */
  symbol: string;
  line: number;
  /** Name of the symbol that contains the call. Absent for top-level code. */
  from?: string;
  fromParent?: string;
}

export interface ImpactedFile {
  path: string;
  /**
   * `direct` and `transitive` files import the start file within the requested depth.
   * The others do not: `subtype` files hold a type that directly extends or implements one of
   * its types, `override` files only hold a method that overrides one of its methods, and
   * `name-only` files only call a symbol of it by name.
   */
  link: ImpactLink;
  /** Importers only: 1 for a direct import, 2 for an import through one other file, and so on. */
  importDepth?: number;
  /** Importers only, and only beyond depth 1: the file one level closer to the start file. */
  via?: string;
  /** Calls to the start file's symbols found in this file, ordered by line. */
  calls: ImpactCallSite[];
  /** Direct subtypes of the start file's types written in this file, ordered by line. */
  subtypes: ImpactSubtype[];
  /** Methods in this file that implement or override the start file's methods, ordered by line. */
  overrides: ImpactOverride[];
}

export interface ChangeImpact {
  path: string;
  /** Set only when the request named a symbol. */
  symbol?: string;
  symbols: ImpactSymbol[];
  files: ImpactedFile[];
  /** Counted before `files` is cut to MAX_IMPACT_FILES. */
  counts: {
    direct: number;
    transitive: number;
    subtypeOnly: number;
    overrideOnly: number;
    nameOnly: number;
    callSites: number;
    subtypes: number;
    overrides: number;
  };
  /** True when files or call sites were left out because of a limit. */
  truncated: boolean;
}

export interface ChangeImpactInput {
  path: string;
  symbol?: string;
  /** How many import levels to follow, from 1 to MAX_IMPACT_DEPTH. */
  depth?: number;
  /**
   * Skip the MAX_DEPS_PER_LEVEL and MAX_IMPACT_FILES cuts and return every affected file. Only the
   * MAX_CALL_EDGES limit can still set `truncated`. For callers that filter the list themselves.
   */
  unbounded?: boolean;
  /** Leave `overrides` empty, for callers that do not report them and look up many files. */
  skipOverrides?: boolean;
}

export const DEFAULT_IMPACT_DEPTH = 1;
export const MAX_IMPACT_DEPTH = 5;
export const MAX_IMPACT_FILES = 100;
/** Per symbol lookup. */
export const MAX_CALL_EDGES = 1000;

const SYMBOL_CHUNK_LIMIT = 1000;
const MAX_LISTED_SYMBOLS = 10;
const IMPACT_NOTE =
  'Links resolve by import path; name-only callers match by symbol name and may be unrelated.';

/** Raised when the requested symbol is not defined in the file. */
export class UnknownSymbolError extends Error {}

interface Definition extends Omit<ImpactSymbol, 'callSites' | 'subtypes' | 'overrides'> {
  qualified: string;
}

function unknownSymbol(
  symbol: string,
  path: string,
  definitions: Definition[],
): UnknownSymbolError {
  const names = definitions.map((d) => d.qualified);
  const listed = names.slice(0, MAX_LISTED_SYMBOLS).join(', ');
  const more = names.length > MAX_LISTED_SYMBOLS ? ', ...' : '';
  const hint =
    names.length === 0 ? 'It has no symbol chunks.' : `Symbols in this file: ${listed}${more}`;
  return new UnknownSymbolError(`Symbol "${symbol}" is not defined in ${path}. ${hint}`);
}

/** The chunks of a file in source order. */
async function loadChunks(store: VectorStore, path: string): Promise<Chunk[]> {
  const chunks = await store.findChunks({ path, limit: SYMBOL_CHUNK_LIMIT });
  return chunks.sort((a, b) => a.startLine - b.startLine);
}

function toDefinition(chunk: Chunk): Definition {
  return {
    name: chunk.name,
    ...(chunk.parent !== undefined ? { parent: chunk.parent } : {}),
    kind: chunk.kind,
    startLine: chunk.startLine,
    endLine: chunk.endLine,
    qualified: qualify(chunk),
  };
}

/**
 * Methods named `symbol` that a type of the file only declares, like those of an interface. They
 * have no chunk in most languages, so they are read from the code of the type. The name may be
 * `area`, `Shape.area` or, for a nested type, `Outer.Shape.area`.
 */
function declaredMethods(chunks: Chunk[], symbol: string): Definition[] {
  const { name, parent } = splitName(symbol);
  return chunks.flatMap((type) => {
    if (!TYPE_KINDS.has(type.kind)) return [];
    if (parent !== undefined && parent !== type.name && parent !== qualify(type)) return [];
    const line = declaredMethodLine(type, name, chunks);
    if (line === undefined) return [];
    const method = { name, parent: type.name, kind: 'method' as const };
    return [{ ...method, startLine: line, endLine: line, qualified: qualify(method) }];
  });
}

interface Subtypes {
  byFile: Map<string, ImpactSubtype[]>;
  /** Number of subtypes per qualified name of the extended type. */
  bySymbol: Map<string, number>;
}

/**
 * The direct subtypes of the types in `definitions` that are written outside `path`. They are found
 * through inherit edges, so they show even when nothing imports or calls the changed type, as with
 * classes of one Java package.
 */
async function findSubtypes(
  finder: SubtypeFinder,
  path: string,
  definitions: Definition[],
): Promise<Subtypes> {
  const types = definitions.filter((d) => TYPE_KINDS.has(d.kind));
  const result: Subtypes = { byFile: new Map(), bySymbol: new Map() };
  const seen = new Set<string>();
  for (const type of types) {
    const symbol = type.qualified;
    for (const entry of await finder.subtypes({ ...type, path }, 1)) {
      const { path: file, line } = entry.at;
      const name = qualify(entry);
      const key = `${file}\n${line}\n${symbol}\n${name}`;
      if (file === path || seen.has(key)) continue;
      seen.add(key);
      const listed = result.byFile.get(file) ?? [];
      listed.push({ symbol, name, line, link: entry.link });
      result.byFile.set(file, listed);
      result.bySymbol.set(symbol, (result.bySymbol.get(symbol) ?? 0) + 1);
    }
  }
  for (const listed of result.byFile.values()) {
    listed.sort((a, b) => a.line - b.line || compare(a.symbol, b.symbol));
  }
  return result;
}

interface Overrides {
  byFile: Map<string, ImpactOverride[]>;
  /** Number of overrides per qualified name of the overridden method. */
  bySymbol: Map<string, number>;
}

/** The methods outside `path` that implement or override the methods in `definitions`. */
async function collectOverrides(
  find: FindOverrides,
  path: string,
  definitions: Definition[],
): Promise<Overrides> {
  const result: Overrides = { byFile: new Map(), bySymbol: new Map() };
  for (const definition of definitions) {
    const symbol = definition.qualified;
    // Overloads share a name, and every one of them finds the same overrides.
    if (result.bySymbol.has(symbol)) continue;
    const found = await find({ ...definition, path });
    result.bySymbol.set(symbol, found.length);
    for (const { path: file, name, startLine, depth, link } of found) {
      const listed = result.byFile.get(file) ?? [];
      listed.push({ symbol, name, line: startLine, depth, link });
      result.byFile.set(file, listed);
    }
  }
  for (const listed of result.byFile.values()) {
    listed.sort((a, b) => a.line - b.line || compare(a.symbol, b.symbol));
  }
  return result;
}

function linkOf(
  importDepth: number | undefined,
  subtypes: ImpactSubtype[],
  overrides: ImpactOverride[],
): ImpactLink {
  if (importDepth !== undefined) return importDepth === 1 ? 'direct' : 'transitive';
  if (subtypes.length > 0) return 'subtype';
  return overrides.length > 0 ? 'override' : 'name-only';
}

const LINK_ORDER: Record<ImpactLink, number> = {
  direct: 0,
  transitive: 1,
  subtype: 2,
  override: 3,
  'name-only': 4,
};

/**
 * What a change to `path` (or to one symbol in it) can reach: the files that import it, up to
 * `depth` levels, the files that directly extend or implement its types, the files with methods
 * that override its methods, and the files that call its symbols by name. Call targets are names only, so `name-only` callers may be unrelated
 * functions that happen to share a name. Deeper subtypes are left to `type_hierarchy`.
 */
export async function getChangeImpact(
  store: VectorStore,
  graph: GraphStore,
  input: ChangeImpactInput,
  links?: FileLinks,
): Promise<ChangeImpact> {
  const depth = input.depth ?? DEFAULT_IMPACT_DEPTH;
  if (!Number.isInteger(depth) || depth < 1 || depth > MAX_IMPACT_DEPTH) {
    throw new RangeError(`depth must be an integer from 1 to ${MAX_IMPACT_DEPTH}`);
  }
  const fileLinks = links ?? (await loadFileLinks(store, graph));
  const deps = await getFileDependencies(
    store,
    graph,
    {
      path: input.path,
      direction: 'importers',
      depth,
      ...(input.unbounded === true ? { perLevelLimit: Infinity } : {}),
    },
    fileLinks,
  );
  const start = deps.path;

  const requested = input.symbol?.trim();
  const symbol = requested === '' ? undefined : requested;
  const chunks = await loadChunks(store, start);
  // Only symbols are listed; `declaredMethods` also reads the `members` chunks of a type.
  let definitions = chunks.filter(isSymbol).map(toDefinition);
  if (symbol !== undefined) {
    const all = definitions;
    definitions = all.filter((d) => d.name === symbol || d.qualified === symbol);
    if (definitions.length === 0) definitions = declaredMethods(chunks, symbol);
    if (definitions.length === 0) throw unknownSymbol(symbol, start, all);
  }

  const finder = createSubtypeFinder(store, graph, fileLinks);
  const inherited = await findSubtypes(finder, start, definitions);
  const overridden = await collectOverrides(
    createOverrideFinder(store, finder, fileLinks),
    start,
    input.skipOverrides === true ? [] : definitions,
  );
  let truncated = deps.truncated;
  const sitesByFile = new Map<string, ImpactCallSite[]>();
  const seen = new Set<string>();
  const symbols: ImpactSymbol[] = [];
  for (const definition of definitions) {
    const edges = await graph.findEdges({
      kind: 'call',
      target: definition.name,
      limit: MAX_CALL_EDGES,
    });
    if (edges.length >= MAX_CALL_EDGES) truncated = true;
    let callSites = 0;
    for (const edge of edges) {
      if (edge.path === start) continue;
      const key = `${edge.path}\n${edge.line}\n${definition.qualified}`;
      if (seen.has(key)) continue;
      seen.add(key);
      callSites++;
      const sites = sitesByFile.get(edge.path) ?? [];
      sites.push({
        symbol: definition.qualified,
        line: edge.line,
        ...(edge.from !== undefined ? { from: edge.from } : {}),
        ...(edge.fromParent !== undefined ? { fromParent: edge.fromParent } : {}),
      });
      sitesByFile.set(edge.path, sites);
    }
    symbols.push({
      name: definition.name,
      ...(definition.parent !== undefined ? { parent: definition.parent } : {}),
      kind: definition.kind,
      startLine: definition.startLine,
      endLine: definition.endLine,
      callSites,
      subtypes: inherited.bySymbol.get(definition.qualified) ?? 0,
      overrides: overridden.bySymbol.get(definition.qualified) ?? 0,
    });
  }

  const importers = new Map(deps.importers.map((entry) => [entry.path, entry]));
  const paths = new Set([
    ...importers.keys(),
    ...sitesByFile.keys(),
    ...inherited.byFile.keys(),
    ...overridden.byFile.keys(),
  ]);
  const all: ImpactedFile[] = [...paths].map((file) => {
    const importer = importers.get(file);
    const calls = (sitesByFile.get(file) ?? []).sort(
      (a, b) => a.line - b.line || compare(a.symbol, b.symbol),
    );
    const subtypes = inherited.byFile.get(file) ?? [];
    const overrides = overridden.byFile.get(file) ?? [];
    return {
      path: file,
      link: linkOf(importer?.depth, subtypes, overrides),
      ...(importer !== undefined ? { importDepth: importer.depth } : {}),
      ...(importer !== undefined && importer.depth > 1 ? { via: importer.via } : {}),
      calls,
      subtypes,
      overrides,
    };
  });
  const relations = (file: ImpactedFile) =>
    file.calls.length + file.subtypes.length + file.overrides.length;
  all.sort(
    (a, b) =>
      LINK_ORDER[a.link] - LINK_ORDER[b.link] ||
      relations(b) - relations(a) ||
      compare(a.path, b.path),
  );

  const counts = {
    direct: all.filter((f) => f.link === 'direct').length,
    transitive: all.filter((f) => f.link === 'transitive').length,
    subtypeOnly: all.filter((f) => f.link === 'subtype').length,
    overrideOnly: all.filter((f) => f.link === 'override').length,
    nameOnly: all.filter((f) => f.link === 'name-only').length,
    callSites: symbols.reduce((total, s) => total + s.callSites, 0),
    subtypes: all.reduce((total, f) => total + f.subtypes.length, 0),
    overrides: all.reduce((total, f) => total + f.overrides.length, 0),
  };
  const cut = input.unbounded !== true && all.length > MAX_IMPACT_FILES;
  if (cut) truncated = true;

  return {
    path: start,
    ...(symbol !== undefined ? { symbol } : {}),
    symbols,
    files: cut ? all.slice(0, MAX_IMPACT_FILES) : all,
    counts,
    truncated,
  };
}

function plural(count: number, singular: string, many = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : many}`;
}

function describeSymbol(symbol: ImpactSymbol): string {
  const name = symbol.parent !== undefined ? `${symbol.parent}.${symbol.name}` : symbol.name;
  const lines = `lines ${symbol.startLine}-${symbol.endLine}`;
  const subtypes = symbol.subtypes > 0 ? `, ${plural(symbol.subtypes, 'subtype')}` : '';
  const overrides = symbol.overrides > 0 ? `, ${plural(symbol.overrides, 'override')}` : '';
  return `  ${name} (${symbol.kind}) ${lines}  ${plural(symbol.callSites, 'call site')}${subtypes}${overrides}`;
}

function describeLink(file: ImpactedFile): string {
  if (file.link === 'direct') return 'direct import';
  if (file.link === 'name-only') return 'name-only caller';
  if (file.link === 'subtype' || file.link === 'override') return file.link;
  return `transitive (depth ${file.importDepth} via ${file.via})`;
}

function describeCall(call: ImpactCallSite): string {
  const container =
    call.from === undefined
      ? 'top level'
      : call.fromParent !== undefined
        ? `${call.fromParent}.${call.from}`
        : call.from;
  return `    line ${call.line}  ${call.symbol}  in ${container}`;
}

function describeSubtype(subtype: ImpactSubtype): string {
  return `    line ${subtype.line}  ${subtype.name} extends or implements ${subtype.symbol}  (${subtype.link})`;
}

function describeOverride(override: ImpactOverride): string {
  const depth = override.depth > 1 ? `, depth ${override.depth}` : '';
  return `    line ${override.line}  ${override.name} overrides or implements ${override.symbol}  (${override.link}${depth})`;
}

/** Renders a change impact as text for the terminal and for MCP clients. */
export function formatChangeImpact(impact: ChangeImpact): string {
  const { counts } = impact;
  const total =
    counts.direct + counts.transitive + counts.subtypeOnly + counts.overrideOnly + counts.nameOnly;
  const lines = [
    impact.symbol === undefined ? impact.path : `${impact.path}  (symbol: ${impact.symbol})`,
    `Symbols (${impact.symbols.length}):`,
    ...(impact.symbols.length === 0 ? ['  (none)'] : impact.symbols.map(describeSymbol)),
  ];
  if (total === 0) {
    lines.push('Affected files (0):', '  (none)');
  } else {
    const parts = [
      plural(counts.direct, 'direct importer'),
      `${counts.transitive} transitive`,
      ...(counts.subtypeOnly > 0 ? [`${counts.subtypeOnly} subtype only`] : []),
      ...(counts.overrideOnly > 0 ? [`${counts.overrideOnly} override only`] : []),
      plural(counts.nameOnly, 'name-only caller'),
    ];
    const subtypes = counts.subtypes > 0 ? `, ${plural(counts.subtypes, 'subtype')}` : '';
    const overrides = counts.overrides > 0 ? `, ${plural(counts.overrides, 'override')}` : '';
    lines.push(
      `Affected files (${total}): ${parts.join(', ')}; ${plural(counts.callSites, 'call site')}${subtypes}${overrides}`,
    );
    for (const file of impact.files) {
      lines.push(
        `  ${file.path}  ${describeLink(file)}`,
        ...file.subtypes.map(describeSubtype),
        ...file.overrides.map(describeOverride),
        ...file.calls.map(describeCall),
      );
    }
  }
  if (impact.truncated) {
    lines.push(
      `... truncated: at most ${MAX_IMPACT_FILES} files and ${MAX_CALL_EDGES} calls per symbol are read`,
    );
  }
  lines.push(IMPACT_NOTE);
  return lines.join('\n');
}
