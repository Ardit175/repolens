import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isTestFile } from './affected-tests.js';
import type { Chunk, SymbolKind } from './chunker/types.js';
import { normalisePath, toDirectoryPrefix } from './deps.js';
import { chunkFile } from './chunker/index.js';
import type { FileDiff, LineRange } from './git.js';
import type { GraphStore } from './graph/types.js';
import { MAX_CALL_EDGES } from './impact.js';
import { detectLanguage, type Language } from './language.js';
import { compare } from './map/links.js';
import { isSymbol, membersOfType, ownerOfMembers } from './members.js';
import type { VectorStore } from './store/types.js';

export type SymbolChange = 'added' | 'modified' | 'removed';

export interface ChangedSymbol {
  name: string;
  parent?: string;
  kind: SymbolKind;
  startLine: number;
  endLine: number;
  change: SymbolChange;
  /** Changed lines attributed to this symbol (added/replaced lines plus pure-deletion points). */
  changedLines: number;
  /** Set for a symbol removed from a file that still exists: `startLine` and `endLine` are lines of the base version. */
  base?: true;
  /** Calls to this symbol's name from other indexed files (matched by name only), and the distinct files they are in. */
  callSites: number;
  callerFiles: number;
}

export interface ChangedFile {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  language: Language | 'unknown';
  added: number;
  deleted: number;
  binary: boolean;
  /** In source order. */
  symbols: ChangedSymbol[];
  /** Changed lines not inside any symbol chunk (imports, top-level code, pure deletions the base version could not place). */
  outsideSymbols: number;
  /** True when the indexed chunks do not match the file on disk, so line ranges may be off: re-index. */
  stale: boolean;
}

export interface ChangedSymbols {
  /** The ref compared against as given, or 'HEAD'. */
  base: string;
  /** Sorted by path, cut to MAX_CHANGED_SYMBOL_FILES. */
  files: ChangedFile[];
  /** Counted before the cuts, over the indexed files that passed the filters. */
  counts: { files: number; added: number; modified: number; removed: number; callSites: number };
  /** Changed files that are not in the index (and not deleted-but-still-indexed), sorted. */
  unindexed: string[];
  /** Changed test files left out because includeTests is false. */
  testsSkipped: number;
  /** Changed files left out by the path and language filters, so the text can say why nothing is listed. */
  filteredOut: number;
  truncated: boolean;
}

export interface ChangedSymbolsInput {
  diffs: FileDiff[];
  base?: string;
  /** Directory prefix or file filter, normalised like other tools ('.' = all). */
  path?: string;
  language?: string;
  includeTests?: boolean;
  /** Reads a working-tree file relative to the index root; undefined when it does not exist. Used for the stale check. */
  readFile: (path: string) => Promise<string | undefined>;
  /** Reads a file at the diff base (path relative to the index root); undefined when it does not exist there. When absent, symbols removed from files that still exist are not named. */
  readBaseFile?: (path: string) => Promise<string | undefined>;
}

/** Reads files under `root` as the `readFile` of `ChangedSymbolsInput`: undefined for a missing file or a directory. */
export function workingTreeReader(root: string): ChangedSymbolsInput['readFile'] {
  return async (file) => {
    try {
      return await readFile(path.join(root, file), 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'EISDIR') return undefined;
      throw error;
    }
  };
}

export const MAX_CHANGED_SYMBOL_FILES = 100;
export const MAX_CHANGED_SYMBOLS = 300;

const CHUNK_LIMIT = 1000;
const MAX_UNINDEXED_LISTED = 20;
const CHANGES_NOTE =
  'Call sites match by symbol name and may be unrelated. Symbols removed from a file that still exists are named from its base version when git can read it; a pure deletion also counts as one line at its position.';

interface Segment {
  start: number;
  end: number;
  symbols: Chunk[];
}

/**
 * The smaller line span wins; on a tie the later start. Several are returned only when they are
 * written on exactly the same lines, since a line diff cannot tell which of them changed.
 */
function innermost(candidates: Chunk[]): Chunk[] {
  let best: Chunk | undefined;
  for (const chunk of candidates) {
    const span = chunk.endLine - chunk.startLine;
    const bestSpan = best === undefined ? Infinity : best.endLine - best.startLine;
    if (span < bestSpan || (span === bestSpan && chunk.startLine > best!.startLine)) best = chunk;
  }
  return candidates.filter((c) => c.startLine === best?.startLine && c.endLine === best.endLine);
}

/**
 * Cuts the lines covered by symbols into segments with the same innermost symbols, so a range of
 * changed lines can be split between symbols without looking at every line.
 */
function segmentsOf(symbols: Chunk[]): Segment[] {
  const points = [...new Set(symbols.flatMap((s) => [s.startLine, s.endLine + 1]))].sort(
    (a, b) => a - b,
  );
  const segments: Segment[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const start = points[i]!;
    const end = points[i + 1]! - 1;
    const inside = innermost(symbols.filter((s) => s.startLine <= start && s.endLine >= end));
    segments.push({ start, end, symbols: inside });
  }
  return segments;
}

interface Attribution {
  lines: Map<Chunk, number>;
  outside: number;
}

function attribute(symbols: Chunk[], diff: FileDiff): Attribution {
  const lines = new Map<Chunk, number>();
  let outside = 0;
  const segments = segmentsOf(symbols);
  for (const range of diff.changed) {
    let inside = 0;
    for (const segment of segments) {
      if (segment.symbols.length === 0) continue;
      const overlap = Math.min(range.end, segment.end) - Math.max(range.start, segment.start) + 1;
      if (overlap <= 0) continue;
      for (const symbol of segment.symbols) {
        lines.set(symbol, (lines.get(symbol) ?? 0) + overlap);
      }
      inside += overlap;
    }
    outside += range.end - range.start + 1 - inside;
  }
  for (const point of diff.removedAfter) {
    const owners = innermost(symbols.filter((s) => s.startLine <= point && s.endLine >= point + 1));
    if (owners.length === 0) outside++;
    for (const owner of owners) lines.set(owner, (lines.get(owner) ?? 0) + 1);
  }
  return { lines, outside };
}

/** Adds the lines of each `members` chunk to its type, so a type is listed once. */
function creditTypes(lines: Map<Chunk, number>, chunks: Chunk[]): Map<Chunk, number> {
  const credited = new Map<Chunk, number>();
  for (const [chunk, count] of lines) {
    const symbol = chunk.kind === 'members' ? ownerOfMembers(chunk, chunks) : chunk;
    if (symbol !== undefined) credited.set(symbol, (credited.get(symbol) ?? 0) + count);
  }
  return credited;
}

/** All the chunks that hold the code of a symbol: its own and, for a type, its `members` chunks. */
function codeOf(symbol: Chunk, chunks: Chunk[]): Chunk[] {
  return [symbol, ...membersOfType(symbol, chunks)];
}

function lineCount(chunk: Chunk): number {
  return chunk.endLine - chunk.startLine + 1;
}

function linesWithin(ranges: LineRange[], chunk: Chunk): number {
  let lines = 0;
  for (const range of ranges) {
    lines += Math.max(
      0,
      Math.min(range.end, chunk.endLine) - Math.max(range.start, chunk.startLine) + 1,
    );
  }
  return lines;
}

function symbolKey(chunk: Chunk): string {
  return JSON.stringify([chunk.kind, chunk.parent ?? null, chunk.name]);
}

/**
 * The symbols of the base version of a file that no longer exist. Old symbols with a line in
 * `removed`, counting the lines of a type's `members` chunks, are candidates; per identity key
 * (kind, parent, name) as many candidates are taken as the base has more symbols with that key than
 * the current file, those with the most removed lines first. Each is paired with the number of its
 * lines that were removed.
 */
function removedSymbols(
  oldChunks: Chunk[],
  currentChunks: Chunk[],
  removed: LineRange[],
): Array<{ chunk: Chunk; lines: number }> {
  const old = oldChunks.filter(isSymbol);
  const current = currentChunks.filter(isSymbol);
  const currentCount = new Map<string, number>();
  for (const chunk of current) {
    const key = symbolKey(chunk);
    currentCount.set(key, (currentCount.get(key) ?? 0) + 1);
  }
  const oldCount = new Map<string, number>();
  for (const chunk of old) {
    const key = symbolKey(chunk);
    oldCount.set(key, (oldCount.get(key) ?? 0) + 1);
  }
  const candidates = new Map<string, Array<{ chunk: Chunk; lines: number }>>();
  for (const chunk of old) {
    const lines = codeOf(chunk, oldChunks).reduce(
      (total, part) => total + linesWithin(removed, part),
      0,
    );
    if (lines === 0) continue;
    const key = symbolKey(chunk);
    candidates.set(key, [...(candidates.get(key) ?? []), { chunk, lines }]);
  }
  const result: Array<{ chunk: Chunk; lines: number }> = [];
  for (const [key, group] of candidates) {
    const missing = Math.max(0, (oldCount.get(key) ?? 0) - (currentCount.get(key) ?? 0));
    const ranked = [...group].sort(
      (a, b) => b.lines - a.lines || a.chunk.startLine - b.chunk.startLine,
    );
    result.push(...ranked.slice(0, missing));
  }
  return result;
}

function covers(ranges: LineRange[], chunk: Chunk): boolean {
  return ranges.some((range) => range.start <= chunk.startLine && range.end >= chunk.endLine);
}

function stripCr(text: string): string {
  return text.replaceAll('\r', '');
}

/** True when a chunk's stored text differs from the same lines on disk, or the file is gone. */
async function isStale(
  chunks: Chunk[],
  path: string,
  readFile: ChangedSymbolsInput['readFile'],
): Promise<boolean> {
  const text = await readFile(path);
  if (text === undefined) return true;
  const lines = text.split('\n').map(stripCr);
  return chunks.some(
    (chunk) =>
      stripCr(chunk.content) !== lines.slice(chunk.startLine - 1, chunk.endLine).join('\n'),
  );
}

function matchesPath(file: string, filter: string): boolean {
  const exact = normalisePath(filter);
  if (exact === '') return true;
  return file === exact || file.startsWith(toDirectoryPrefix(filter));
}

/** True when a changed path passes the `path` and `language` filters of the input (tests are not looked at). */
export function passesFilters(
  file: string,
  input: Pick<ChangedSymbolsInput, 'path' | 'language'>,
): boolean {
  const languageFilter = input.language?.trim().toLowerCase() ?? '';
  const language = detectLanguage(file) ?? 'unknown';
  return (
    matchesPath(file, input.path ?? '') && (languageFilter === '' || language === languageFilter)
  );
}

/**
 * Maps a git diff onto the indexed symbols: which functions, methods and classes changed, how, and
 * how many other files call them.
 *
 * The index is assumed to reflect the working tree (as with `serve --watch` or after
 * `repolens index`), so the new-side lines of the diff are matched against the line ranges of the
 * indexed chunks. Symbol chunks are chunks whose kind is neither `file` nor `members`.
 *
 * - Each changed line belongs to the innermost symbol that contains it (smallest line span, the
 *   later start on a tie), so a class is only listed when lines outside its methods changed.
 *   Symbols written on exactly the same lines are all listed, as a line diff cannot split them. A
 *   pure deletion after line `n` counts as one changed line for the innermost symbol that spans
 *   lines `n` and `n + 1`; with no such symbol it counts as a line outside symbols.
 * - A line of a `members` chunk is a changed line of the type it belongs to, which is listed once.
 *   A type is `added` only when all its chunks are; when it is removed, its lines include them.
 * - A symbol deleted from a file that still exists is found in the base version: when
 *   `readBaseFile` is given and the file is modified with removed lines, the base text is chunked
 *   and each old symbol with at least one removed line is a candidate. Symbols are matched with
 *   the current ones as a multiset by kind, parent and name, so a renamed symbol is the new name
 *   added or modified plus the old name removed, and a symbol moved within the file is not
 *   removed. Removed symbols carry `base: true` because their lines are lines of the base version.
 * - A symbol is `added` when its file is new or all its lines changed, otherwise `modified`. For a
 *   deleted file that is still indexed every symbol is `removed`; a deleted file that is not
 *   indexed goes to `unindexed`.
 * - For an indexed file that is added or modified, `stale` is set when any chunk differs from the
 *   same lines on disk (ignoring `\r`) or the file is missing. The symbols are kept anyway.
 * - Call sites are graph `call` edges by name from other files, counted once per path and line,
 *   at most MAX_CALL_EDGES edges per name; reaching that limit sets `truncated`.
 * - Filters (`path`, `language`, tests unless `includeTests`) apply before the unindexed list.
 *   A binary file is listed without symbols when indexed, otherwise as unindexed.
 * - Files are cut to MAX_CHANGED_SYMBOL_FILES and symbols to MAX_CHANGED_SYMBOLS across files;
 *   `counts` are taken before the cuts.
 */
export async function getChangedSymbols(
  store: VectorStore,
  graph: GraphStore,
  input: ChangedSymbolsInput,
): Promise<ChangedSymbols> {
  const edgeCache = new Map<string, Promise<Awaited<ReturnType<GraphStore['findEdges']>>>>();
  let truncated = false;

  const lookupEdges = async (name: string, from: string) => {
    let pending = edgeCache.get(name);
    if (pending === undefined) {
      pending = graph.findEdges({ kind: 'call', target: name, limit: MAX_CALL_EDGES });
      edgeCache.set(name, pending);
    }
    const edges = await pending;
    if (edges.length >= MAX_CALL_EDGES) truncated = true;
    return edges.filter((edge) => edge.path !== from);
  };

  const describe = async (chunk: Chunk, change: SymbolChange, changedLines: number) => {
    const edges = await lookupEdges(chunk.name, chunk.path);
    const sites = new Set(edges.map((edge) => `${edge.path}\n${edge.line}`));
    const symbol: ChangedSymbol = {
      name: chunk.name,
      ...(chunk.parent !== undefined ? { parent: chunk.parent } : {}),
      kind: chunk.kind,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      change,
      changedLines,
      callSites: sites.size,
      callerFiles: new Set(edges.map((edge) => edge.path)).size,
    };
    return symbol;
  };

  const all: ChangedFile[] = [];
  const unindexed: string[] = [];
  let testsSkipped = 0;
  let filteredOut = 0;

  for (const diff of [...input.diffs].sort((a, b) => compare(a.path, b.path))) {
    const language = detectLanguage(diff.path) ?? 'unknown';
    if (!passesFilters(diff.path, input)) {
      filteredOut++;
      continue;
    }
    if (input.includeTests !== true && isTestFile(diff.path)) {
      testsSkipped++;
      continue;
    }
    const chunks = await store.findChunks({ path: diff.path, limit: CHUNK_LIMIT });
    if (chunks.length === 0) {
      unindexed.push(diff.path);
      continue;
    }
    const symbols = chunks.filter(isSymbol);
    symbols.sort(
      (a, b) => a.startLine - b.startLine || b.endLine - a.endLine || compare(a.name, b.name),
    );
    const file: ChangedFile = {
      path: diff.path,
      status: diff.status,
      language,
      added: diff.added,
      deleted: diff.deleted,
      binary: diff.binary,
      symbols: [],
      outsideSymbols: 0,
      stale: false,
    };
    if (diff.binary) {
      all.push(file);
      continue;
    }
    if (diff.status === 'deleted') {
      for (const chunk of symbols) {
        const size = codeOf(chunk, chunks).reduce((total, part) => total + lineCount(part), 0);
        file.symbols.push(await describe(chunk, 'removed', size));
      }
      all.push(file);
      continue;
    }
    file.stale = await isStale(chunks, diff.path, input.readFile);
    const code = chunks.filter((chunk) => chunk.kind !== 'file');
    const attributed = attribute(code, diff);
    const lines = creditTypes(attributed.lines, chunks);
    file.outsideSymbols = attributed.outside;
    for (const chunk of symbols) {
      const changedLines = lines.get(chunk);
      if (changedLines === undefined) continue;
      const isNew = codeOf(chunk, chunks).every((part) => covers(diff.changed, part));
      const change = diff.status === 'added' || isNew ? 'added' : 'modified';
      file.symbols.push(await describe(chunk, change, changedLines));
    }
    if (input.readBaseFile !== undefined && diff.status === 'modified' && diff.removed.length > 0) {
      const baseText = await input.readBaseFile(diff.path);
      if (baseText !== undefined) {
        const indexed = chunks[0]!.language;
        const old = await chunkFile(
          diff.path,
          indexed === 'unknown' ? undefined : indexed,
          baseText,
        );
        for (const { chunk, lines: removedLines } of removedSymbols(old, chunks, diff.removed)) {
          file.symbols.push({ ...(await describe(chunk, 'removed', removedLines)), base: true });
        }
        file.symbols.sort(
          (a, b) => a.startLine - b.startLine || b.endLine - a.endLine || compare(a.name, b.name),
        );
      }
    }
    all.push(file);
  }

  const counts = { files: all.length, added: 0, modified: 0, removed: 0, callSites: 0 };
  for (const symbol of all.flatMap((file) => file.symbols)) {
    counts[symbol.change]++;
    counts.callSites += symbol.callSites;
  }

  let budget = MAX_CHANGED_SYMBOLS;
  const files = all.slice(0, MAX_CHANGED_SYMBOL_FILES).map((file) => {
    const kept = file.symbols.slice(0, budget);
    budget -= kept.length;
    return kept.length === file.symbols.length ? file : { ...file, symbols: kept };
  });
  const listedSymbols = files.reduce((total, file) => total + file.symbols.length, 0);
  const totalSymbols = counts.added + counts.modified + counts.removed;
  if (all.length > files.length || listedSymbols < totalSymbols) truncated = true;

  return {
    base: input.base ?? 'HEAD',
    files,
    counts,
    unindexed: unindexed.sort(compare),
    testsSkipped,
    filteredOut,
    truncated,
  };
}

function plural(count: number, singular: string, many = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : many}`;
}

function describeFile(file: ChangedFile): string {
  const size = file.binary ? 'binary' : `+${file.added} -${file.deleted}`;
  const stale = file.stale ? ' (index out of date: re-run repolens index)' : '';
  return `${file.path} (${file.status}, ${size})${stale}`;
}

function describeSymbol(symbol: ChangedSymbol): string {
  const name = symbol.parent !== undefined ? `${symbol.parent}.${symbol.name}` : symbol.name;
  const sites =
    symbol.callSites === 0
      ? 'no call sites from other files'
      : `${plural(symbol.callSites, 'call site')} in ${plural(symbol.callerFiles, 'file')}`;
  const where = symbol.base === true ? ' in base' : '';
  return (
    `  ${name} (${symbol.kind}) lines ${symbol.startLine}-${symbol.endLine}${where}  ` +
    `${symbol.change}, ${plural(symbol.changedLines, 'changed line')}  ${sites}`
  );
}

/** Renders changed symbols as text for the terminal and for MCP clients. */
export function formatChangedSymbols(result: ChangedSymbols): string {
  const { counts, base } = result;
  const skipped =
    result.testsSkipped > 0
      ? [`${plural(result.testsSkipped, 'test file')} skipped (pass includeTests)`]
      : [];
  if (counts.files === 0 && result.unindexed.length === 0) {
    if (result.filteredOut === 0 && result.testsSkipped === 0) {
      return `No changes against ${base}.`;
    }
    return [`No changed files against ${base} match the filters.`, ...skipped].join('\n');
  }
  const symbols = counts.added + counts.modified + counts.removed;
  const lines = [
    `Changed symbols against ${base}: ${plural(counts.files, 'file')}, ${plural(symbols, 'symbol')} ` +
      `(${counts.added} added, ${counts.modified} modified, ${counts.removed} removed), ` +
      `${plural(counts.callSites, 'call site')} from other files`,
  ];
  for (const file of result.files) {
    lines.push(describeFile(file), ...file.symbols.map(describeSymbol));
    if (file.outsideSymbols > 0) {
      lines.push(`  + ${plural(file.outsideSymbols, 'changed line')} outside symbols`);
    }
  }
  if (result.unindexed.length > 0) {
    const listed = result.unindexed.slice(0, MAX_UNINDEXED_LISTED).join(', ');
    const more = result.unindexed.length - MAX_UNINDEXED_LISTED;
    lines.push(`Not indexed: ${listed}${more > 0 ? ` and ${more} more` : ''}`);
  }
  lines.push(...skipped);
  if (result.truncated) {
    lines.push(
      `... truncated: at most ${MAX_CHANGED_SYMBOL_FILES} files, ${MAX_CHANGED_SYMBOLS} symbols and ${MAX_CALL_EDGES} calls per name are read`,
    );
  }
  lines.push(CHANGES_NOTE);
  return lines.join('\n');
}
