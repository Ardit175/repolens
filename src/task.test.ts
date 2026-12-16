import { describe, expect, it } from 'vitest';
import { chunkFile } from './chunker/index.js';
import { InMemoryGraphStore } from './graph/store.js';
import type { GraphEdge } from './graph/types.js';
import { loadFileLinks } from './map/links.js';
import { chunkId, InMemoryVectorStore } from './store/index.js';
import {
  DEFAULT_TASK_FILES,
  formatTaskContext,
  getTaskContext,
  MAX_MATCHES_PER_FILE,
  MAX_TASK_FILES,
  MAX_TASK_TESTS,
  type TaskContext,
  type TaskContextInput,
} from './task.js';
import { FakeEmbeddingProvider } from './testing.js';

interface Layout {
  /** Path to source text; the language comes from the extension. */
  sources: Record<string, string>;
  /** Imports as [path, module, line]; the line defaults to 1. */
  imports?: Array<[string, string, number?]>;
}

const AUTH = `export class AuthService {
  login(user: string): boolean {
    return user.length > 0;
  }
}
`;
const DB = `export function openDatabase(url: string) {
  return { url };
}
`;
const LIMITER = `export function rateLimit(user: string): boolean {
  return user.length > 0;
}
`;
const PY = `def login_audit(rows):
    return len(rows)
`;

async function setup(layout: Layout) {
  const store = new InMemoryVectorStore();
  const embeddings = new FakeEmbeddingProvider();
  await store.ensureCollection(embeddings.dimensions);
  for (const [path, source] of Object.entries(layout.sources)) {
    const language = path.endsWith('.py') ? 'python' : 'typescript';
    const chunks = await chunkFile(path, language, source);
    const vectors = await embeddings.embed(chunks.map((chunk) => chunk.content));
    await store.upsert(
      chunks.map((chunk, i) => ({ id: chunkId(chunk), chunk, vector: vectors[i]! })),
    );
  }
  embeddings.calls = 0;
  const graph = new InMemoryGraphStore();
  const byPath = new Map<string, GraphEdge[]>();
  for (const [path, module, line] of layout.imports ?? []) {
    const edge: GraphEdge = {
      path,
      language: 'typescript',
      kind: 'import',
      target: '*',
      module,
      line: line ?? 1,
    };
    byPath.set(path, [...(byPath.get(path) ?? []), edge]);
  }
  for (const [path, edges] of byPath) await graph.replaceFile(path, 'h', edges);
  return { store, graph, embeddings };
}

async function run(layout: Layout, input: TaskContextInput): Promise<TaskContext> {
  const { store, graph, embeddings } = await setup(layout);
  return getTaskContext(store, graph, embeddings, input);
}

const base: Layout = {
  sources: {
    'src/auth.ts': AUTH,
    'src/db.ts': DB,
    'src/limiter.ts': LIMITER,
    'src/auth.test.ts': AUTH.replace('AuthService', 'AuthServiceTest'),
    'scripts/audit.py': PY,
  },
  imports: [
    ['src/auth.ts', './db', 5],
    ['src/auth.ts', './db', 2],
    ['src/auth.ts', './limiter', 1],
    ['src/auth.test.ts', './auth', 1],
  ],
};

describe('getTaskContext', () => {
  it('groups hits by file in search order and reports counts', async () => {
    const context = await run(base, { query: 'login user rate limit' });
    expect(context.query).toBe('login user rate limit');
    const paths = context.files.map((file) => file.path);
    expect(new Set(paths)).toEqual(
      new Set(['src/auth.ts', 'src/limiter.ts', 'src/db.ts', 'scripts/audit.py']),
    );
    expect(paths).toHaveLength(4);
    expect(context.counts.files).toBe(4);
    expect(context.counts.hits).toBeGreaterThanOrEqual(4);
    expect(context.truncated).toBe(false);
    const auth = context.files.find((file) => file.path === 'src/auth.ts')!;
    expect(auth.language).toBe('typescript');
    expect(auth.matches.every((m) => m.startLine >= 1 && m.endLine >= m.startLine)).toBe(true);
    expect(auth.matches.some((m) => m.parent === 'AuthService' && m.name === 'login')).toBe(true);
    expect(context.files.find((file) => file.path === 'scripts/audit.py')!.language).toBe('python');
  });

  it('cuts the files to the requested number and marks the result truncated', async () => {
    const context = await run(base, { query: 'login user rate limit', files: 2 });
    expect(context.files).toHaveLength(2);
    expect(context.counts.files).toBe(4);
    expect(context.truncated).toBe(true);
  });

  it('caps the matches per file and keeps the full count', async () => {
    const many = Array.from(
      { length: MAX_MATCHES_PER_FILE + 2 },
      (_, i) => `export function token${i}() {\n  return 'token';\n}\n`,
    ).join('\n');
    const context = await run({ sources: { 'src/tokens.ts': many } }, { query: 'token' });
    const file = context.files[0]!;
    expect(file.matches).toHaveLength(MAX_MATCHES_PER_FILE);
    expect(file.matchCount).toBe(MAX_MATCHES_PER_FILE + 2);
    expect(context.counts.hits).toBe(MAX_MATCHES_PER_FILE + 2);
    expect(context.counts.files).toBe(1);
  });

  it('puts a file with a symbol named in the query first', async () => {
    const layout: Layout = {
      sources: {
        ...base.sources,
        'src/session.ts': 'export function refreshSession() {\n  return 1;\n}\n',
      },
    };
    const context = await run(layout, { query: 'refreshSession' });
    expect(context.files[0]!.path).toBe('src/session.ts');
    expect(context.files[0]!.matches[0]).toMatchObject({ name: 'refreshSession', nameMatch: true });
    const semantic = await run(layout, { query: 'refreshSession', mode: 'semantic' });
    expect(semantic.files.flatMap((file) => file.matches).some((m) => m.nameMatch)).toBe(false);
  });

  it('leaves test files out by default and lists them with includeTests', async () => {
    const without = await run(base, { query: 'login user' });
    expect(without.files.map((file) => file.path)).not.toContain('src/auth.test.ts');
    const withTests = await run(base, { query: 'login user', includeTests: true });
    expect(withTests.files.map((file) => file.path)).toContain('src/auth.test.ts');
  });

  it('does not ask for affected tests of a test file', async () => {
    const layout: Layout = { sources: { 'src/auth.test.ts': AUTH } };
    const context = await run(layout, { query: 'login user', includeTests: true });
    expect(context.files.map((file) => file.path)).toEqual(['src/auth.test.ts']);
    expect(context.tests).toEqual([]);
    expect(context.counts.tests).toBe(0);
  });

  it('counts importers and imports without counting test importers', async () => {
    const context = await run(base, { query: 'login user rate limit' });
    const byPath = new Map(context.files.map((file) => [file.path, file]));
    expect(byPath.get('src/auth.ts')).toMatchObject({ importers: 0, imports: 2 });
    expect(byPath.get('src/db.ts')).toMatchObject({ importers: 1, imports: 0 });
    expect(byPath.get('src/limiter.ts')).toMatchObject({ importers: 1, imports: 0 });
  });

  it('links only selected files, with the lowest line per pair, sorted', async () => {
    const context = await run(base, { query: 'login user rate limit' });
    expect(context.links).toEqual([
      { from: 'src/auth.ts', to: 'src/db.ts', line: 2, module: './db' },
      { from: 'src/auth.ts', to: 'src/limiter.ts', line: 1, module: './limiter' },
    ]);
    const onlyAuth = await run(base, { query: 'AuthService.login', path: 'src', files: 1 });
    expect(onlyAuth.files.map((file) => file.path)).toEqual(['src/auth.ts']);
    expect(onlyAuth.links).toEqual([]);
  });

  it('lists the tests to run with their reasons', async () => {
    const context = await run(base, { query: 'AuthService.login', files: 4 });
    expect(context.tests).toEqual([
      { path: 'src/auth.test.ts', reason: 'imports src/auth.ts directly' },
    ]);
    expect(context.counts.tests).toBe(1);
    expect(context.truncated).toBe(false);
  });

  it('cuts the tests to MAX_TASK_TESTS and marks the result truncated', async () => {
    const sources: Record<string, string> = { 'src/auth.ts': AUTH };
    const imports: Array<[string, string]> = [];
    for (let i = 0; i < MAX_TASK_TESTS + 2; i++) {
      sources[`src/auth.${i}.test.ts`] = `export const t${i} = 1;\n`;
      imports.push([`src/auth.${i}.test.ts`, './auth']);
    }
    const context = await run({ sources, imports }, { query: 'AuthService.login' });
    expect(context.tests).toHaveLength(MAX_TASK_TESTS);
    expect(context.counts.tests).toBe(MAX_TASK_TESTS + 2);
    expect(context.truncated).toBe(true);
  });

  it('applies the path and language filters', async () => {
    const inScripts = await run(base, { query: 'login user rate limit', path: 'scripts' });
    expect(inScripts.files.map((file) => file.path)).toEqual(['scripts/audit.py']);
    const python = await run(base, { query: 'login user rate limit', language: 'python' });
    expect(python.files.map((file) => file.path)).toEqual(['scripts/audit.py']);
  });

  it('returns an empty result for an empty index without reading the graph', async () => {
    const { store, embeddings } = await setup({ sources: {} });
    const graph = new InMemoryGraphStore();
    graph.findEdges = () => {
      throw new Error('graph must not be read');
    };
    const context = await getTaskContext(store, graph, embeddings, { query: ' add logging ' });
    expect(context).toEqual({
      query: 'add logging',
      files: [],
      links: [],
      tests: [],
      counts: { hits: 0, files: 0, tests: 0 },
      truncated: false,
    });
  });

  it('uses links that were loaded earlier', async () => {
    const { store, graph, embeddings } = await setup(base);
    const links = await loadFileLinks(store, graph);
    let reads = 0;
    const findEdges = graph.findEdges.bind(graph);
    graph.findEdges = (query) => {
      reads++;
      return findEdges(query);
    };
    const input = { query: 'login user rate limit' };
    const preloaded = await getTaskContext(store, graph, embeddings, { ...input, links });
    const withLinks = reads;
    reads = 0;
    const loaded = await getTaskContext(store, graph, embeddings, input);
    expect(reads).toBe(withLinks + 2);
    expect(preloaded).toEqual(loaded);
    expect(preloaded.links).toHaveLength(2);
    expect(preloaded.tests.map((test) => test.path)).toEqual(['src/auth.test.ts']);
  });

  it.each([
    [{ query: '' }, 'query must not be empty'],
    [{ query: '   ' }, 'query must not be empty'],
    [{ query: 'x', files: 0 }, `files must be an integer from 1 to ${MAX_TASK_FILES}`],
    [
      { query: 'x', files: MAX_TASK_FILES + 1 },
      `files must be an integer from 1 to ${MAX_TASK_FILES}`,
    ],
    [{ query: 'x', files: 1.5 }, `files must be an integer from 1 to ${MAX_TASK_FILES}`],
    [{ query: 'x', depth: 0 }, 'depth must be an integer from 1 to 5'],
    [{ query: 'x', depth: 6 }, 'depth must be an integer from 1 to 5'],
  ])('rejects %j before embedding anything', async (input, message) => {
    const { store, graph, embeddings } = await setup(base);
    await expect(getTaskContext(store, graph, embeddings, input)).rejects.toThrow(
      new RangeError(message),
    );
    expect(embeddings.calls).toBe(0);
  });

  it('defaults to DEFAULT_TASK_FILES files', async () => {
    const sources: Record<string, string> = {};
    for (let i = 0; i < DEFAULT_TASK_FILES + 2; i++) {
      sources[`src/f${i}.ts`] = `export function login${i}() {\n  return 'login';\n}\n`;
    }
    const context = await run({ sources }, { query: 'login' });
    expect(context.files).toHaveLength(DEFAULT_TASK_FILES);
    expect(context.counts.files).toBe(DEFAULT_TASK_FILES + 2);
  });
});

describe('formatTaskContext', () => {
  it('renders files, links, tests and the closing note', () => {
    const text = formatTaskContext({
      query: 'add rate limiting to login',
      files: [
        {
          path: 'src/auth.ts',
          language: 'typescript',
          matches: [
            {
              name: 'login',
              parent: 'AuthService',
              kind: 'method',
              startLine: 10,
              endLine: 30,
              score: 0.912,
              nameMatch: true,
            },
          ],
          matchCount: 3,
          importers: 1,
          imports: 1,
        },
        {
          path: 'src/db.ts',
          language: 'typescript',
          matches: [
            {
              name: 'openDatabase',
              kind: 'function',
              startLine: 1,
              endLine: 5,
              score: 0.611,
              nameMatch: false,
            },
          ],
          matchCount: 1,
          importers: 0,
          imports: 0,
        },
      ],
      links: [{ from: 'src/auth.ts', to: 'src/db.ts', line: 1, module: './db' }],
      tests: [{ path: 'src/auth.test.ts', reason: 'imports src/auth.ts directly' }],
      counts: { hits: 9, files: 7, tests: 3 },
      truncated: true,
    });
    expect(text).toBe(
      [
        'Task: add rate limiting to login',
        'Files to look at (2 of 7 matching files):',
        '1. src/auth.ts (typescript)  1 importer, imports 1 file',
        '   AuthService.login (method) lines 10-30  score 0.912, name match',
        '   ... and 2 more matches',
        '2. src/db.ts (typescript)  no importers, imports 0 files',
        '   openDatabase (function) lines 1-5  score 0.611',
        'Links between these files:',
        "  src/auth.ts imports src/db.ts  line 1  './db'",
        'Tests to run (3):',
        '  src/auth.test.ts  imports src/auth.ts directly',
        '  ... and 2 more',
        '... some results were left out because of a limit',
        'Matches come from semantic and name search; links are resolved by path and test reasons by import or name, so check name-only reasons.',
      ].join('\n'),
    );
  });

  it('prints (none) for empty lists and a singular match count', async () => {
    const context = await run({ sources: { 'src/db.ts': DB } }, { query: 'openDatabase' });
    const text = formatTaskContext(context);
    expect(text).toContain('Files to look at (1 of 1 matching file):');
    expect(text).toContain('Links between these files:\n  (none)');
    expect(text).toContain('Tests to run (0):\n  (none)');
    expect(text).not.toContain('left out');
    expect(text).not.toContain('... and');
  });

  it('explains when nothing matches', async () => {
    const context = await run({ sources: {} }, { query: 'nothing here' });
    expect(formatTaskContext(context)).toBe(
      [
        'Task: nothing here',
        'No indexed code matches this task.',
        'Try a broader query or drop the path and language filters.',
      ].join('\n'),
    );
  });
});
