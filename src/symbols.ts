import type { Chunk, SymbolKind } from './chunker/types.js';
import { compare } from './map/links.js';
import { isSymbol } from './members.js';
import type { ChunkQuery, VectorStore } from './store/types.js';

const FIND_LIMIT = 1000;
const MAX_AMBIGUOUS_LISTED = 10;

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

/**
 * The symbols among the chunks that match `query`, at most `limit`. The store cannot leave out the
 * other chunks, so it is asked for more and the cut is made afterwards: a `members` chunk never
 * takes the place of a symbol.
 */
export async function findSymbols(
  store: VectorStore,
  query: Omit<ChunkQuery, 'limit'>,
  limit = FIND_LIMIT,
): Promise<Chunk[]> {
  const chunks = await store.findChunks({ ...query, limit: FIND_LIMIT });
  return chunks.filter(isSymbol).slice(0, limit);
}

export async function resolveDefinition(
  store: VectorStore,
  query: { name: string; parent?: string },
  filePath: string | undefined,
  /** Only symbols of these kinds count, for callers that need a type rather than any symbol. */
  kinds?: ReadonlySet<SymbolKind>,
): Promise<{ chunk: Chunk; overloads: number }> {
  const named = await findSymbols(store, {
    name: query.name,
    ...(query.parent === undefined ? {} : { parent: query.parent }),
    ...(filePath === undefined ? {} : { path: filePath }),
  });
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
