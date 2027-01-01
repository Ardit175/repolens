import type { Chunk, SymbolKind } from './chunker/types.js';
import { qualify, resolveDefinition, splitName } from './symbols.js';
import type { GraphEdge, GraphStore } from './graph/types.js';
import { EDGE_LIMIT } from './map/links.js';
import { ownerOfMembers } from './members.js';
import type { VectorStore } from './store/types.js';

export const TYPE_KINDS: ReadonlySet<SymbolKind> = new Set(['class', 'interface', 'type', 'enum']);

/** What it takes to recognise a type. `base` marks one that was removed from the index. */
export type TypeRef = Pick<Chunk, 'path' | 'name' | 'parent' | 'startLine'> & { base?: true };

/** The definitions of one type name. The parts of a C# partial type share one id. */
export interface NamedTypes {
  /** Every type chunk with the name, by path and line; a partial type has one per part. */
  chunks: Chunk[];
  idOf(type: TypeRef): string;
  /** The chunks that make up `type`: all parts of a partial type, else just its own. */
  partsOf(type: TypeRef): Chunk[];
  /** The `members` chunks of all those parts, by path and line. */
  membersOf(type: TypeRef): Chunk[];
}

/** Looks a type name up, reading the stores once per name. */
export type TypeIndex = (name: string) => Promise<NamedTypes>;

const FIND_LIMIT = 1000;

function identity(type: TypeRef): string {
  return `${type.path}:${qualify(type)}:${type.startLine}`;
}

/** The chunk of a declaration: the last one of that name that starts at or above its line. */
function chunkAt(chunks: Chunk[], edge: GraphEdge): Chunk | undefined {
  return chunks
    .filter((c) => c.path === edge.path && c.parent === edge.fromParent && c.startLine <= edge.line)
    .sort((a, b) => b.startLine - a.startLine)[0];
}

export function createTypeIndex(store: VectorStore, graph: GraphStore): TypeIndex {
  const load = async (name: string): Promise<NamedTypes> => {
    const named = await store.findChunks({ name, limit: FIND_LIMIT });
    const chunks = named.filter((chunk) => TYPE_KINDS.has(chunk.kind));
    // Only C# splits a type over several declarations that say so.
    const partials = chunks.some((chunk) => chunk.language === 'csharp')
      ? await graph.findEdges({ kind: 'partial', from: name, limit: EDGE_LIMIT })
      : [];
    const fullNames = new Map<string, string>();
    for (const edge of partials) {
      const chunk = chunkAt(chunks, edge);
      if (chunk !== undefined) fullNames.set(identity(chunk), edge.target);
    }
    const idOf = (type: TypeRef) => fullNames.get(identity(type)) ?? identity(type);
    const partsOf = (type: TypeRef) => chunks.filter((chunk) => idOf(chunk) === idOf(type));
    const membersOf = (type: TypeRef) => {
      const parts = new Set(partsOf(type));
      return named.filter((chunk) => {
        if (chunk.kind !== 'members') return false;
        const owner = ownerOfMembers(chunk, chunks);
        return owner !== undefined && parts.has(owner);
      });
    };
    return { chunks, idOf, partsOf, membersOf };
  };

  const cache = new Map<string, Promise<NamedTypes>>();
  return (name) => {
    const known = cache.get(name) ?? load(name);
    cache.set(name, known);
    return known;
  };
}

/**
 * Finds the one type a caller asked for by `name` or `Parent.name`. The parts of a partial type
 * count as one definition; several different types are an error that asks for a path.
 */
export async function resolveType(
  store: VectorStore,
  types: TypeIndex,
  name: string,
  path: string | undefined,
): Promise<Chunk> {
  const query = splitName(name);
  if (path === undefined) {
    const { chunks, idOf } = await types(query.name);
    const found = chunks.filter((c) => query.parent === undefined || c.parent === query.parent);
    if (found[0] !== undefined && new Set(found.map(idOf)).size === 1) return found[0];
  }
  return (await resolveDefinition(store, query, path, TYPE_KINDS)).chunk;
}
