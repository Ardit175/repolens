import type { Chunk } from '../chunker/types.js';

export interface StoredChunk {
  /** Deterministic id, see `chunkId`. */
  id: string;
  vector: number[];
  chunk: Chunk;
}

export interface SearchFilter {
  /**
   * Only chunks under this directory, written with a trailing slash (`src/`). Stores match whole
   * directories, so a prefix without the slash matches nothing; callers use `toDirectoryPrefix`.
   */
  pathPrefix?: string;
  language?: string;
}

export interface SearchHit {
  chunk: Chunk;
  /** Cosine similarity, higher is closer. */
  score: number;
}

export interface ChunkQuery extends SearchFilter {
  /** Exact POSIX path of the file. */
  path?: string;
  /** Exact symbol name. */
  name?: string;
  /** Exact name of the parent symbol, such as the class of a method. */
  parent?: string;
  /** Maximum number of chunks to return. Defaults to 100. */
  limit?: number;
}

export interface VectorStore {
  /** Creates the collection if needed. Throws if it exists with other dimensions. */
  ensureCollection(dimensions: number): Promise<void>;
  /** Inserts items, replacing any item with the same id. */
  upsert(items: StoredChunk[]): Promise<void>;
  deleteByPath(path: string): Promise<void>;
  /** Maps each indexed path to the ids of its chunks (see `chunkId`), for incremental re-index. */
  listIdsByPath(): Promise<Map<string, string[]>>;
  search(vector: number[], limit: number, filter?: SearchFilter): Promise<SearchHit[]>;
  /**
   * Looks chunks up by exact path, name or parent, optionally narrowed by `pathPrefix` and
   * `language`. Filters apply before `limit`. Ordered by path then start line.
   */
  findChunks(query: ChunkQuery): Promise<Chunk[]>;
  /**
   * Returns the stored vectors of the given chunk ids (see `chunkId`). Ids that are not stored are
   * left out of the map.
   */
  getVectors(ids: string[]): Promise<Map<string, number[]>>;
  count(): Promise<number>;
  /** Vector size of the collection, or undefined when the collection does not exist yet. */
  dimensions(): Promise<number | undefined>;
}
