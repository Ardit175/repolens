import type { SymbolKind } from './chunker/types.js';
import {
  checkRange,
  qualify,
  resolveDefinition,
  splitName,
  SymbolNotFoundError,
} from './context.js';
import { normalisePath } from './deps.js';
import type { GraphEdge, GraphStore } from './graph/types.js';
import type { Language } from './language.js';
import type { VectorStore } from './store/types.js';

export interface CallPathInput {
  /** Start symbol: a name, or `Parent.name` to pick a method of one class. */
  from: string;
  /** Target symbol: a name, or `Parent.name`. Calls are matched by the bare name. */
  to: string;
  /** Only the start definition in this file. Needed when `from` is defined in several files. */
  path?: string;
  /** Calls to follow, 1..MAX_CALL_PATH_DEPTH, default DEFAULT_CALL_PATH_DEPTH. */
  maxDepth?: number;
  /** Max paths to return, 1..MAX_CALL_PATH_LIMIT, default DEFAULT_CALL_PATH_LIMIT. */
  limit?: number;
}

export interface CallPathHop {
  caller: string;
  callerParent?: string;
  callee: string;
  /** File and line of the first call site of `callee` inside `caller`. */
  path: string;
  line: number;
  /** Whether an indexed symbol is named `callee`. */
  defined: boolean;
  /** Where `callee` is defined, when exactly one indexed symbol has that name. */
  definition?: { path: string; line: number };
  /** How many indexed symbols share the name, when several do. */
  ambiguous?: number;
}

export interface CallPathStart {
  path: string;
  name: string;
  parent?: string;
  kind: SymbolKind;
  language: Language | 'unknown';
  startLine: number;
  endLine: number;
}

export interface CallPaths {
  from: CallPathStart;
  to: string;
  maxDepth: number;
  /** Calls on each path, 0 when none was found. */
  depth: number;
  /** Shortest paths, each a list of hops from `from` to `to`. */
  paths: CallPathHop[][];
  found: boolean;
  /** Names reached by the search, the start included. */
  visited: number;
  /** True when the search stopped at MAX_VISITED_NAMES before it was done. */
  truncated: boolean;
}

export const DEFAULT_CALL_PATH_DEPTH = 5;
export const MAX_CALL_PATH_DEPTH = 8;
export const DEFAULT_CALL_PATH_LIMIT = 3;
export const MAX_CALL_PATH_LIMIT = 10;
export const MAX_VISITED_NAMES = 5000;

const DEFINITION_FIND_LIMIT = 50;

type CalleeInfo = Pick<CallPathHop, 'defined' | 'definition' | 'ambiguous'>;

interface Step {
  caller: string;
  callerParent?: string;
  path: string;
  line: number;
}

async function isDefinedOrCalled(
  store: VectorStore,
  graph: GraphStore,
  target: { name: string; parent?: string },
): Promise<boolean> {
  const chunks = await store.findChunks({
    name: target.name,
    ...(target.parent === undefined ? {} : { parent: target.parent }),
    limit: 1,
  });
  if (chunks.some((chunk) => chunk.kind !== 'file')) return true;
  const calls = await graph.findEdges({ kind: 'call', target: target.name, limit: 1 });
  return calls.length > 0;
}

/** Call edges of every caller in `callers`, read with one store query and grouped by caller. */
async function callsByCaller(
  graph: GraphStore,
  callers: string[],
): Promise<Map<string, GraphEdge[]>> {
  const edges = await graph.findEdges({ kind: 'call', from: callers, limit: Infinity });
  const grouped = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    if (edge.from === undefined) continue;
    const group = grouped.get(edge.from);
    if (group) group.push(edge);
    else grouped.set(edge.from, [edge]);
  }
  return grouped;
}

/**
 * Breadth-first search over call edges, with one store query per level. Nodes are bare names, because calls are matched by name
 * only: two symbols that share a name are one node. Returns, for every name reached, the steps
 * that reach it from the previous level, and the depth at which `to` was reached (0 if never).
 */
async function search(
  graph: GraphStore,
  start: string,
  to: string,
  maxDepth: number,
): Promise<{ parents: Map<string, Step[]>; depth: number; visited: number; truncated: boolean }> {
  const parents = new Map<string, Step[]>();
  const addStep = (callee: string, step: Step): void => {
    const steps = parents.get(callee);
    if (steps) steps.push(step);
    else parents.set(callee, [step]);
  };
  const seen = new Set<string>([start]);
  let frontier = [start];
  let truncated = false;
  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
    const next = new Set<string>();
    const calls = await callsByCaller(graph, frontier);
    for (const caller of frontier) {
      const first = new Map<string, Step>();
      for (const edge of calls.get(caller) ?? []) {
        if (first.has(edge.target)) continue;
        first.set(edge.target, {
          caller,
          ...(edge.fromParent === undefined ? {} : { callerParent: edge.fromParent }),
          path: edge.path,
          line: edge.line,
        });
      }
      for (const [callee, step] of first) {
        if (callee === to) {
          addStep(to, step);
          continue;
        }
        if (seen.has(callee) && !next.has(callee)) continue;
        if (!seen.has(callee)) {
          if (seen.size >= MAX_VISITED_NAMES) {
            truncated = true;
            continue;
          }
          seen.add(callee);
          next.add(callee);
        }
        addStep(callee, step);
      }
    }
    if (parents.has(to)) return { parents, depth, visited: seen.size, truncated };
    frontier = [...next].sort();
  }
  return { parents, depth: 0, visited: seen.size, truncated };
}

/** Walks the recorded steps back from `to`, giving up to `limit` distinct shortest paths. */
function collectPaths(
  parents: Map<string, Step[]>,
  start: string,
  to: string,
  limit: number,
): Array<Array<{ callee: string; step: Step }>> {
  const found: Array<Array<{ callee: string; step: Step }>> = [];
  const walk = (callee: string, tail: Array<{ callee: string; step: Step }>): void => {
    for (const step of parents.get(callee) ?? []) {
      if (found.length >= limit) return;
      const path = [{ callee, step }, ...tail];
      if (step.caller === start) found.push(path);
      else walk(step.caller, path);
    }
  };
  walk(to, []);
  return found;
}

async function describeHops(
  store: VectorStore,
  chain: Array<{ callee: string; step: Step }>,
  known: Map<string, CalleeInfo>,
): Promise<CallPathHop[]> {
  const hops: CallPathHop[] = [];
  for (const { callee, step } of chain) {
    let target = known.get(callee);
    if (target === undefined) {
      const definitions = (await store.findChunks({ name: callee, limit: DEFINITION_FIND_LIMIT }))
        .filter((chunk) => chunk.kind !== 'file')
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.startLine - b.startLine));
      const only = definitions.length === 1 ? definitions[0]! : undefined;
      target = {
        defined: definitions.length > 0,
        ...(only === undefined ? {} : { definition: { path: only.path, line: only.startLine } }),
        ...(definitions.length > 1 ? { ambiguous: definitions.length } : {}),
      };
      known.set(callee, target);
    }
    const { definition, ambiguous, defined } = target;
    hops.push({
      caller: step.caller,
      ...(step.callerParent === undefined ? {} : { callerParent: step.callerParent }),
      callee,
      path: step.path,
      line: step.line,
      defined,
      ...(definition === undefined ? {} : { definition }),
      ...(ambiguous === undefined ? {} : { ambiguous }),
    });
  }
  return hops;
}

/**
 * Finds how one symbol reaches another through calls: the shortest chains of calls from `from` to
 * `to`. Calls are matched by name only, so every symbol with the same name counts as one node and
 * a path may pass through a symbol that merely shares a name with the real callee. The search
 * stops at the shallowest depth that reaches `to`. A missing path is `found: false`, not an error.
 */
export async function getCallPaths(
  store: VectorStore,
  graph: GraphStore,
  input: CallPathInput,
): Promise<CallPaths> {
  const fromName = input.from.trim();
  const toName = input.to.trim();
  if (fromName === '') throw new RangeError('from must not be empty');
  if (toName === '') throw new RangeError('to must not be empty');
  const maxDepth = input.maxDepth ?? DEFAULT_CALL_PATH_DEPTH;
  const limit = input.limit ?? DEFAULT_CALL_PATH_LIMIT;
  checkRange('maxDepth', maxDepth, MAX_CALL_PATH_DEPTH);
  checkRange('limit', limit, MAX_CALL_PATH_LIMIT);
  const requestedPath = input.path === undefined ? '' : normalisePath(input.path);

  const { chunk } = await resolveDefinition(
    store,
    splitName(fromName),
    requestedPath === '' ? undefined : requestedPath,
  );
  const target = splitName(toName);
  if (target.name === chunk.name) {
    throw new RangeError('from and to must have different names; calls are matched by name');
  }
  if (!(await isDefinedOrCalled(store, graph, target))) {
    throw new SymbolNotFoundError(
      `Symbol "${toName}" is not indexed and nothing calls it. Use search_code to find the right name.`,
    );
  }

  const result = await search(graph, chunk.name, target.name, maxDepth);
  const chains = collectPaths(result.parents, chunk.name, target.name, limit);
  const known = new Map<string, CalleeInfo>();
  const paths: CallPathHop[][] = [];
  for (const chain of chains) paths.push(await describeHops(store, chain, known));

  return {
    from: {
      path: chunk.path,
      name: chunk.name,
      ...(chunk.parent === undefined ? {} : { parent: chunk.parent }),
      kind: chunk.kind,
      language: chunk.language,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
    },
    to: target.name,
    maxDepth,
    depth: paths.length > 0 ? result.depth : 0,
    paths,
    found: paths.length > 0,
    visited: result.visited,
    truncated: result.truncated,
  };
}

const CALL_PATH_NOTE =
  'Calls are matched by name only; a path may pass through a different symbol that shares a name.';

function describeStart(from: CallPathStart): string {
  return `${from.path}:${from.startLine}-${from.endLine}  ${qualify(from)} (${from.kind}, ${from.language})`;
}

function describePath(start: string, hops: CallPathHop[]): string {
  const steps = hops.map((hop) => `${hop.callee} (${hop.path}:${hop.line})`);
  return `  ${[start, ...steps].join(' → ')}`;
}

function describeUndefined(hops: CallPathHop[]): string[] {
  return hops
    .filter((hop) => !hop.defined)
    .map((hop) => `  ${hop.callee}: no definition in the index (external or unindexed)`);
}

/** Renders call paths as text for the terminal and for MCP clients. */
export function formatCallPaths(result: CallPaths): string {
  const calls = `${result.maxDepth} ${result.maxDepth === 1 ? 'call' : 'calls'}`;
  const from = qualify(result.from);
  const cut = result.truncated
    ? [`The search stopped after ${MAX_VISITED_NAMES} names; the paths may not be the shortest.`]
    : [];
  if (!result.found) {
    return [
      `No call path from ${from} to ${result.to} within ${calls} (${result.visited} names searched).`,
      ...cut,
      CALL_PATH_NOTE,
    ].join('\n');
  }
  const count = `${result.paths.length} ${result.paths.length === 1 ? 'path' : 'paths'}`;
  const undefinedHops = result.paths.flatMap(describeUndefined);
  return [
    describeStart(result.from),
    `${count} to ${result.to}, ${result.depth} ${result.depth === 1 ? 'call' : 'calls'} each:`,
    ...result.paths.map((hops) => describePath(from, hops)),
    ...[...new Set(undefinedHops)],
    ...cut,
    CALL_PATH_NOTE,
  ].join('\n');
}
