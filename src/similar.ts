import type { Chunk } from './chunker/types.js';
import { normalisePath, toDirectoryPrefix, UnknownFileError } from './deps.js';
import { UnknownSymbolError } from './impact.js';
import { isSymbol } from './members.js';
import { chunkId } from './store/ids.js';
import type { SearchFilter, VectorStore } from './store/types.js';

export interface SimilarCodeInput {
  /** Indexed file whose chunks are compared with the rest of the index. */
  path: string;
  /** Compare only this symbol of the file: `name` or `Parent.name`. */
  symbol?: string;
  /** Only return matches under this directory prefix. */
  scope?: string;
  /** Only return matches of this language, e.g. `typescript`. */
  language?: string;
  /** Keep matches that are in the source file itself. Dropped by default. */
  includeSameFile?: boolean;
  /** How many matches to return, 1..MAX_SIMILAR_LIMIT. */
  limit?: number;
  /** Lowest cosine similarity to report, 0..1. */
  minScore?: number;
}

export interface SimilarMatch {
  path: string;
  language: Chunk['language'];
  name?: string;
  kind: Chunk['kind'];
  parent?: string;
  startLine: number;
  endLine: number;
  /** Cosine similarity, rounded to 3 decimals. */
  score: number;
  /** The source chunk this match was closest to. */
  similarTo: { name?: string; parent?: string; startLine: number; endLine: number };
}

export interface SimilarCode {
  path: string;
  /** Set only when the request named a symbol. */
  symbol?: string;
  /** Source chunks that were compared, which means they have a stored vector. */
  sources: number;
  /** Ranked by score, then path, then start line, cut to the limit. */
  matches: SimilarMatch[];
  /** Matches at or above `minScore`, counted before the cut to the limit. */
  total: number;
  /** True when `total` is larger than `matches.length`, or the source chunk cap was hit. */
  truncated: boolean;
  minScore: number;
}

export const DEFAULT_SIMILAR_LIMIT = 10;
export const MAX_SIMILAR_LIMIT = 50;
export const DEFAULT_MIN_SCORE = 0.8;
/** Most chunks of the source file that are compared. */
export const MAX_SOURCE_CHUNKS = 50;

const SYMBOL_CHUNK_LIMIT = 1000;
const MAX_LISTED_SYMBOLS = 10;
const SEARCH_MARGIN = 10;
const SIMILAR_NOTE =
  'Scores come from embeddings, so a high score means similar meaning, not a proven duplicate.';

function qualified(chunk: { name?: string | undefined; parent?: string | undefined }): string {
  const name = chunk.name ?? '';
  return chunk.parent === undefined ? name : `${chunk.parent}.${name}`;
}

function key(path: string, startLine: number): string {
  return `${path}\n${startLine}`;
}

function unknownFile(path: string): UnknownFileError {
  return new UnknownFileError(`${path} is not indexed. Use list_files to see indexed paths.`);
}

function unknownSymbol(symbol: string, path: string, chunks: Chunk[]): UnknownSymbolError {
  const names = chunks.filter(isSymbol).map(qualified);
  const listed = names.slice(0, MAX_LISTED_SYMBOLS).join(', ');
  const more = names.length > MAX_LISTED_SYMBOLS ? ', ...' : '';
  const hint =
    names.length === 0 ? 'It has no symbol chunks.' : `Symbols in this file: ${listed}${more}`;
  return new UnknownSymbolError(`Symbol "${symbol}" is not defined in ${path}. ${hint}`);
}

function validate(limit: number, minScore: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SIMILAR_LIMIT) {
    throw new RangeError(`limit must be an integer from 1 to ${MAX_SIMILAR_LIMIT}`);
  }
  if (!Number.isFinite(minScore) || minScore < 0 || minScore > 1) {
    throw new RangeError('min_score must be a number from 0 to 1');
  }
}

/**
 * The chunks of the file to compare: all of them, or those that match `symbol`. Fallback `file`
 * chunks are not symbols, so a symbol never matches them. A type is compared with its `members`
 * chunks, which have its name. Cut to MAX_SOURCE_CHUNKS.
 */
async function loadSources(
  store: VectorStore,
  path: string,
  symbol: string | undefined,
): Promise<{ chunks: Chunk[]; capped: boolean; fileChunks: number }> {
  const limit = symbol === undefined ? MAX_SOURCE_CHUNKS + 1 : SYMBOL_CHUNK_LIMIT;
  const all = path === '' ? [] : await store.findChunks({ path, limit });
  if (all.length === 0) throw unknownFile(path);
  let chunks = all;
  if (symbol !== undefined) {
    chunks = all.filter((c) => c.kind !== 'file' && (c.name === symbol || qualified(c) === symbol));
    if (chunks.length === 0) throw unknownSymbol(symbol, path, all);
  }
  return {
    chunks: chunks.slice(0, MAX_SOURCE_CHUNKS),
    capped: chunks.length > MAX_SOURCE_CHUNKS,
    fileChunks: all.length,
  };
}

/**
 * Finds the chunks in the index that are closest in meaning to a file, or to one symbol of it,
 * using the vectors that are already stored, so no embedding provider is called. Each source
 * chunk is searched on its own, and a target that several sources reach keeps its best score.
 */
export async function findSimilarCode(
  store: VectorStore,
  input: SimilarCodeInput,
): Promise<SimilarCode> {
  const limit = input.limit ?? DEFAULT_SIMILAR_LIMIT;
  const minScore = input.minScore ?? DEFAULT_MIN_SCORE;
  validate(limit, minScore);

  const path = normalisePath(input.path);
  const requested = input.symbol?.trim();
  const symbol = requested === '' ? undefined : requested;
  const { chunks: sourceChunks, capped, fileChunks } = await loadSources(store, path, symbol);

  const vectors = await store.getVectors(sourceChunks.map(chunkId));
  const sources = sourceChunks.flatMap((chunk) => {
    const vector = vectors.get(chunkId(chunk));
    return vector === undefined ? [] : [{ chunk, vector }];
  });
  const sourceKeys = new Set(sources.map((s) => key(s.chunk.path, s.chunk.startLine)));

  const scope = input.scope === undefined ? '' : toDirectoryPrefix(input.scope);
  const filter: SearchFilter = {
    ...(scope === '' ? {} : { pathPrefix: scope }),
    ...(input.language === undefined ? {} : { language: input.language }),
  };
  // Hits in the source file are dropped afterwards, so they must not use up the search limit.
  const searchLimit = limit * 3 + fileChunks + SEARCH_MARGIN;

  const best = new Map<string, SimilarMatch>();
  for (const { chunk: source, vector } of sources) {
    for (const hit of await store.search(vector, searchLimit, filter)) {
      const target = hit.chunk;
      // Symbols on the same lines have the same code and score; the first one stands for them all.
      if (target.ordinal !== undefined) continue;
      const targetKey = key(target.path, target.startLine);
      if (sourceKeys.has(targetKey)) continue;
      if (input.includeSameFile !== true && target.path === path) continue;
      if (hit.score < minScore) continue;
      const score = Math.round(hit.score * 1000) / 1000;
      if ((best.get(targetKey)?.score ?? -Infinity) >= score) continue;
      best.set(targetKey, {
        path: target.path,
        language: target.language,
        name: target.name,
        kind: target.kind,
        ...(target.parent === undefined ? {} : { parent: target.parent }),
        startLine: target.startLine,
        endLine: target.endLine,
        score,
        similarTo: {
          name: source.name,
          ...(source.parent === undefined ? {} : { parent: source.parent }),
          startLine: source.startLine,
          endLine: source.endLine,
        },
      });
    }
  }

  const ranked = [...best.values()].sort(
    (a, b) =>
      b.score - a.score ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
      a.startLine - b.startLine,
  );
  const matches = ranked.slice(0, limit);
  return {
    path,
    ...(symbol === undefined ? {} : { symbol }),
    sources: sources.length,
    matches,
    total: ranked.length,
    truncated: ranked.length > matches.length || capped,
    minScore,
  };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function describeMatch(match: SimilarMatch): string {
  const name = qualified(match);
  const label = name === '' ? match.kind : `${match.kind} ${name}`;
  const like = qualified(match.similarTo);
  const source = `${like === '' ? '' : `${like} `}${match.similarTo.startLine}-${match.similarTo.endLine}`;
  return `  ${match.score.toFixed(3)}  ${match.path}:${match.startLine}-${match.endLine}  ${label} (like ${source})`;
}

/** Renders the similar code as text for the terminal and for MCP clients. */
export function formatSimilarCode(result: SimilarCode): string {
  const subject = result.symbol === undefined ? result.path : `${result.symbol} in ${result.path}`;
  const lines = [
    `Similar to ${subject}: ${plural(result.sources, 'chunk')} compared, min score ${result.minScore}`,
  ];
  if (result.sources === 0) {
    lines.push('No stored vectors were found for this file, so nothing could be compared.');
  } else if (result.matches.length === 0) {
    lines.push(`Nothing else in the index reaches the min score of ${result.minScore}.`);
  } else {
    lines.push(`Matches (${result.matches.length} of ${result.total}):`);
    lines.push(...result.matches.map(describeMatch));
  }
  if (result.truncated) {
    lines.push(
      `... truncated: at most ${MAX_SOURCE_CHUNKS} chunks of the file are compared, and the list is cut to the limit`,
    );
  }
  lines.push(SIMILAR_NOTE);
  return lines.join('\n');
}
