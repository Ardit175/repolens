import type { SymbolKind } from './chunker/types.js';
import { qualify } from './context.js';
import { getFileDependencies } from './deps.js';
import type { GraphStore } from './graph/types.js';
import { directSubtypes, TYPE_KINDS, type HierarchyLink } from './hierarchy.js';
import { compare, loadFileLinks, type FileLinks } from './map/links.js';
import type { VectorStore } from './store/types.js';

export type ImpactLink = 'direct' | 'transitive' | 'subtype' | 'name-only';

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
   * its types, and `name-only` files only call a symbol of it by name.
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
    nameOnly: number;
    callSites: number;
    subtypes: number;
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

interface Definition extends Omit<ImpactSymbol, 'callSites' | 'subtypes'> {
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

/** The symbols of a file in source order; fallback `file` chunks are not symbols. */
async function loadDefinitions(store: VectorStore, path: string): Promise<Definition[]> {
  const chunks = await store.findChunks({ path, limit: SYMBOL_CHUNK_LIMIT });
  return chunks
    .filter((chunk) => chunk.kind !== 'file')
    .sort((a, b) => a.startLine - b.startLine)
    .map((chunk) => ({
      name: chunk.name,
      ...(chunk.parent !== undefined ? { parent: chunk.parent } : {}),
      kind: chunk.kind,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      qualified: chunk.parent !== undefined ? `${chunk.parent}.${chunk.name}` : chunk.name,
    }));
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
  store: VectorStore,
  graph: GraphStore,
  path: string,
  definitions: Definition[],
  links: FileLinks,
): Promise<Subtypes> {
  const types = definitions.filter((d) => TYPE_KINDS.has(d.kind));
  const refs = types.map((d) => ({
    path,
    name: d.name,
    ...(d.parent !== undefined ? { parent: d.parent } : {}),
    startLine: d.startLine,
  }));
  const found = await directSubtypes(store, graph, refs, links);
  const result: Subtypes = { byFile: new Map(), bySymbol: new Map() };
  const seen = new Set<string>();
  for (const [index, entries] of found.entries()) {
    const symbol = types[index]!.qualified;
    for (const entry of entries) {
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

function linkOf(importDepth: number | undefined, subtypes: ImpactSubtype[]): ImpactLink {
  if (importDepth !== undefined) return importDepth === 1 ? 'direct' : 'transitive';
  return subtypes.length > 0 ? 'subtype' : 'name-only';
}

const LINK_ORDER: Record<ImpactLink, number> = {
  direct: 0,
  transitive: 1,
  subtype: 2,
  'name-only': 3,
};

/**
 * What a change to `path` (or to one symbol in it) can reach: the files that import it, up to
 * `depth` levels, the files that directly extend or implement its types, and the files that call
 * its symbols by name. Call targets are names only, so `name-only` callers may be unrelated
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
  let definitions = await loadDefinitions(store, start);
  if (symbol !== undefined) {
    const all = definitions;
    definitions = all.filter((d) => d.name === symbol || d.qualified === symbol);
    if (definitions.length === 0) throw unknownSymbol(symbol, start, all);
  }

  const inherited = await findSubtypes(store, graph, start, definitions, fileLinks);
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
    });
  }

  const importers = new Map(deps.importers.map((entry) => [entry.path, entry]));
  const paths = new Set([...importers.keys(), ...sitesByFile.keys(), ...inherited.byFile.keys()]);
  const all: ImpactedFile[] = [...paths].map((file) => {
    const importer = importers.get(file);
    const calls = (sitesByFile.get(file) ?? []).sort(
      (a, b) => a.line - b.line || compare(a.symbol, b.symbol),
    );
    const subtypes = inherited.byFile.get(file) ?? [];
    return {
      path: file,
      link: linkOf(importer?.depth, subtypes),
      ...(importer !== undefined ? { importDepth: importer.depth } : {}),
      ...(importer !== undefined && importer.depth > 1 ? { via: importer.via } : {}),
      calls,
      subtypes,
    };
  });
  all.sort(
    (a, b) =>
      LINK_ORDER[a.link] - LINK_ORDER[b.link] ||
      b.calls.length + b.subtypes.length - (a.calls.length + a.subtypes.length) ||
      compare(a.path, b.path),
  );

  const counts = {
    direct: all.filter((f) => f.link === 'direct').length,
    transitive: all.filter((f) => f.link === 'transitive').length,
    subtypeOnly: all.filter((f) => f.link === 'subtype').length,
    nameOnly: all.filter((f) => f.link === 'name-only').length,
    callSites: symbols.reduce((total, s) => total + s.callSites, 0),
    subtypes: all.reduce((total, f) => total + f.subtypes.length, 0),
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
  return `  ${name} (${symbol.kind}) ${lines}  ${plural(symbol.callSites, 'call site')}${subtypes}`;
}

function describeLink(file: ImpactedFile): string {
  if (file.link === 'direct') return 'direct import';
  if (file.link === 'name-only') return 'name-only caller';
  if (file.link === 'subtype') return 'subtype';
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

/** Renders a change impact as text for the terminal and for MCP clients. */
export function formatChangeImpact(impact: ChangeImpact): string {
  const { counts } = impact;
  const total = counts.direct + counts.transitive + counts.subtypeOnly + counts.nameOnly;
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
      plural(counts.nameOnly, 'name-only caller'),
    ];
    const subtypes = counts.subtypes > 0 ? `, ${plural(counts.subtypes, 'subtype')}` : '';
    lines.push(
      `Affected files (${total}): ${parts.join(', ')}; ${plural(counts.callSites, 'call site')}${subtypes}`,
    );
    for (const file of impact.files) {
      lines.push(
        `  ${file.path}  ${describeLink(file)}`,
        ...file.subtypes.map(describeSubtype),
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
