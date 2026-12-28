import type { GraphEdge } from './types.js';

/** Finds the renamed import behind a name used on a line, if the name is one. */
export type FindRename = (name: string, line: number) => GraphEdge | undefined;

/**
 * Indexes the renamed imports of one file by the name they make visible. A name can be bound more
 * than once (one import per Rust module, or a Python `try` with a fallback), so the nearest import
 * above the line wins.
 */
export function findRenames(edges: readonly GraphEdge[]): FindRename {
  const byAlias = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    if (edge.kind !== 'import' || edge.alias === undefined) continue;
    byAlias.set(edge.alias, [...(byAlias.get(edge.alias) ?? []), edge]);
  }
  return (name, line) => {
    const imports = byAlias.get(name);
    return imports?.findLast((edge) => edge.line <= line) ?? imports?.[0];
  };
}
