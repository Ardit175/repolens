import { createHash } from 'node:crypto';
import type { Chunk } from '../chunker/types.js';

/**
 * Deterministic UUID-shaped id (Qdrant accepts only UUIDs or unsigned integers). The ordinal is
 * added only when there is one, so every other chunk keeps the id older versions stored it under.
 */
export function chunkId(chunk: Chunk): string {
  const ordinal = chunk.ordinal === undefined ? '' : `:${chunk.ordinal}`;
  const hex = createHash('sha256')
    .update(`${chunk.path}:${chunk.startLine}:${chunk.hash}${ordinal}`)
    .digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}
