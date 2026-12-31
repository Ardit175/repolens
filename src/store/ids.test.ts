import { describe, expect, it } from 'vitest';
import type { Chunk } from '../chunker/types.js';
import { chunkId } from './ids.js';

const chunk: Chunk = {
  path: 'src/a.ts',
  language: 'typescript',
  name: 'run',
  kind: 'function',
  startLine: 3,
  endLine: 5,
  content: 'x',
  hash: 'abc',
};

describe('chunkId', () => {
  it('keeps the ids of existing indexes, so an upgrade embeds nothing again', () => {
    expect(chunkId(chunk)).toBe('39faba9b-fe25-15de-8ff3-a2d132c4b898');
  });

  it('tells symbols on the same lines apart by their ordinal', () => {
    const ids = [chunk, { ...chunk, ordinal: 1 }, { ...chunk, ordinal: 2 }].map(chunkId);
    expect(new Set(ids).size).toBe(3);
  });
});
