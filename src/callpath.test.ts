import { describe, expect, it, vi } from 'vitest';
import type { Chunk } from './chunker/types.js';
import {
  formatCallPaths,
  getCallPaths,
  MAX_VISITED_NAMES,
  type CallPathInput,
  type CallPaths,
} from './callpath.js';
import { AmbiguousSymbolError, SymbolNotFoundError } from './context.js';
import { InMemoryGraphStore } from './graph/store.js';
import type { GraphEdge } from './graph/types.js';
import { chunkId, InMemoryVectorStore } from './store/index.js';

interface SymbolSpec {
  name: string;
  parent?: string;
  line?: number;
}

interface CallSpec {
  path: string;
  from: string;
  target: string;
  line: number;
  fromParent?: string;
}

/** Defined symbols per file, plus call edges. */
async function setup(files: Record<string, SymbolSpec[]>, calls: CallSpec[]) {
  const store = new InMemoryVectorStore();
  await store.ensureCollection(2);
  for (const [path, symbols] of Object.entries(files)) {
    const chunks: Chunk[] = symbols.map((s) => ({
      path,
      language: 'typescript',
      name: s.name,
      kind: s.parent === undefined ? 'function' : 'method',
      ...(s.parent === undefined ? {} : { parent: s.parent }),
      startLine: s.line ?? 1,
      endLine: (s.line ?? 1) + 5,
      content: `code of ${s.name}`,
      hash: `${path}:${s.parent ?? ''}.${s.name}`,
    }));
    await store.upsert(chunks.map((chunk) => ({ id: chunkId(chunk), chunk, vector: [1, 0] })));
  }
  const graph = new InMemoryGraphStore();
  const byPath = new Map<string, GraphEdge[]>();
  for (const call of calls) {
    const edge: GraphEdge = {
      path: call.path,
      language: 'typescript',
      kind: 'call',
      target: call.target,
      from: call.from,
      ...(call.fromParent === undefined ? {} : { fromParent: call.fromParent }),
      line: call.line,
    };
    byPath.set(call.path, [...(byPath.get(call.path) ?? []), edge]);
  }
  for (const [path, edges] of byPath) await graph.replaceFile(path, 'h', edges);
  return { store, graph };
}

const call = (path: string, from: string, target: string, line: number): CallSpec => ({
  path,
  from,
  target,
  line,
});

async function run(
  files: Record<string, SymbolSpec[]>,
  calls: CallSpec[],
  input: CallPathInput,
): Promise<CallPaths> {
  const { store, graph } = await setup(files, calls);
  return getCallPaths(store, graph, input);
}

const names = (result: CallPaths) => result.paths.map((path) => path.map((hop) => hop.callee));

const chainFiles = {
  'src/a.ts': [{ name: 'handleRequest' }, { name: 'validate', line: 10 }],
  'src/b.ts': [{ name: 'writeAudit', line: 40 }],
};
const chainCalls = [
  call('src/a.ts', 'handleRequest', 'validate', 3),
  call('src/a.ts', 'validate', 'writeAudit', 12),
];

describe('getCallPaths', () => {
  it('finds a direct call as a path of depth 1', async () => {
    const result = await run(chainFiles, chainCalls, { from: 'validate', to: 'writeAudit' });
    expect(result).toMatchObject({
      found: true,
      depth: 1,
      to: 'writeAudit',
      truncated: false,
      from: { path: 'src/a.ts', name: 'validate', startLine: 10 },
    });
    expect(result.paths).toEqual([
      [
        {
          caller: 'validate',
          callee: 'writeAudit',
          path: 'src/a.ts',
          line: 12,
          defined: true,
          definition: { path: 'src/b.ts', line: 40 },
        },
      ],
    ]);
  });

  it('follows several calls and records each call site', async () => {
    const result = await run(chainFiles, chainCalls, { from: 'handleRequest', to: 'writeAudit' });
    expect(result.depth).toBe(2);
    expect(names(result)).toEqual([['validate', 'writeAudit']]);
    expect(result.paths[0]!.map((hop) => [hop.caller, hop.path, hop.line])).toEqual([
      ['handleRequest', 'src/a.ts', 3],
      ['validate', 'src/a.ts', 12],
    ]);
    expect(formatCallPaths(result)).toContain(
      'handleRequest → validate (src/a.ts:3) → writeAudit (src/a.ts:12)',
    );
  });

  it('returns only the shortest paths, several of them up to limit', async () => {
    const calls = [
      call('src/a.ts', 'start', 'left', 1),
      call('src/a.ts', 'start', 'right', 2),
      call('src/a.ts', 'start', 'mid', 3),
      call('src/a.ts', 'left', 'goal', 4),
      call('src/a.ts', 'right', 'goal', 5),
      call('src/a.ts', 'mid', 'deep', 6),
      call('src/a.ts', 'deep', 'goal', 7),
    ];
    const files = { 'src/a.ts': [{ name: 'start' }, { name: 'goal' }] };
    const all = await run(files, calls, { from: 'start', to: 'goal' });
    expect(names(all)).toEqual([
      ['left', 'goal'],
      ['right', 'goal'],
    ]);
    const one = await run(files, calls, { from: 'start', to: 'goal', limit: 1 });
    expect(names(one)).toEqual([['left', 'goal']]);
  });

  it('ends on cycles and still finds the way out', async () => {
    const calls = [
      call('src/a.ts', 'a', 'b', 1),
      call('src/a.ts', 'b', 'a', 2),
      call('src/a.ts', 'b', 'c', 3),
      call('src/a.ts', 'c', 'b', 4),
      call('src/a.ts', 'c', 'goal', 5),
    ];
    const files = { 'src/a.ts': [{ name: 'a' }, { name: 'goal' }] };
    const found = await run(files, calls, { from: 'a', to: 'goal', maxDepth: 8 });
    expect(names(found)).toEqual([['b', 'c', 'goal']]);
    const lost = await run(files, calls.slice(0, 4), { from: 'a', to: 'goal', maxDepth: 8 });
    expect(lost).toMatchObject({ found: false, paths: [], depth: 0, visited: 3 });
  });

  it('reports no path within maxDepth as found: false', async () => {
    const result = await run(chainFiles, chainCalls, {
      from: 'handleRequest',
      to: 'writeAudit',
      maxDepth: 1,
    });
    expect(result).toMatchObject({ found: false, paths: [], maxDepth: 1 });
    const text = formatCallPaths(result);
    expect(text).toContain('No call path from handleRequest to writeAudit within 1 call');
    expect(text).toContain('matched by name only');
  });

  it('resolves Parent.name for the start and the target', async () => {
    const files = {
      'src/a.ts': [
        { name: 'run', parent: 'Runner' },
        { name: 'run', parent: 'Other', line: 20 },
      ],
      'src/b.ts': [{ name: 'save', parent: 'Repo' }],
    };
    const calls = [
      { ...call('src/a.ts', 'run', 'save', 3), fromParent: 'Runner' },
      { ...call('src/a.ts', 'run', 'save', 24), fromParent: 'Other' },
    ];
    const result = await run(files, calls, { from: 'Other.run', to: 'Repo.save' });
    expect(result.from).toMatchObject({ name: 'run', parent: 'Other', startLine: 20 });
    expect(result.paths[0]![0]).toMatchObject({ callee: 'save', callerParent: 'Runner', line: 3 });
    expect(formatCallPaths(result)).toContain('Other.run → save (src/a.ts:3)');
  });

  it('reports ambiguous and undefined callees', async () => {
    const files = {
      'src/a.ts': [{ name: 'start' }],
      'src/b.ts': [{ name: 'log' }],
      'src/c.ts': [{ name: 'log' }],
    };
    const calls = [call('src/a.ts', 'start', 'log', 1), call('src/a.ts', 'start', 'print', 2)];
    const log = await run(files, calls, { from: 'start', to: 'log' });
    expect(log.paths[0]![0]).toMatchObject({ defined: true, ambiguous: 2 });
    expect(log.paths[0]![0]!.definition).toBeUndefined();
    const print = await run(files, calls, { from: 'start', to: 'print' });
    expect(print.paths[0]![0]).toMatchObject({ defined: false });
    expect(formatCallPaths(print)).toContain('print: no definition in the index');
  });

  it('needs a path when the start is defined in several files', async () => {
    const files = { 'src/a.ts': [{ name: 'main' }], 'src/b.ts': [{ name: 'main' }] };
    const calls = [call('src/b.ts', 'main', 'goal', 2)];
    const { store, graph } = await setup(files, calls);
    await expect(getCallPaths(store, graph, { from: 'main', to: 'goal' })).rejects.toBeInstanceOf(
      AmbiguousSymbolError,
    );
    const picked = await getCallPaths(store, graph, {
      from: 'main',
      to: 'goal',
      path: './src/b.ts',
    });
    expect(picked.found).toBe(true);
    expect(picked.from.path).toBe('src/b.ts');
  });

  it('throws SymbolNotFoundError for an unknown start or target', async () => {
    const { store, graph } = await setup(chainFiles, chainCalls);
    await expect(getCallPaths(store, graph, { from: 'nope', to: 'validate' })).rejects.toThrow(
      SymbolNotFoundError,
    );
    await expect(getCallPaths(store, graph, { from: 'validate', to: 'nope' })).rejects.toThrow(
      'Symbol "nope" is not indexed and nothing calls it',
    );
  });

  it('accepts a target that is only called, never defined', async () => {
    const result = await run(chainFiles, [call('src/a.ts', 'validate', 'fetch', 2)], {
      from: 'validate',
      to: 'fetch',
    });
    expect(result.found).toBe(true);
  });

  it('rejects out-of-range values and empty or equal names', async () => {
    const { store, graph } = await setup(chainFiles, chainCalls);
    const input = { from: 'handleRequest', to: 'writeAudit' };
    for (const bad of [
      { maxDepth: 0 },
      { maxDepth: 9 },
      { maxDepth: 1.5 },
      { limit: 0 },
      { limit: 11 },
      { from: ' ' },
      { to: '' },
      { to: 'handleRequest' },
    ]) {
      await expect(getCallPaths(store, graph, { ...input, ...bad })).rejects.toThrow(RangeError);
    }
  });

  it('reads each level of the search with one store query', async () => {
    const callees = Array.from({ length: 50 }, (_, i) => `callee${i}`);
    const { store, graph } = await setup({ 'src/a.ts': [{ name: 'start' }, { name: 'goal' }] }, [
      ...callees.map((name, i) => call('src/a.ts', 'start', name, i + 1)),
      ...callees.map((name, i) => call('src/b.ts', name, 'goal', i + 1)),
    ]);
    const findEdges = vi.spyOn(graph, 'findEdges');
    const result = await getCallPaths(store, graph, { from: 'start', to: 'goal' });
    expect(result.depth).toBe(2);
    expect(findEdges).toHaveBeenCalledTimes(2);
  });

  it('stops at the visited cap and says so', async () => {
    const callees = Array.from({ length: MAX_VISITED_NAMES + 100 }, (_, i) =>
      call('src/a.ts', 'start', `callee${i}`, i + 1),
    );
    const files = { 'src/a.ts': [{ name: 'start' }, { name: 'goal' }] };
    const result = await run(files, [...callees, call('src/a.ts', 'callee0', 'goal', 1)], {
      from: 'start',
      to: 'goal',
    });
    expect(result.truncated).toBe(true);
    expect(result.visited).toBe(MAX_VISITED_NAMES);
    expect(result.found).toBe(true);
    expect(formatCallPaths(result)).toContain(`stopped after ${MAX_VISITED_NAMES} names`);
    const lost = await run(files, callees, { from: 'start', to: 'goal' });
    expect(lost.found).toBe(false);
    expect(formatCallPaths(lost)).toContain('stopped after');
  });
});
