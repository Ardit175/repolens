import { isTestFile } from './affected-tests.js';
import type { Chunk } from './chunker/types.js';
import { toDirectoryPrefix } from './deps.js';
import { isSymbol } from './members.js';
import { chunkId } from './store/ids.js';
import type { SearchFilter, VectorStore } from './store/types.js';

export interface DuplicateCodeInput {
  /** Only chunks under this directory. Empty means the whole index. */
  pathPrefix?: string;
  /** Only chunks of this language, e.g. `typescript`. */
  language?: string;
  /** Compare chunks of test files too. Skipped by default, as sources and as matches. */
  includeTests?: boolean;
  /** Lowest cosine similarity of a pair, 0..1. */
  minScore?: number;
  /** How many groups to return, 1..MAX_DUPLICATE_GROUPS. */
  limit?: number;
}

export interface DuplicateMember {
  path: string;
  language: Chunk['language'];
  name?: string;
  kind: Chunk['kind'];
  parent?: string;
  startLine: number;
  endLine: number;
}

export interface DuplicateGroup {
  /** Ordered by path then start line, cut to MAX_GROUP_MEMBERS. */
  members: DuplicateMember[];
  /** Chunks in the group, counted before the cut to MAX_GROUP_MEMBERS. */
  size: number;
  /** Best pair score inside the group, rounded to 3 decimals. */
  topScore: number;
  /** Weakest pair score inside the group, rounded to 3 decimals. */
  lowScore: number;
}

export interface DuplicateCode {
  /** Ordered by top score, then size, then first member, cut to the limit. */
  groups: DuplicateGroup[];
  /** Groups found, counted before the cut to the limit. */
  total: number;
  /** Distinct pairs of chunks at or above `minScore`. */
  pairs: number;
  /** Chunks that were compared, which means they have a stored vector. */
  scanned: number;
  /** True when `total` is larger than `groups.length`, or the scan cap was hit. */
  truncated: boolean;
  minScore: number;
}

export const DEFAULT_DUPLICATE_LIMIT = 20;
export const MAX_DUPLICATE_GROUPS = 50;
export const DEFAULT_DUPLICATE_MIN_SCORE = 0.95;
/** Most chunks that are compared. */
export const MAX_SCANNED_CHUNKS = 2000;
/** Most members listed per group. */
export const MAX_GROUP_MEMBERS = 20;

const CHUNKS_PER_FILE = 1000;
/** Nearest neighbours read per chunk, not counting the chunk itself. */
const NEIGHBOURS = 10;
const DUPLICATE_NOTE =
  'Scores come from embeddings, so a high score means near-identical meaning; read both before merging them.';

function validate(limit: number, minScore: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_DUPLICATE_GROUPS) {
    throw new RangeError(`limit must be an integer from 1 to ${MAX_DUPLICATE_GROUPS}`);
  }
  if (!Number.isFinite(minScore) || minScore < 0 || minScore > 1) {
    throw new RangeError('min_score must be a number from 0 to 1');
  }
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The symbols to compare, in path order. Fallback `file` chunks are left out, and so are `members`
 * chunks, since short lists of fields look alike without being copies, and test files unless asked
 * for. Stops at MAX_SCANNED_CHUNKS.
 */
async function loadCandidates(
  store: VectorStore,
  prefix: string,
  input: DuplicateCodeInput,
): Promise<{ chunks: Chunk[]; capped: boolean }> {
  const indexed = await store.listIdsByPath();
  const paths = [...indexed.keys()]
    .filter((path) => path.startsWith(prefix))
    .filter((path) => input.includeTests === true || !isTestFile(path))
    .sort(compare);
  const chunks: Chunk[] = [];
  for (const path of paths) {
    const found = await store.findChunks({
      path,
      ...(input.language === undefined ? {} : { language: input.language }),
      limit: CHUNKS_PER_FILE,
    });
    for (const chunk of found) {
      // Symbols on the same lines have the same code, so only the first one is compared.
      if (!isSymbol(chunk) || chunk.ordinal !== undefined) continue;
      if (chunks.length >= MAX_SCANNED_CHUNKS) return { chunks, capped: true };
      chunks.push(chunk);
    }
  }
  return { chunks, capped: false };
}

/** Connected components of the pair graph, found with a small union-find over chunk ids. */
function connectedGroups(pairs: Map<string, { a: string; b: string; score: number }>) {
  const parent = new Map<string, string>();
  const root = (id: string): string => {
    let current = id;
    let next = parent.get(current);
    while (next !== undefined && next !== current) {
      // Each step points a chunk past its parent, so a long chain of pairs is walked only once.
      const above = parent.get(next) ?? next;
      parent.set(current, above);
      current = above;
      next = parent.get(current);
    }
    return current;
  };
  for (const { a, b } of pairs.values()) {
    parent.set(root(a), root(b));
  }
  const groups = new Map<string, { ids: Set<string>; scores: number[] }>();
  for (const { a, b, score } of pairs.values()) {
    const key = root(a);
    const group = groups.get(key) ?? { ids: new Set<string>(), scores: [] };
    group.ids.add(a).add(b);
    group.scores.push(score);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function toMember(chunk: Chunk): DuplicateMember {
  return {
    path: chunk.path,
    language: chunk.language,
    name: chunk.name,
    kind: chunk.kind,
    ...(chunk.parent === undefined ? {} : { parent: chunk.parent }),
    startLine: chunk.startLine,
    endLine: chunk.endLine,
  };
}

function byLocation(a: DuplicateMember, b: DuplicateMember): number {
  return compare(a.path, b.path) || a.startLine - b.startLine;
}

/**
 * Finds groups of near-duplicate chunks across the index, using the vectors that are already
 * stored, so no embedding provider is called. Each chunk is searched for its nearest neighbours,
 * every pair at or above `minScore` is kept once, and pairs that share a chunk form one group.
 */
export async function findDuplicateCode(
  store: VectorStore,
  input: DuplicateCodeInput,
): Promise<DuplicateCode> {
  const limit = input.limit ?? DEFAULT_DUPLICATE_LIMIT;
  const minScore = input.minScore ?? DEFAULT_DUPLICATE_MIN_SCORE;
  validate(limit, minScore);

  const prefix = input.pathPrefix === undefined ? '' : toDirectoryPrefix(input.pathPrefix);
  const { chunks, capped } = await loadCandidates(store, prefix, input);

  const vectors = await store.getVectors(chunks.map(chunkId));
  const candidates = new Map<string, Chunk>();
  const queries: { id: string; vector: number[] }[] = [];
  for (const chunk of chunks) {
    const id = chunkId(chunk);
    const vector = vectors.get(id);
    if (vector === undefined) continue;
    candidates.set(id, chunk);
    queries.push({ id, vector });
  }

  const filter: SearchFilter = {
    ...(prefix === '' ? {} : { pathPrefix: prefix }),
    ...(input.language === undefined ? {} : { language: input.language }),
  };
  const pairs = new Map<string, { a: string; b: string; score: number }>();
  for (const { id, vector } of queries) {
    for (const hit of await store.search(vector, NEIGHBOURS + 1, filter)) {
      const other = chunkId(hit.chunk);
      if (other === id || !candidates.has(other) || hit.score < minScore) continue;
      const [a, b] = id < other ? [id, other] : [other, id];
      const pairKey = `${a}\n${b}`;
      const score = Math.round(hit.score * 1000) / 1000;
      if ((pairs.get(pairKey)?.score ?? -Infinity) >= score) continue;
      pairs.set(pairKey, { a, b, score });
    }
  }

  const ranked = connectedGroups(pairs)
    .map(({ ids, scores }): DuplicateGroup => {
      const members = [...ids].map((id) => toMember(candidates.get(id) as Chunk));
      members.sort(byLocation);
      return {
        members: members.slice(0, MAX_GROUP_MEMBERS),
        size: members.length,
        topScore: Math.max(...scores),
        lowScore: Math.min(...scores),
      };
    })
    .sort(
      (a, b) =>
        b.topScore - a.topScore ||
        b.size - a.size ||
        byLocation(a.members[0] as DuplicateMember, b.members[0] as DuplicateMember),
    );
  const groups = ranked.slice(0, limit);
  return {
    groups,
    total: ranked.length,
    pairs: pairs.size,
    scanned: queries.length,
    truncated: ranked.length > groups.length || capped,
    minScore,
  };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function describeMember(member: DuplicateMember): string {
  const name = member.name ?? '';
  const qualified = member.parent === undefined ? name : `${member.parent}.${name}`;
  const label = qualified === '' ? member.kind : `${member.kind} ${qualified}`;
  return `  ${member.path}:${member.startLine}-${member.endLine}  ${label}`;
}

function describeGroup(group: DuplicateGroup, index: number): string[] {
  const range =
    group.topScore === group.lowScore
      ? group.topScore.toFixed(3)
      : `${group.lowScore.toFixed(3)}-${group.topScore.toFixed(3)}`;
  const lines = [`Group ${index + 1}: ${plural(group.size, 'chunk')}, score ${range}`];
  lines.push(...group.members.map(describeMember));
  if (group.size > group.members.length) {
    lines.push(`  ... and ${group.size - group.members.length} more`);
  }
  return lines;
}

/** Renders the duplicate code as text for the terminal and for MCP clients. */
export function formatDuplicateCode(result: DuplicateCode): string {
  const lines = [
    `Duplicate code: ${plural(result.total, 'group')} (${plural(result.pairs, 'pair')}) among ${result.scanned} chunks, min score ${result.minScore}`,
  ];
  if (result.scanned === 0) {
    lines.push('No chunks with stored vectors matched the filter, so nothing could be compared.');
  } else if (result.groups.length === 0) {
    lines.push(`No pair of chunks reaches the min score of ${result.minScore}.`);
  } else {
    result.groups.forEach((group, index) => lines.push(...describeGroup(group, index)));
  }
  if (result.truncated) {
    lines.push(
      `... truncated: at most ${MAX_SCANNED_CHUNKS} chunks are compared, the list is cut to the group limit, and at most ${MAX_GROUP_MEMBERS} members are shown per group`,
    );
  }
  lines.push(DUPLICATE_NOTE);
  return lines.join('\n');
}
