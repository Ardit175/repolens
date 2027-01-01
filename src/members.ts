import type { Chunk } from './chunker/types.js';

/** False for the chunks that hold code without being a symbol: fallback and `members` chunks. */
export function isSymbol(chunk: Chunk): boolean {
  return chunk.kind !== 'file' && chunk.kind !== 'members';
}

/**
 * The type a `members` chunk belongs to: the last one in its file with the same name and parent that
 * starts above it. `chunks` must hold the types of that file.
 */
export function ownerOfMembers(members: Chunk, chunks: Chunk[]): Chunk | undefined {
  return chunks
    .filter(
      (chunk) =>
        isSymbol(chunk) &&
        chunk.kind !== 'method' &&
        chunk.kind !== 'function' &&
        chunk.path === members.path &&
        chunk.name === members.name &&
        chunk.parent === members.parent &&
        chunk.startLine <= members.startLine,
    )
    .sort((a, b) => b.startLine - a.startLine)[0];
}

function isSame(a: Chunk | undefined, b: Chunk): boolean {
  return a?.path === b.path && a.startLine === b.startLine && a.ordinal === b.ordinal;
}

/** The `members` chunks that continue `type`, in source order. */
export function membersOfType(type: Chunk, chunks: Chunk[]): Chunk[] {
  return chunks
    .filter((chunk) => chunk.kind === 'members' && isSame(ownerOfMembers(chunk, chunks), type))
    .sort((a, b) => a.startLine - b.startLine);
}
