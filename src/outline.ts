import type { Chunk, SymbolKind } from './chunker/types.js';
import { normalisePath } from './deps.js';
import { detectLanguage, type Language } from './language.js';
import { isSymbol } from './members.js';
import { compare } from './map/links.js';
import type { VectorStore } from './store/types.js';

export interface OutlineSymbol {
  name: string;
  kind: SymbolKind;
  /** Name of the enclosing symbol, for example the class of a method. */
  parent?: string;
  startLine: number;
  endLine: number;
}

export interface OutlineFile {
  path: string;
  language: Language | 'unknown';
  /** Ordered by start line. Empty for a file that only has fallback chunks. */
  symbols: OutlineSymbol[];
}

export interface SymbolOutline {
  /** The requested path after normalisation; an empty string means the whole index. */
  path: string;
  /** Ordered by path. */
  files: OutlineFile[];
  /** Indexed files under the path that match the language filter, counted before the cut. */
  totalFiles: number;
  /** Symbols in the listed files. */
  totalSymbols: number;
  /** True when files or symbols were cut. */
  truncated: boolean;
}

export interface SymbolOutlineInput {
  /** A file or a directory. Defaults to the whole index. */
  path?: string;
  /** Only files of this language, e.g. `typescript`. */
  language?: string;
  /** Only symbols of these kinds. */
  kinds?: SymbolKind[];
}

/** The kinds a caller can ask for. `file` marks fallback chunks, which are not symbols. */
export const OUTLINE_KINDS = ['function', 'method', 'class', 'interface', 'type', 'enum'] as const;

export const MAX_OUTLINE_SYMBOLS = 500;
export const MAX_OUTLINE_FILES = 200;

/** Kinds that can enclose other symbols, so members are printed under them. */
const CONTAINER_KINDS: ReadonlySet<SymbolKind> = new Set(['class', 'interface', 'enum', 'type']);

/** The path without `./` prefixes and without trailing slashes. */
function cleanPath(input: string): string {
  return normalisePath(input).replace(/\/+$/, '');
}

function toSymbol(chunk: Chunk): OutlineSymbol {
  return {
    name: chunk.name,
    kind: chunk.kind,
    ...(chunk.parent === undefined ? {} : { parent: chunk.parent }),
    startLine: chunk.startLine,
    endLine: chunk.endLine,
  };
}

/** The indexed files a path stands for: the file itself, or every file under the directory. */
function selectPaths(indexed: Iterable<string>, requested: string, language?: string): string[] {
  const all = [...indexed];
  const matching = all.includes(requested)
    ? [requested]
    : all.filter((file) => requested === '' || file.startsWith(`${requested}/`));
  return matching
    .filter((file) => language === undefined || detectLanguage(file) === language)
    .sort(compare);
}

/**
 * The symbols (names, kinds and line ranges, no code) of every indexed file under a path, as a
 * cheap overview of a module. Files that only have fallback chunks are listed without symbols.
 */
export async function getSymbolOutline(
  store: VectorStore,
  input: SymbolOutlineInput = {},
): Promise<SymbolOutline> {
  const requested = input.path === undefined ? '' : cleanPath(input.path);
  const paths = selectPaths((await store.listIdsByPath()).keys(), requested, input.language);
  const kinds = input.kinds === undefined ? undefined : new Set(input.kinds);

  const files: OutlineFile[] = [];
  let totalSymbols = 0;
  let truncated = paths.length > MAX_OUTLINE_FILES;
  for (const file of paths.slice(0, MAX_OUTLINE_FILES)) {
    if (totalSymbols >= MAX_OUTLINE_SYMBOLS) {
      truncated = true;
      break;
    }
    const chunks = await store.findChunks({ path: file, limit: 10_000 });
    const symbols = chunks
      .filter((c) => isSymbol(c) && (kinds === undefined || kinds.has(c.kind)))
      .sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine)
      .map(toSymbol);
    const room = MAX_OUTLINE_SYMBOLS - totalSymbols;
    if (symbols.length > room) truncated = true;
    const kept = symbols.slice(0, room);
    totalSymbols += kept.length;
    files.push({
      path: file,
      language: chunks[0]?.language ?? detectLanguage(file) ?? 'unknown',
      symbols: kept,
    });
  }
  return { path: requested, files, totalFiles: paths.length, totalSymbols, truncated };
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function describeSymbol(symbol: OutlineSymbol, name: string, indent: string): string {
  return `${indent}${symbol.kind} ${name}  lines ${symbol.startLine}-${symbol.endLine}`;
}

/**
 * The lines of one file. A symbol whose parent is a container of the same file is printed under
 * it, one level deeper per nesting (a method of a nested class sits under the nested class);
 * a symbol whose parent is not in the file is printed at the top as `Parent.name`.
 */
function fileLines(file: OutlineFile): string[] {
  const lines = [`${file.path} (${file.language})`];
  if (file.symbols.length === 0) return [...lines, '  (no symbols)'];
  const containers = new Set(
    file.symbols.filter((s) => CONTAINER_KINDS.has(s.kind)).map((s) => s.name),
  );
  const isNested = (s: OutlineSymbol): boolean =>
    s.parent !== undefined && s.parent !== s.name && containers.has(s.parent);
  const members = new Map<string, OutlineSymbol[]>();
  for (const symbol of file.symbols) {
    if (!isNested(symbol)) continue;
    members.set(symbol.parent!, [...(members.get(symbol.parent!) ?? []), symbol]);
  }
  const printed = new Set<OutlineSymbol>();
  const print = (symbol: OutlineSymbol, name: string, depth: number): void => {
    if (printed.has(symbol)) return;
    printed.add(symbol);
    lines.push(describeSymbol(symbol, name, '  '.repeat(depth)));
    if (!CONTAINER_KINDS.has(symbol.kind)) return;
    for (const member of members.get(symbol.name) ?? []) print(member, member.name, depth + 1);
  };
  for (const symbol of file.symbols) {
    if (isNested(symbol)) continue;
    print(symbol, symbol.parent === undefined ? symbol.name : `${symbol.parent}.${symbol.name}`, 1);
  }
  // Members whose containers only nest each other in a loop are never reached from the top.
  for (const symbol of file.symbols) print(symbol, `${symbol.parent}.${symbol.name}`, 1);
  return lines;
}

/** Renders the outline as text for the terminal and for MCP clients. */
export function formatSymbolOutline(outline: SymbolOutline): string {
  const { files } = outline;
  if (files.length === 0) {
    return outline.path === ''
      ? 'Nothing is indexed. Run `repolens index <path>` first.'
      : `Nothing is indexed under ${outline.path}.`;
  }
  const isFile = files.length === 1 && files[0]?.path === outline.path;
  const target = outline.path === '' ? 'the index' : isFile ? outline.path : `${outline.path}/`;
  const lines = [
    `Outline of ${target} (${count(files.length, 'file')}, ${count(outline.totalSymbols, 'symbol')}):`,
  ];
  for (const file of files) lines.push(...fileLines(file));
  if (outline.truncated) {
    lines.push(
      `... truncated: showing ${files.length} of ${count(outline.totalFiles, 'file')} and ${count(outline.totalSymbols, 'symbol')}. Narrow it with a path or a kind filter.`,
    );
  }
  return lines.join('\n');
}
