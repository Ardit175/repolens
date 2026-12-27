import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildProgram, main, type Deps } from './cli.js';
import { InMemoryGraphStore } from './graph/store.js';
import { baseFileReader, diffHunks, GitError, type ChurnOptions, type FileChurn } from './git.js';
import type { HttpServeOptions } from './mcp/http.js';
import { resolveIndexName, type IndexInfo } from './indexes.js';
import type { Runtime } from './runtime.js';
import { InMemoryVectorStore } from './store/index.js';
import { FakeEmbeddingProvider } from './testing.js';
import type { WatchOptions, Watcher } from './watch.js';

let dir: string;
let out: string;
let err: string;
const io = {
  out: (s: string) => void (out += s),
  err: (s: string) => void (err += s),
};

function write(rel: string, content = 'x'): void {
  const full = path.join(dir, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
}

async function run(...args: string[]): Promise<void> {
  await main(['node', 'repolens', ...args], io);
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'repolens-cli-'));
  out = '';
  err = '';
  process.exitCode = undefined;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  process.exitCode = undefined;
});

describe('repolens index', () => {
  it('prints totals and a per-language table sorted by count', async () => {
    write('a.ts');
    write('b.ts');
    write('c.ts');
    write('d.py');
    write('e.go');
    write('e2.go');
    write('notes.xyz');
    await run('index', dir, '--dry-run');
    expect(err).toBe('');
    expect(process.exitCode).toBeUndefined();
    expect(out).toContain('Indexed 7 files');
    expect(out).toContain('Unrecognised: 1');
    const lines = out.split('\n');
    const order = ['typescript', 'go', 'python'].map((l) =>
      lines.findIndex((x) => x.startsWith(l)),
    );
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(out).toMatch(/typescript\s+3/);
  });

  it('uses the shebang for files without a known extension', async () => {
    write('tool', '#!/usr/bin/env python3\nprint(1)\n');
    write('runner', '#!/bin/bash\necho hi\n');
    write('plain', 'just text\n');
    await run('index', dir, '--dry-run');
    expect(out).toMatch(/python\s+1/);
    expect(out).toMatch(/shell\s+1/);
    expect(out).toContain('Unrecognised: 1');
  });

  it('handles an empty directory', async () => {
    await run('index', dir, '--dry-run');
    expect(out).toContain('Indexed 0 files');
    expect(out).toContain('Unrecognised: 0');
  });

  it('honours --max-file-size', async () => {
    write('small.ts', 'a');
    write('big.ts', 'a'.repeat(1000));
    await run('index', dir, '--max-file-size', '100', '--dry-run');
    expect(out).toContain('Indexed 1 file\n');
  });

  it('reports a missing path', async () => {
    await run('index', path.join(dir, 'missing'), '--dry-run');
    expect(err).toMatch(/^error: /);
    expect(process.exitCode).toBe(1);
    expect(out).toBe('');
  });

  it.each(['0', '-5', 'abc', '1.5'])('rejects --max-file-size %s', async (value) => {
    await run('index', dir, '--max-file-size', value);
    expect(err).toMatch(/^error: .*--max-file-size/);
    expect(err).toContain('positive integer');
    expect(process.exitCode).toBe(1);
  });

  it('reports a missing path argument', async () => {
    await run('index');
    expect(err).toMatch(/^error: /);
    expect(process.exitCode).toBe(1);
  });
});

describe('repolens program', () => {
  it('shows help without failing', async () => {
    await run('--help');
    expect(out).toContain('Usage: repolens');
    expect(out).toContain('index');
    expect(process.exitCode).toBeUndefined();
  });

  it('shows index help with the option', async () => {
    await run('index', '--help');
    expect(out).toContain('--max-file-size <bytes>');
  });

  it('prints the package version', async () => {
    await run('--version');
    expect(out.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('rejects unknown commands', async () => {
    await run('nope');
    expect(err).toMatch(/^error: /);
    expect(process.exitCode).toBe(1);
  });

  it('works through buildProgram().parseAsync', async () => {
    write('a.rs');
    await buildProgram(io).parseAsync(['node', 'repolens', 'index', dir, '--dry-run']);
    expect(out).toMatch(/rust\s+1/);
  });
});

describe('repolens index, search and doctor with a store', () => {
  const served: string[] = [];
  const serve = async (_runtime: Runtime, version: string) => void served.push(version);
  const httpCalls: HttpServeOptions[] = [];
  const httpRuntimes: Runtime[] = [];
  const serveHttp = async (
    runtimes: readonly Runtime[],
    _version: string,
    options: HttpServeOptions,
  ) => {
    httpCalls.push(options);
    httpRuntimes.push(...runtimes);
    const url = `http://${options.host}:${options.port}/mcp`;
    return { url, endpoints: runtimes.map(({ index }) => ({ index, url: `${url}/${index}` })) };
  };
  const watchCalls: WatchOptions[] = [];
  const watcherClosed = { count: 0 };
  const exitCodes: number[] = [];
  const exit = (code: number) => void exitCodes.push(code);
  const watch = (options: WatchOptions): Watcher => {
    watchCalls.push(options);
    return {
      idle: async () => {},
      close: async () => void watcherClosed.count++,
    };
  };
  const sigintListeners = process.listeners('SIGINT');
  afterEach(() => {
    httpCalls.length = 0;
    httpRuntimes.length = 0;
    vi.unstubAllEnvs();
    watchCalls.length = 0;
    requestedIndexes.length = 0;
    changedCalls.length = 0;
    changedResult = [];
    changedError = undefined;
    churnCalls.length = 0;
    churnResult = [];
    churnError = undefined;
    dropCalls.length = 0;
    indexInfos = [];
    dropResult = { chunks: true, graph: true };
    watcherClosed.count = 0;
    exitCodes.length = 0;
    for (const l of process.listeners('SIGINT')) {
      if (!sigintListeners.includes(l)) process.removeListener('SIGINT', l);
    }
    vi.restoreAllMocks();
  });
  const requestedIndexes: (string | undefined)[] = [];
  const dropCalls: string[] = [];
  const changedCalls: { root: string; ref: string | undefined }[] = [];
  let changedResult: string[] = [];
  let changedError: Error | undefined;
  const changedFiles = async (root: string, ref?: string) => {
    changedCalls.push({ root, ref });
    if (changedError) throw changedError;
    return changedResult;
  };
  const churnCalls: { root: string; since: string | undefined }[] = [];
  let churnResult: FileChurn[] = [];
  let churnError: Error | undefined;
  const fileChurn = async (root: string, options: ChurnOptions = {}) => {
    churnCalls.push({ root, since: options.since });
    if (churnError) throw churnError;
    return churnResult;
  };
  let indexInfos: IndexInfo[] = [];
  let dropResult = { chunks: true, graph: true };
  const dropIndex = async (name: string) => {
    dropCalls.push(name);
    return dropResult;
  };
  const memory = () => {
    const store = new InMemoryVectorStore();
    const embeddings = new FakeEmbeddingProvider();
    const graph = new InMemoryGraphStore();
    const createRuntime = (index?: string) => {
      requestedIndexes.push(index);
      return { index: resolveIndexName(index), store, graph, embeddings };
    };
    return {
      store,
      graph,
      deps: {
        createRuntime,
        cwd: () => dir,
        createEmbeddings: () => embeddings,
        listIndexes: async () => indexInfos,
        changedFiles,
        diffHunks,
        baseFileReader,
        fileChurn,
        dropIndex,
        serve,
        serveHttp,
        watch,
        exit,
      },
    };
  };
  const runWith = async (deps: Deps, ...args: string[]) => {
    await buildProgram(io, deps).parseAsync(['node', 'repolens', ...args]);
  };

  it('indexes a directory and reports changed, unchanged and removed files', async () => {
    const { deps, store, graph } = memory();
    write('a.ts', 'export function alpha() { return 1; }\n');
    await runWith(deps, 'index', dir);
    expect(out).toContain('Scanned 1 file');
    expect(out).toContain('Changed: 1 (1 chunks embedded)');
    expect(out).toContain('Graph files updated: 1');
    expect(await store.count()).toBe(1);
    expect(await graph.listHashes()).toHaveProperty('size', 1);
    out = '';
    await runWith(deps, 'index', dir);
    expect(out).toContain('Changed: 0 (0 chunks embedded)');
    expect(out).toContain('Unchanged: 1');
    expect(out).toContain('Graph files updated: 0');
  });

  it('searches the index with filters and a limit', async () => {
    const { deps } = memory();
    write('src/db.ts', 'export function openDatabase() { return connect(); }\n');
    write('lib/util.py', 'def open_database():\n    return connect()\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'search', 'open database', '--language', 'python', '-n', '3');
    expect(out).toContain('lib/util.py');
    expect(out).not.toContain('src/db.ts');
    out = '';
    await runWith(deps, 'search', 'open database', '--path', 'src/');
    expect(out).toContain('src/db.ts');
    expect(out).not.toContain('lib/util.py');
  });

  it('search boosts exact names unless --semantic is given', async () => {
    const { deps } = memory();
    write('src/noisy.ts', "export function noisy() { return 'run run run run'; }\n");
    write('src/target.ts', 'export function run() { return compute(one, two, three); }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'search', 'run', '-n', '1');
    expect(out).toContain('src/target.ts');
    expect(out).toContain('name match');
    out = '';
    await runWith(deps, 'search', 'run', '-n', '1', '--semantic');
    expect(out).toContain('src/noisy.ts');
    expect(out).not.toContain('name match');
  });

  it('prints a clear error when no store is configured', async () => {
    const saved = process.env.QDRANT_URL;
    delete process.env.QDRANT_URL;
    try {
      await run('search', 'anything');
    } finally {
      if (saved !== undefined) process.env.QDRANT_URL = saved;
    }
    expect(err).toContain('QDRANT_URL is not set');
    expect(process.exitCode).toBe(1);
  });

  it('rejects an empty query and a bad limit', async () => {
    const { deps } = memory();
    await runWith(deps, 'search', ' ');
    expect(err).toContain('must not be empty');
    expect(process.exitCode).toBe(1);
    err = '';
    await run('search', 'x', '-n', '0');
    expect(err).toContain('must be a positive integer');
  });

  it('map writes a self-contained HTML file linking files by their imports', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    const target = path.join(dir, 'out', 'map.html');
    await runWith(deps, 'map', '-o', target);
    expect(err).toBe('');
    expect(out).toContain('2 files, 1 links');
    const html = readFileSync(target, 'utf8');
    expect(html).toContain('src/a.ts');
    expect(html).toContain('src/b.ts');
  });

  it('map --path limits the map to a directory', async () => {
    const { deps } = memory();
    write('src/a.ts', 'export function a() { return 1; }\n');
    write('lib/b.ts', 'export function b() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    const target = path.join(dir, 'map.html');
    await runWith(deps, 'map', '-o', target, '--path', 'lib/');
    expect(out).toContain('1 files, 0 links');
    const html = readFileSync(target, 'utf8');
    expect(html).toContain('lib/b.ts');
    expect(html).not.toContain('src/a.ts');
  });

  it('map explains an empty index and writes nothing', async () => {
    const { deps } = memory();
    const target = path.join(dir, 'map.html');
    await runWith(deps, 'map', '-o', target);
    expect(err).toContain('The index has no files to map');
    expect(process.exitCode).toBe(1);
    expect(existsSync(target)).toBe(false);
  });

  it('map reports a missing Qdrant configuration', async () => {
    const failing = {
      createRuntime: () => {
        throw new Error('QDRANT_URL is not set.');
      },
      cwd: () => dir,
      createEmbeddings: () => new FakeEmbeddingProvider(),
      listIndexes: async () => indexInfos,
      changedFiles,
      diffHunks,
      baseFileReader,
      fileChurn,
      dropIndex,
      serve,
      serveHttp,
      watch,
      exit,
    };
    await runWith(failing, 'map');
    expect(err).toContain('QDRANT_URL is not set.');
    expect(process.exitCode).toBe(1);
  });

  it('serve starts the MCP server with the runtime and package version', async () => {
    const { deps } = memory();
    await runWith(deps, 'serve');
    expect(served).toEqual([expect.stringMatching(/^\d+\.\d+\.\d+/)]);
  });

  it('serve --http serves over HTTP instead of stdio and prints the URL to stderr', async () => {
    vi.stubEnv('REPOLENS_HTTP_TOKEN', '');
    served.length = 0;
    const { deps } = memory();
    await runWith(deps, 'serve', '--http');
    expect(httpCalls).toEqual([{ host: '127.0.0.1', port: 7420 }]);
    expect(served).toHaveLength(0);
    expect(out).toBe('');
    expect(err).toBe('Serving MCP on http://127.0.0.1:7420/mcp (no token)\n');
  });

  it('serve --http passes the port, host and token, and never prints the token', async () => {
    vi.stubEnv('REPOLENS_HTTP_TOKEN', ' s3cret-token ');
    const { deps } = memory();
    await runWith(deps, 'serve', '--http', '9000', '--host', '0.0.0.0');
    expect(httpCalls).toEqual([{ host: '0.0.0.0', port: 9000, token: 's3cret-token' }]);
    expect(err).toContain('bearer token required');
    expect(err).not.toContain('s3cret-token');
  });

  it('serve rejects a bad port, --host without --http, and reports a failed start', async () => {
    const { deps } = memory();
    await run('serve', '--http', '70000');
    expect(err).toContain('must be a port between 1 and 65535');
    await runWith(deps, 'serve', '--host', '0.0.0.0');
    expect(err).toContain('--host needs --http.');
    expect(httpCalls).toHaveLength(0);
    process.exitCode = undefined;
    const failing = { ...deps, serveHttp: () => Promise.reject(new Error('EADDRINUSE')) };
    await runWith(failing, 'serve', '--http');
    expect(err).toContain('error: EADDRINUSE');
    expect(process.exitCode).toBe(1);
  });

  describe('serve --project', () => {
    /** Like memory(), but every index gets its own store, as in Qdrant. */
    const separateStores = () => {
      const shared: (Runtime['embeddings'] | undefined)[] = [];
      const deps: Deps = {
        ...memory().deps,
        createRuntime: (index, embeddings) => {
          shared.push(embeddings);
          return {
            index: resolveIndexName(index),
            store: new InMemoryVectorStore(),
            graph: new InMemoryGraphStore(),
            embeddings: embeddings ?? new FakeEmbeddingProvider(),
          };
        },
      };
      return { deps, shared };
    };
    beforeEach(() => {
      vi.stubEnv('REPOLENS_HTTP_TOKEN', '');
      write('web/.git/HEAD');
      write('api/.git/HEAD');
      write(
        'web/repolens.json',
        JSON.stringify({ index: 'shop-web', maxFileSize: 200, tools: ['get_symbol'] }),
      );
      write('web/cart.ts', 'export function cart() { return 1; }\n');
      write('web/big.ts', `export const big = '${'b'.repeat(1000)}';\n`);
      write('api/orders.ts', 'export function orders() { return 2; }\n');
    });

    it('indexes, watches and serves every project with its own config and one model', async () => {
      // One name cannot fit several projects, so REPOLENS_INDEX does not apply here.
      vi.stubEnv('REPOLENS_INDEX', 'ignored');
      const { deps, shared } = separateStores();
      await runWith(deps, 'serve', '--http', '--project', 'web', '--project', 'api');
      expect(httpRuntimes.map(({ index, root }) => ({ index, root }))).toEqual([
        { index: 'shop-web', root: path.join(dir, 'web') },
        { index: 'api', root: path.join(dir, 'api') },
      ]);
      const [web, api] = httpRuntimes;
      expect([...(await web!.store.listIdsByPath()).keys()].sort()).toEqual([
        'cart.ts',
        'repolens.json',
      ]);
      expect([...(await api!.store.listIdsByPath()).keys()]).toEqual(['orders.ts']);
      expect(web!.tools).toEqual(['get_symbol']);
      expect(api!.tools).toBeUndefined();
      expect(shared).toEqual([undefined, web!.embeddings]);
      expect(watchCalls.map(({ root }) => root)).toEqual([web!.root, api!.root]);
      expect(out).toBe('');
      expect(err).toContain('Serving MCP on http://127.0.0.1:7420/mcp/shop-web (no token)\n');
      expect(err).toContain('Serving MCP on http://127.0.0.1:7420/mcp/api (no token)\n');
    });

    it('closes every watcher on Ctrl+C', async () => {
      const { deps } = separateStores();
      await runWith(deps, 'serve', '--http', '--project', 'web', '--project', 'api');
      const added = process.listeners('SIGINT').filter((l) => !sigintListeners.includes(l));
      expect(added).toHaveLength(1);
      (added[0] as () => void)();
      await vi.waitFor(() => expect(exitCodes).toEqual([0]));
      expect(watcherClosed.count).toBe(2);
    });

    it('closes the watchers when the server cannot start, so the process can exit', async () => {
      const { deps } = separateStores();
      const failing = { ...deps, serveHttp: () => Promise.reject(new Error('EADDRINUSE')) };
      await runWith(failing, 'serve', '--http', '--project', 'web', '--project', 'api');
      expect(watcherClosed.count).toBe(2);
      expect(err).toContain('error: EADDRINUSE');
      expect(process.exitCode).toBe(1);
    });

    it('checks every project before indexing any', async () => {
      const { deps, shared } = separateStores();
      await runWith(deps, 'serve', '--http', '--project', 'web', '--project', 'missing');
      expect(err).toContain('error: Not a directory: missing');
      expect(shared).toHaveLength(0);
      expect(process.exitCode).toBe(1);
    });

    it('needs --http and rejects flags that only fit one project', async () => {
      const { deps, shared } = separateStores();
      await runWith(deps, 'serve', '--project', 'web');
      expect(err).toContain('--project needs --http.');
      for (const flag of ['--watch', '--root', '--index']) {
        err = '';
        await runWith(deps, 'serve', '--http', '--project', 'web', flag, 'api');
        expect(err).toContain(`--project cannot be combined with ${flag}`);
      }
      expect(shared).toHaveLength(0);
    });
  });

  it('serve reports a missing Qdrant configuration', async () => {
    const failing = {
      createRuntime: () => {
        throw new Error('QDRANT_URL is not set.');
      },
      cwd: () => dir,
      createEmbeddings: () => new FakeEmbeddingProvider(),
      listIndexes: async () => indexInfos,
      changedFiles,
      diffHunks,
      baseFileReader,
      fileChurn,
      dropIndex,
      serve,
      serveHttp,
      watch,
      exit,
    };
    await runWith(failing, 'serve');
    expect(err).toContain('QDRANT_URL is not set.');
    expect(process.exitCode).toBe(1);
  });

  it('watch indexes once, announces watching and starts the watcher', async () => {
    const { deps, store } = memory();
    write('a.ts', 'export function alpha() { return 1; }\n');
    await runWith(deps, 'watch', dir);
    expect(out).toContain('Changed: 1 (1 chunks embedded)');
    expect(out).toContain(`Watching ${dir} for changes (Ctrl+C to stop)\n`);
    expect(await store.count()).toBe(1);
    expect(watchCalls).toHaveLength(1);
    expect(watchCalls[0]!.root).toBe(dir);
    expect(watchCalls[0]!.debounceMs).toBe(300);
    expect(process.exitCode).toBeUndefined();
  });

  it('watch passes --debounce and --max-file-size through', async () => {
    const { deps, store } = memory();
    write('big.ts', `export function big() { return '${'x'.repeat(200)}'; }\n`);
    await runWith(deps, 'watch', dir, '--debounce', '50', '--max-file-size', '100');
    expect(watchCalls[0]!.debounceMs).toBe(50);
    expect(await store.count()).toBe(0);
    await watchCalls[0]!.reindex();
    expect(await store.count()).toBe(0);
  });

  it('watch rejects an invalid --debounce', async () => {
    const { deps } = memory();
    await runWith(deps, 'watch', dir, '--debounce', '0').catch(() => undefined);
    expect(err).toContain('must be a positive integer');
    expect(watchCalls).toHaveLength(0);
  });

  it('watch prints a line for passes that changed something', async () => {
    const { deps } = memory();
    await runWith(deps, 'watch', dir);
    out = '';
    const { onIndexed, reindex } = watchCalls[0]!;
    const stats = await reindex();
    onIndexed?.(stats, ['a.ts']);
    expect(out).toBe('');
    onIndexed?.({ ...stats, filesChanged: 2, filesRemoved: 1, chunksEmbedded: 5 }, [
      'a.ts',
      'b.ts',
    ]);
    expect(out).toBe('Re-indexed: 2 changed, 1 removed, 5 chunks embedded (a.ts, b.ts)\n');
    out = '';
    onIndexed?.({ ...stats, filesChanged: 1, chunksEmbedded: 1 }, ['a', 'b', 'c', 'd', 'e']);
    expect(out).toBe('Re-indexed: 1 changed, 0 removed, 1 chunks embedded (a, b, c, +2 more)\n');
    out = '';
    onIndexed?.({ ...stats, graphFilesUpdated: 1 }, []);
    expect(out).toBe('Re-indexed: 0 changed, 0 removed, 0 chunks embedded\n');
  });

  it('watch reports pass errors without failing or stopping', async () => {
    const { deps } = memory();
    await runWith(deps, 'watch', dir);
    watchCalls[0]!.onError?.(new Error('embedding failed'));
    watchCalls[0]!.onError?.('plain');
    expect(err).toBe('error: embedding failed\nerror: plain\n');
    expect(process.exitCode).toBeUndefined();
  });

  it('watch fails when the initial pass fails and does not start watching', async () => {
    const { deps, store } = memory();
    vi.spyOn(store, 'ensureCollection').mockRejectedValue(new Error('qdrant down'));
    await runWith(deps, 'watch', dir);
    expect(err).toContain('error: qdrant down');
    expect(process.exitCode).toBe(1);
    expect(watchCalls).toHaveLength(0);
  });

  it('watch and serve --watch reject a path that is not a directory', async () => {
    const { deps } = memory();
    write('file.txt');
    const file = path.join(dir, 'file.txt');
    await runWith(deps, 'watch', file);
    expect(err).toBe(`error: ${file} is not a directory\n`);
    expect(process.exitCode).toBe(1);
    err = '';
    served.length = 0;
    const missing = path.join(dir, 'nope');
    await runWith(deps, 'serve', '--watch', missing);
    expect(err).toBe(`error: ${missing} is not a directory\n`);
    expect(watchCalls).toHaveLength(0);
    expect(served).toHaveLength(0);
  });

  it('Ctrl+C closes the watcher and exits', async () => {
    const { deps } = memory();
    await runWith(deps, 'watch', dir);
    process.emit('SIGINT');
    await vi.waitFor(() => expect(exitCodes).toEqual([0]));
    expect(watcherClosed.count).toBe(1);
  });

  it('watch logs a fatal watcher error and exits with 1', async () => {
    const { deps } = memory();
    await runWith(deps, 'watch', dir);
    watchCalls[0]!.onFatal?.(new Error('EMFILE'));
    expect(err).toBe('error: file watcher stopped: EMFILE\n');
    expect(exitCodes).toEqual([1]);
  });

  it('watch ignores skipped and gitignored paths but not source files', async () => {
    const { deps } = memory();
    write('.gitignore', 'generated/\n');
    write('src/a.ts', 'export function alpha() { return 1; }\n');
    await runWith(deps, 'watch', dir);
    const { isIgnored, reindex } = watchCalls[0]!;
    expect(isIgnored?.('node_modules/x.js')).toBe(true);
    expect(isIgnored?.('generated/out.ts')).toBe(true);
    expect(isIgnored?.('src/a.ts')).toBe(false);

    write('.gitignore', 'generated/\nsrc/\n');
    expect(isIgnored?.('src/a.ts')).toBe(false);
    await reindex();
    expect(isIgnored?.('src/a.ts')).toBe(true);
  });

  it('serve --watch indexes first, logs to stderr only, then serves', async () => {
    const { deps, store } = memory();
    served.length = 0;
    write('a.ts', 'export function alpha() { return 1; }\n');
    await runWith(deps, 'serve', '--watch', dir);
    expect(out).toBe('');
    expect(err).toContain('Changed: 1 (1 chunks embedded)');
    expect(err).toContain(`Watching ${dir} for changes`);
    expect(await store.count()).toBe(1);
    expect(watchCalls).toHaveLength(1);
    expect(served).toHaveLength(1);
    watchCalls[0]!.onIndexed?.(
      { ...(await watchCalls[0]!.reindex()), filesChanged: 1, chunksEmbedded: 1 },
      ['a.ts'],
    );
    expect(out).toBe('');
    expect(err).toContain('Re-indexed: 1 changed');
  });

  it('serve --watch records watcher progress on the runtime it serves', async () => {
    const { deps } = memory();
    let served: Runtime | undefined;
    write('a.ts', 'export function alpha() { return 1; }\n');
    await runWith(
      {
        ...deps,
        serve: async (runtime) => {
          served = runtime;
        },
      },
      'serve',
      '--watch',
      dir,
    );
    expect(served?.watch).toMatchObject({ root: dir, passes: 1 });
    expect(served?.watch?.lastPassAt).toBeInstanceOf(Date);
    watchCalls[0]!.onError?.(new Error('embedding failed'));
    expect(served?.watch?.lastError).toBe('embedding failed');
    expect(served?.watch?.lastErrorAt).toBeInstanceOf(Date);
    watchCalls[0]!.onIndexed?.(await watchCalls[0]!.reindex(), []);
    expect(served?.watch?.passes).toBe(2);
    expect(served?.watch?.lastError).toBeUndefined();
    expect(served?.watch?.lastErrorAt).toBeUndefined();
  });

  it('status prints the size and health of an index', async () => {
    const { deps } = memory();
    write('a.ts', 'export function alpha() { return 1; }\n');
    await runWith(deps, 'index', dir, '--index', 's');
    out = '';
    await runWith(deps, 'status', '--index', 's');
    expect(out).toContain('Index: s');
    expect(out).toContain('Files: 1 (1 chunk)');
    expect(out).toContain('Watching: no');
    expect(out.endsWith('\n')).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it('status warns about an empty index and still exits 0', async () => {
    const { deps } = memory();
    await runWith(deps, 'status');
    expect(out).toContain('Warnings:');
    expect(process.exitCode).toBeUndefined();
  });

  it('status --json prints parseable JSON', async () => {
    const { deps } = memory();
    write('a.ts', 'export function alpha() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'status', '--json');
    const status = JSON.parse(out) as { index: string; files: number; warnings: string[] };
    expect(status).toMatchObject({ index: 'repolens', files: 1, warnings: [] });
  });

  it('status rejects an invalid --index and reports runtime errors', async () => {
    const { deps } = memory();
    await runWith(deps, 'status', '--index', 'bad!name');
    expect(err).toMatch(/^error: /);
    expect(process.exitCode).toBe(1);
    expect(out).toBe('');
    err = '';
    await runWith(
      {
        ...deps,
        createRuntime: () => {
          throw new Error('QDRANT_URL is not set.');
        },
      },
      'status',
    );
    expect(err).toContain('QDRANT_URL is not set.');
  });

  it('deps prints what a file imports and who imports it', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'deps', 'src/a.ts');
    expect(out).toContain("Imports (1):\n  src/b.ts  line 1  './b.js'");
    expect(out).toContain('Imported by (0):');
    expect(out.endsWith('\n')).toBe(true);
    out = '';
    await runWith(deps, 'deps', 'src/b.ts', '--direction', 'importers');
    expect(out).toContain("Imported by (1):\n  src/a.ts  line 1  './b.js'");
    expect(out).toContain('Imports (0):');
    expect(process.exitCode).toBeUndefined();
  });

  it('deps --json prints the dependencies as JSON', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'deps', 'src/a.ts', '--json', '--depth', '2');
    const result = JSON.parse(out) as { path: string; imports: { path: string }[] };
    expect(result.path).toBe('src/a.ts');
    expect(result.imports.map((e) => e.path)).toEqual(['src/b.ts']);
  });

  it('deps reports an unknown file with exit code 1', async () => {
    const { deps } = memory();
    write('src/a.ts', 'export function a() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'deps', 'a.ts');
    expect(err).toBe('error: a.ts is not indexed. Did you mean src/a.ts?\n');
    expect(out).toBe('');
    expect(process.exitCode).toBe(1);
  });

  it('deps rejects a bad --direction and a bad --depth', async () => {
    await run('deps', 'a.ts', '--direction', 'sideways');
    expect(err).toContain('must be "imports", "importers" or "both"');
    expect(process.exitCode).toBe(1);
    err = '';
    await run('deps', 'a.ts', '--depth', '0');
    expect(err).toContain('must be a positive integer');
    err = '';
    await run('deps', 'a.ts', '--depth', '6');
    expect(err).toContain('must be at most 5');
  });

  it('impact prints importers and call sites', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'impact', 'src/b.ts');
    expect(out).toContain(
      'Affected files (1): 1 direct importer, 0 transitive, 0 name-only callers',
    );
    expect(out).toContain('src/a.ts  direct import\n    line 2  b  in a');
    expect(out.endsWith('\n')).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it('impact --json and --symbol print the result as JSON', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\nexport function c() { return 2; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'impact', 'src/b.ts', '--json', '--symbol', 'b', '--depth', '2');
    const result = JSON.parse(out) as {
      path: string;
      symbol: string;
      symbols: { name: string }[];
      files: { path: string; link: string }[];
    };
    expect(result.path).toBe('src/b.ts');
    expect(result.symbol).toBe('b');
    expect(result.symbols.map((s) => s.name)).toEqual(['b']);
    expect(result.files).toMatchObject([{ path: 'src/a.ts', link: 'direct' }]);
  });

  it('impact reports an unknown file and an unknown symbol with exit code 1', async () => {
    const { deps } = memory();
    write('src/a.ts', 'export function a() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'impact', 'a.ts');
    expect(err).toBe('error: a.ts is not indexed. Did you mean src/a.ts?\n');
    expect(out).toBe('');
    expect(process.exitCode).toBe(1);
    err = '';
    await runWith(deps, 'impact', 'src/a.ts', '--symbol', 'nothing');
    expect(err).toContain('Symbol "nothing" is not defined in src/a.ts');
    expect(out).toBe('');
  });

  it('impact rejects a bad --depth', async () => {
    await run('impact', 'a.ts', '--depth', '0');
    expect(err).toContain('must be a positive integer');
    expect(process.exitCode).toBe(1);
    err = '';
    await run('impact', 'a.ts', '--depth', '6');
    expect(err).toContain('must be at most 5');
  });

  it('context prints a symbol with its callees, callers and tests', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\n');
    write('src/b.test.ts', "import { b } from './b.js';\nexport const t = b();\n");
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'context', 'b', '--depth', '2', '--limit', '5');
    expect(out).toContain('src/b.ts:1-1  b (function, typescript)');
    expect(out).toContain('Calls (0):\n  (none)');
    expect(out).toContain('src/a.ts:2  in a  imported (depth 1)');
    expect(out).toContain('src/b.test.ts  1 call  imported');
    expect(out.endsWith('\n')).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it('context --json and --path print the context as JSON', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'context', 'a', '--path', 'src/a.ts', '--json');
    const result = JSON.parse(out) as {
      definition: { path: string; name: string };
      callees: { name: string; link: string }[];
      counts: { callers: number };
    };
    expect(result.definition).toMatchObject({ path: 'src/a.ts', name: 'a' });
    expect(result.callees).toMatchObject([{ name: 'b', link: 'imported' }]);
    expect(result.counts.callers).toBe(0);
  });

  it('context reports an unknown symbol with exit code 1', async () => {
    const { deps } = memory();
    write('src/a.ts', 'export function a() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'context', 'nothing');
    expect(err).toContain('error: Symbol "nothing" is not indexed');
    expect(out).toBe('');
    expect(process.exitCode).toBe(1);
  });

  it('context rejects a bad --depth and a bad --limit', async () => {
    await run('context', 'a', '--depth', '6');
    expect(err).toContain('must be at most 5');
    expect(process.exitCode).toBe(1);
    err = '';
    await run('context', 'a', '--limit', '51');
    expect(err).toContain('must be at most 50');
  });

  it('callpath prints the shortest call paths and exits 0 when there is none', async () => {
    const { deps } = memory();
    write('src/a.ts', 'export function a() { return b(); }\nexport function b() { return c(); }\n');
    write('src/c.ts', 'export function c() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'callpath', 'a', 'c', '--max-depth', '3', '--limit', '2');
    expect(out).toContain('a → b (src/a.ts:1) → c (src/a.ts:2)');
    expect(process.exitCode).toBeUndefined();
    out = '';
    await runWith(deps, 'callpath', 'c', 'a');
    expect(out).toContain('No call path from c to a within 5 calls');
    expect(process.exitCode).toBeUndefined();
  });

  it('callpath --json and --path print the paths as JSON', async () => {
    const { deps } = memory();
    write('src/a.ts', 'export function a() { return b(); }\nexport function b() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'callpath', 'a', 'b', '--path', 'src/a.ts', '--json');
    const result = JSON.parse(out) as {
      found: boolean;
      depth: number;
      paths: { caller: string; callee: string }[][];
    };
    expect(result).toMatchObject({ found: true, depth: 1 });
    expect(result.paths[0]).toMatchObject([{ caller: 'a', callee: 'b' }]);
  });

  it('callpath reports an unknown symbol with exit code 1', async () => {
    const { deps } = memory();
    write('src/a.ts', 'export function a() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'callpath', 'a', 'nothing');
    expect(err).toContain('error: Symbol "nothing" is not indexed');
    expect(out).toBe('');
    expect(process.exitCode).toBe(1);
  });

  it('callpath rejects a bad --max-depth and a bad --limit', async () => {
    await run('callpath', 'a', 'b', '--max-depth', '9');
    expect(err).toContain('must be at most 8');
    expect(process.exitCode).toBe(1);
    err = '';
    await run('callpath', 'a', 'b', '--limit', '11');
    expect(err).toContain('must be at most 10');
  });

  it('hierarchy prints the type as text and as JSON', async () => {
    const { deps } = memory();
    write('src/a.ts', 'export class Base {}\nexport class Child extends Base {}\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'hierarchy', 'Base', '--direction', 'subtypes', '--depth', '2');
    expect(out).toContain('src/a.ts:1-1  Base (class, typescript)');
    expect(out).toContain('Child (class)  src/a.ts:2-2  same-file  at src/a.ts:2');
    out = '';
    await runWith(deps, 'hierarchy', 'Child', '--path', 'src/a.ts', '--limit', '5', '--json');
    const result = JSON.parse(out) as { type: { name: string }; direction: string };
    expect(result).toMatchObject({ type: { name: 'Child' }, direction: 'both' });
    expect(process.exitCode).toBeUndefined();
    out = '';
    await runWith(deps, 'hierarchy', 'nothing');
    expect(err).toContain('error: Symbol "nothing" is not indexed');
    expect(process.exitCode).toBe(1);
  });

  it('hierarchy rejects a bad --direction, --depth and --limit', async () => {
    await run('hierarchy', 'a', '--direction', 'up');
    expect(err).toContain('must be "supertypes", "subtypes" or "both"');
    expect(process.exitCode).toBe(1);
    err = '';
    await run('hierarchy', 'a', '--depth', '11');
    expect(err).toContain('must be at most 10');
    err = '';
    await run('hierarchy', 'a', '--limit', '201');
    expect(err).toContain('must be at most 200');
  });

  it('implementations prints the methods as text and as JSON', async () => {
    const { deps } = memory();
    write(
      'src/a.ts',
      'export class Base {\n  area() {}\n}\nexport class Child extends Base {\n  area() {}\n}\n',
    );
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'implementations', 'Base.area', '--depth', '2');
    expect(out).toContain('Base.area (class, typescript), defined at lines 2-2');
    expect(out).toContain('Child.area  src/a.ts:5-5  same-file');
    out = '';
    await runWith(
      deps,
      'implementations',
      'Child.area',
      '--path',
      'src/a.ts',
      '--limit',
      '5',
      '--json',
    );
    const result = JSON.parse(out) as { method: string; overrides: { type: string }[] };
    expect(result).toMatchObject({ method: 'area', overrides: [{ type: 'Base' }] });
    expect(process.exitCode).toBeUndefined();
    out = '';
    await runWith(deps, 'implementations', 'Base.nothing');
    expect(err).toContain('error: Method "nothing" was not found in Base');
    expect(process.exitCode).toBe(1);
    err = '';
    await runWith(deps, 'implementations', 'Nothing.area');
    expect(err).toContain('error: Symbol "Nothing" is not indexed');
  });

  it('implementations rejects a bad --depth and --limit and a name without a type', async () => {
    await run('implementations', 'a.b', '--depth', '11');
    expect(err).toContain('must be at most 10');
    expect(process.exitCode).toBe(1);
    err = '';
    await run('implementations', 'a.b', '--limit', '201');
    expect(err).toContain('must be at most 200');
    err = '';
    const { deps } = memory();
    await runWith(deps, 'implementations', 'area');
    expect(err).toContain('name must be "Type.method"');
  });

  it('brief prints the symbols, imports, importers and tests of a file', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\n');
    write('src/b.test.ts', "import { b } from './b.js';\nexport const t = b();\n");
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'brief', 'src/b.ts', '--depth', '2', '--limit', '5');
    expect(out).toContain('src/b.ts (typescript, 1 lines)');
    expect(out).toContain('b (function) lines 1-1  used by 1 importing file, 1 test');
    expect(out).toContain('Imported by (1 direct, 1 within depth 2):\n  src/a.ts  line 1');
    expect(out).toContain('Tests to run (1):\n  src/b.test.ts');
    expect(out.endsWith('\n')).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it('brief --json prints the brief as JSON', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'brief', 'src/a.ts', '--json');
    const result = JSON.parse(out) as {
      path: string;
      symbols: { name: string; importedBy: number }[];
      imports: { path: string }[];
      counts: { importers: number };
    };
    expect(result.path).toBe('src/a.ts');
    expect(result.symbols).toMatchObject([{ name: 'a', importedBy: 0 }]);
    expect(result.imports).toMatchObject([{ path: 'src/b.ts' }]);
    expect(result.counts.importers).toBe(0);
  });

  it('brief reports an unknown file with exit code 1', async () => {
    const { deps } = memory();
    write('src/a.ts', 'export function a() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'brief', 'src/nothing.ts');
    expect(err).toContain('error: ');
    expect(err).toContain('src/nothing.ts');
    expect(out).toBe('');
    expect(process.exitCode).toBe(1);
  });

  it('brief rejects a bad --depth and a bad --limit', async () => {
    await run('brief', 'a.ts', '--depth', '6');
    expect(err).toContain('must be at most 5');
    expect(process.exitCode).toBe(1);
    err = '';
    await run('brief', 'a.ts', '--limit', '51');
    expect(err).toContain('must be at most 50');
  });

  it('task prints files, links and tests for a description', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\n');
    write('src/b.test.ts', "import { b } from './b.js';\nexport const t = b();\n");
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'task', 'b function', '--files', '3', '--depth', '2', '--semantic');
    expect(out).toContain('Task: b function');
    expect(out).toContain('src/b.ts (typescript)');
    expect(out).toContain('Tests to run');
    expect(out.endsWith('\n')).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it('task --json prints the context as JSON and honours --path, --language and --include-tests', async () => {
    const { deps } = memory();
    write('src/a.ts', 'export function a() { return 1; }\n');
    write('src/a.test.ts', "import { a } from './a.js';\nexport const t = a();\n");
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'task', 'a', '--json', '--path', 'src/', '--language', 'typescript');
    const result = JSON.parse(out) as {
      query: string;
      files: { path: string }[];
      tests: { path: string }[];
    };
    expect(result.query).toBe('a');
    expect(result.files.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(result.tests.map((t) => t.path)).toEqual(['src/a.test.ts']);
    out = '';
    await runWith(deps, 'task', 'a', '--json', '--include-tests');
    const withTests = JSON.parse(out) as { files: { path: string }[] };
    expect(withTests.files.map((f) => f.path)).toContain('src/a.test.ts');
  });

  it('task rejects a bad --files and a bad --depth', async () => {
    await run('task', 'a', '--files', '21');
    expect(err).toContain('must be at most 20');
    expect(process.exitCode).toBe(1);
    err = '';
    await run('task', 'a', '--depth', '6');
    expect(err).toContain('must be at most 5');
  });

  it('task reports an empty description with exit code 1', async () => {
    const { deps } = memory();
    await runWith(deps, 'task', ' ');
    expect(err).toContain('error: query must not be empty');
    expect(out).toBe('');
    expect(process.exitCode).toBe(1);
  });

  it('tests prints the tests to run with their reasons', async () => {
    const { deps } = memory();
    write('src/a.ts', 'export function a() { return 1; }\n');
    write('src/a.test.ts', "import { a } from './a.js';\nexport const t = a();\n");
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'tests', 'src/a.ts');
    expect(out).toContain('Changed (1): src/a.ts');
    expect(out).toContain('Tests to run (1):');
    expect(out).toContain('src/a.test.ts\n    imports src/a.ts directly');
    expect(out.endsWith('\n')).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it('tests --json prints the result as JSON for several files', async () => {
    const { deps } = memory();
    write('src/a.ts', 'export function a() { return 1; }\n');
    write('src/b.ts', 'export function b() { return 1; }\n');
    write('src/a.test.ts', "import { a } from './a.js';\nexport const t = a();\n");
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'tests', 'src/a.ts', 'src/b.ts', '--json', '--depth', '2');
    const result = JSON.parse(out) as {
      changed: string[];
      tests: { path: string; reasons: { kind: string }[] }[];
      total: number;
    };
    expect(result.changed).toEqual(['src/a.ts', 'src/b.ts']);
    expect(result.total).toBe(1);
    expect(result.tests[0]?.path).toBe('src/a.test.ts');
  });

  it('tests reports an unknown file with exit code 1', async () => {
    const { deps } = memory();
    write('src/a.ts', 'export function a() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'tests', 'a.ts');
    expect(err).toBe('error: a.ts is not indexed. Did you mean src/a.ts?\n');
    expect(out).toBe('');
    expect(process.exitCode).toBe(1);
  });

  describe('tests --changed', () => {
    const indexProject = async () => {
      const { deps } = memory();
      write('src/a.ts', 'export function a() { return 1; }\n');
      write('src/a.test.ts', "import { a } from './a.js';\nexport const t = a();\n");
      await runWith(deps, 'index', dir);
      out = '';
      requestedIndexes.length = 0;
      return deps;
    };

    it('takes the files from git, skips unindexed ones and prints them', async () => {
      const deps = await indexProject();
      changedResult = ['src/a.ts', 'notes.md'];
      await runWith(deps, 'tests', '--changed');
      expect(changedCalls).toEqual([{ root: '.', ref: undefined }]);
      expect(out).toContain('Changed (1): src/a.ts');
      expect(out).toContain('src/a.test.ts');
      expect(out).toContain('notes.md');
      expect(err).toBe('');
      expect(process.exitCode).toBeUndefined();
    });

    it('passes the ref and root to changedFiles', async () => {
      const deps = await indexProject();
      changedResult = ['src/a.ts'];
      await runWith(deps, 'tests', '--changed', 'main', '--root', 'x', '--json');
      expect(changedCalls).toEqual([{ root: 'x', ref: 'main' }]);
      const result = JSON.parse(out) as { changed: string[]; skipped: string[] };
      expect(result.changed).toEqual(['src/a.ts']);
      expect(result.skipped).toEqual([]);
    });

    it('says so and skips the runtime when nothing changed', async () => {
      const deps = await indexProject();
      await runWith(deps, 'tests', '--changed');
      expect(out).toBe('No changed files compared to HEAD.\n');
      await runWith(deps, 'tests', '--changed', 'main');
      expect(out).toContain('No changed files compared to main.\n');
      expect(requestedIndexes).toEqual([]);
      expect(process.exitCode).toBeUndefined();
    });

    it('prints an empty JSON object with --json when nothing changed', async () => {
      const deps = await indexProject();
      await runWith(deps, 'tests', '--changed', '--json');
      expect(JSON.parse(out)).toEqual({
        changed: [],
        tests: [],
        total: 0,
        truncated: false,
        skipped: [],
      });
      expect(requestedIndexes).toEqual([]);
    });

    it('refuses more than 50 changed files', async () => {
      const deps = await indexProject();
      changedResult = Array.from({ length: 73 }, (_, i) => `src/f${i}.ts`);
      await runWith(deps, 'tests', '--changed');
      expect(err).toBe(
        'error: git reports 73 changed files; at most 50 are allowed. Pass a closer ref or list the files.\n',
      );
      expect(out).toBe('');
      expect(process.exitCode).toBe(1);
    });

    it('refuses files together with --changed', async () => {
      const { deps } = memory();
      await runWith(deps, 'tests', 'src/a.ts', '--changed');
      expect(err).toBe('error: pass files or --changed, not both.\n');
      expect(changedCalls).toEqual([]);
      expect(process.exitCode).toBe(1);
    });

    it('asks for files or --changed when given neither', async () => {
      const { deps } = memory();
      await runWith(deps, 'tests');
      expect(err).toContain('pass the changed files or use --changed');
      expect(process.exitCode).toBe(1);
    });

    it('reports a git error with exit code 1', async () => {
      const { deps } = memory();
      changedError = new GitError('/x is not inside a git repository');
      await runWith(deps, 'tests', '--changed', '--root', '/x');
      expect(err).toBe('error: /x is not inside a git repository\n');
      expect(out).toBe('');
      expect(process.exitCode).toBe(1);
    });
  });

  it('unused prints the functions nothing calls', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\nexport function dead() { return 2; }\n');
    write('src/b.test.ts', "import { b } from './b.js';\nexport function t() { return b(); }\n");
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'unused');
    expect(out).toContain('Unused symbols (2) of 3 functions and methods checked:');
    expect(out).toContain('src/a.ts:2-2  function  a');
    expect(out).toContain('src/b.ts:2-2  function  dead');
    expect(out).not.toContain('b.test.ts');
    expect(out.endsWith('\n')).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it('unused --json and the filters print the result as JSON', async () => {
    const { deps } = memory();
    write('src/b.ts', 'export function dead() { return 2; }\n');
    write('src/b.test.ts', 'export function t() { return 1; }\n');
    write('lib/c.py', 'def other():\n    return 1\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(
      deps,
      'unused',
      '--json',
      '--path',
      'src/',
      '--language',
      'typescript',
      '--include-tests',
    );
    const result = JSON.parse(out) as { symbols: { path: string; name: string }[]; total: number };
    expect(result.total).toBe(2);
    expect(result.symbols.map((s) => s.name)).toEqual(['t', 'dead']);
  });

  it('orphans prints the files nothing imports', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\n');
    write('src/c.ts', 'export function c() { return 2; }\n');
    write('src/b.test.ts', "import { b } from './b.js';\nexport function t() { return b(); }\n");
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'orphans');
    expect(out).toContain('Unimported files (2) of 3 files checked:');
    expect(out).toContain('src/a.ts (typescript, imports 1)');
    expect(out).toContain('src/c.ts (typescript, imports 0)');
    expect(out).not.toContain('b.test.ts');
    expect(out.endsWith('\n')).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it('orphans --json and the filters print the result as JSON', async () => {
    const { deps } = memory();
    write('src/b.ts', 'export function b() { return 1; }\n');
    write('src/b.test.ts', 'export function t() { return 1; }\n');
    write('lib/c.py', 'def other():\n    return 1\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(
      deps,
      'orphans',
      '--json',
      '--path',
      'src/',
      '--language',
      'typescript',
      '--include-tests',
    );
    const result = JSON.parse(out) as { files: { path: string }[]; total: number };
    expect(result.total).toBe(2);
    expect(result.files.map((f) => f.path)).toEqual(['src/b.test.ts', 'src/b.ts']);
  });

  it('hubs prints the files other files import, ranked', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', "import { c } from './c.js';\nexport function b() { return c(); }\n");
    write('src/c.ts', 'export function c() { return 2; }\n');
    write('src/c.test.ts', "import { c } from './c.js';\nexport function t() { return c(); }\n");
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'hubs');
    expect(out).toContain('Hub files (2 of 2 files with importers');
    expect(out).toContain('  src/c.ts (typescript): 1 importer, reach 2, imports 0');
    expect(out).toContain('  src/b.ts (typescript): 1 importer, reach 1, imports 1');
    expect(out).toContain('test files are not counted');
    expect(out.endsWith('\n')).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it('hubs --json and the filters print the result as JSON', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\n');
    write('src/b.test.ts', "import { b } from './b.js';\nexport function t() { return b(); }\n");
    write('lib/c.py', 'def other():\n    return 1\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(
      deps,
      'hubs',
      '--json',
      '--path',
      'src/',
      '--language',
      'typescript',
      '--include-tests',
      '--limit',
      '1',
    );
    const result = JSON.parse(out) as {
      files: { path: string; importers: number }[];
      total: number;
      testsCounted: boolean;
      filtered: boolean;
    };
    expect(result.files).toMatchObject([{ path: 'src/b.ts', importers: 2 }]);
    expect(result).toMatchObject({ total: 1, testsCounted: true, filtered: true });
  });

  it.each(['0', '101', '2.5', 'many'])('hubs rejects --limit %s', async (limit) => {
    await run('hubs', '--limit', limit);
    expect(err).toContain('error:');
    expect(err).toMatch(/positive integer|at most 100/);
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });

  const churn = (file: string, commits: number, lines = 10): FileChurn => ({
    path: file,
    commits,
    added: lines,
    deleted: 0,
    lastChanged: '2026-03-04T10:00:00+00:00',
  });

  it('hotspots ranks changed files by commits times importers', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    churnResult = [churn('src/a.ts', 3), churn('src/b.ts', 2), churn('gone.ts', 9)];
    await runWith(deps, 'hotspots', '--root', dir, '--since', '6 months ago');
    expect(churnCalls).toEqual([{ root: dir, since: '6 months ago' }]);
    expect(out).toContain('Change hotspots since 6 months ago (2 of 2 changed files');
    expect(out).toContain(
      '  src/b.ts (typescript): 2 commits, 10 lines, 1 importer, score 4, last 2026-03-04',
    );
    expect(out.indexOf('src/b.ts')).toBeLessThan(out.indexOf('src/a.ts'));
    expect(out).toContain('1 changed path is not in the index.');
    expect(process.exitCode).toBeUndefined();
  });

  it('hotspots --json passes the filters through and defaults the root', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', 'export function b() { return 1; }\n');
    write('src/b.test.ts', "import { b } from './b.js';\nexport function t() { return b(); }\n");
    write('lib/c.py', 'def other():\n    return 1\n');
    await runWith(deps, 'index', dir);
    out = '';
    churnResult = [
      churn('src/a.ts', 1),
      churn('src/b.ts', 1),
      churn('src/b.test.ts', 5),
      churn('lib/c.py', 4),
    ];
    await runWith(
      deps,
      'hotspots',
      '--json',
      '--path',
      'src/',
      '--language',
      'typescript',
      '--include-tests',
      '--limit',
      '1',
    );
    expect(churnCalls).toEqual([{ root: '.', since: undefined }]);
    const result = JSON.parse(out) as {
      files: { path: string; score: number }[];
      total: number;
      testsCounted: boolean;
      filtered: boolean;
    };
    expect(result.files).toMatchObject([{ path: 'src/b.test.ts', score: 5 }]);
    expect(result).toMatchObject({ total: 3, testsCounted: true, filtered: true });
  });

  it('hotspots reports a git failure and exits 1', async () => {
    const { deps } = memory();
    churnError = new GitError('. is not inside a git repository');
    await runWith(deps, 'hotspots');
    expect(err).toBe('error: . is not inside a git repository\n');
    expect(out).toBe('');
    expect(process.exitCode).toBe(1);
  });

  it.each(['0', '101', '2.5', 'many'])('hotspots rejects --limit %s', async (limit) => {
    await run('hotspots', '--limit', limit);
    expect(err).toContain('error:');
    expect(err).toMatch(/positive integer|at most 100/);
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });

  describe('cochange', () => {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        stdio: 'ignore',
      });
    const importer = "import { b } from './b.js';\nexport function a() { return b(); }\n";

    /** a.ts imports b.ts, c.ts is unrelated, and all three change together in 3 commits. */
    async function indexedRepo() {
      const { deps } = memory();
      git('init', '-q');
      write('src/a.ts', importer);
      write('src/b.ts', 'export function b() { return 1; }\n');
      write('lib/c.py', 'def other():\n    return 1\n');
      await runWith(deps, 'index', dir);
      out = '';
      for (let i = 1; i <= 3; i++) {
        write('src/a.ts', `${importer}// ${i}\n`);
        write('src/b.ts', `export function b() { return ${i}; }\n`);
        write('lib/c.py', `def other():\n    return ${i}\n`);
        git('add', '-A');
        git('commit', '-m', `change ${i}`);
      }
      return deps;
    }

    it('lists files that change together without an import link', async () => {
      const deps = await indexedRepo();
      await runWith(deps, 'cochange', '--root', dir, '--since', '1 year ago');
      expect(out).toContain('Co-change pairs since 1 year ago (2 of 2 pairs');
      expect(out).toContain('lib/c.py <-> src/a.ts: 3 commits together (a 3, b 3), coupling 1');
      expect(out).not.toContain('src/a.ts <-> src/b.ts');
      expect(out).toContain('1 pair with an import link left out.');
      expect(process.exitCode).toBeUndefined();
    });

    it('--json passes the filters through and defaults the root', async () => {
      const deps = await indexedRepo();
      const cwd = process.cwd();
      process.chdir(dir);
      try {
        await runWith(
          deps,
          'cochange',
          '--json',
          '--include-linked',
          '--include-tests',
          '--path',
          'src/',
          '--language',
          'typescript',
          '--min-together',
          '2',
          '--min-coupling',
          '0.5',
          '--limit',
          '1',
        );
      } finally {
        process.chdir(cwd);
      }
      const result = JSON.parse(out) as {
        pairs: { a: string; b: string; linked?: boolean }[];
        total: number;
        linkedIncluded: boolean;
        testsCounted: boolean;
        filtered: boolean;
        minTogether: number;
        minCoupling: number;
      };
      expect(result.pairs).toHaveLength(1);
      expect(result).toMatchObject({
        total: 3,
        linkedIncluded: true,
        testsCounted: true,
        filtered: true,
        minTogether: 2,
        minCoupling: 0.5,
      });
    });

    it('reports a git failure and exits 1', async () => {
      const { deps } = memory();
      await runWith(deps, 'cochange', '--root', dir);
      expect(err).toBe(`error: ${dir} is not inside a git repository\n`);
      expect(out).toBe('');
      expect(process.exitCode).toBe(1);
    });

    it.each([
      [['--limit', '0'], /positive integer/],
      [['--limit', '101'], /at most 100/],
      [['--min-together', '1'], /at least 2/],
      [['--min-together', '2.5'], /positive integer/],
      [['--min-coupling', '1.5'], /from 0 to 1/],
      [['--min-coupling', 'high'], /from 0 to 1/],
    ])('rejects %j', async (args, message) => {
      await run('cochange', ...args);
      expect(err).toContain('error:');
      expect(err).toMatch(message);
      expect(process.exitCode).toBe(1);
      process.exitCode = undefined;
    });
  });

  describe('experts', () => {
    const commit = (author: string, message: string, files: string[]) => {
      for (const file of files) write(file, `${message}\n`);
      const git = (...args: string[]) =>
        execFileSync(
          'git',
          ['-C', dir, '-c', `user.name=${author}`, '-c', `user.email=${author}@t`, ...args],
          { stdio: 'ignore' },
        );
      git('add', '-A');
      git('commit', '-m', message);
    };

    /** Alice changes both files twice, Bob changes a.ts once. */
    async function indexedRepo() {
      const { deps } = memory();
      execFileSync('git', ['-C', dir, 'init', '-q']);
      write('src/a.ts', 'export function a() { return 1; }\n');
      write('lib/c.py', 'def other():\n    return 1\n');
      await runWith(deps, 'index', dir);
      out = '';
      commit('Alice', 'one', ['src/a.ts', 'lib/c.py']);
      commit('Alice', 'two', ['src/a.ts', 'lib/c.py']);
      commit('Bob', 'three', ['src/a.ts']);
      return deps;
    }

    it('lists who maintains the index, a directory or a file', async () => {
      const deps = await indexedRepo();
      await runWith(deps, 'experts', '--root', dir, '--since', '1 year ago');
      expect(out).toContain('Experts for . (directory, 3 commits since 1 year ago, bus factor 1):');
      expect(out).toMatch(/Alice: 2 commits \(67%\), 2 files, /);
      expect(out).toMatch(/Bob: 1 commit \(33%\), 1 file, /);
      expect(process.exitCode).toBeUndefined();
      out = '';
      await runWith(deps, 'experts', 'src/a.ts', '--root', dir);
      expect(out).toContain('Experts for src/a.ts (file, 3 commits, bus factor 1):');
    });

    it('--json passes the filters through and defaults the root', async () => {
      const deps = await indexedRepo();
      const cwd = process.cwd();
      process.chdir(dir);
      try {
        await runWith(
          deps,
          'experts',
          'src/',
          '--json',
          '--include-tests',
          '--language',
          'typescript',
          '--limit',
          '1',
        );
      } finally {
        process.chdir(cwd);
      }
      const result = JSON.parse(out) as {
        path: string;
        scope: string;
        experts: { author: string; commits: number }[];
        total: number;
        testsCounted: boolean;
        filtered: boolean;
      };
      expect(result).toMatchObject({
        path: 'src/',
        scope: 'directory',
        total: 2,
        testsCounted: true,
        filtered: true,
      });
      expect(result.experts).toMatchObject([{ author: 'Alice', commits: 2 }]);
    });

    it('reports an unknown path and exits 1', async () => {
      const deps = await indexedRepo();
      await runWith(deps, 'experts', 'nope/', '--root', dir);
      expect(err).toBe('error: nope/ is not an indexed file or directory\n');
      expect(out).toBe('');
      expect(process.exitCode).toBe(1);
    });

    it('reports a git failure and exits 1', async () => {
      const { deps } = memory();
      await runWith(deps, 'experts', '--root', dir);
      expect(err).toBe(`error: ${dir} is not inside a git repository\n`);
      expect(process.exitCode).toBe(1);
    });

    it.each([
      [['--limit', '0'], /positive integer/],
      [['--limit', '51'], /at most 50/],
    ])('rejects %j', async (args, message) => {
      await run('experts', ...args);
      expect(err).toContain('error:');
      expect(err).toMatch(message);
      expect(process.exitCode).toBe(1);
      process.exitCode = undefined;
    });
  });

  describe('changes', () => {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', dir, '-c', 'user.name=T', '-c', 'user.email=t@t', ...args], {
        stdio: 'ignore',
      });
    const ADD = 'export function add(a: number, b: number): number {\n  return a + b;\n}\n';
    const CALLER =
      "import { add } from './a.js';\nexport function total() {\n  return add(1, 2);\n}\n";

    /** Commits src/a.ts and src/b.ts (b calls add), edits add on disk and re-indexes. */
    async function editedRepo() {
      const { deps } = memory();
      execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main']);
      write('src/a.ts', ADD);
      write('src/b.ts', CALLER);
      write('lib/c.py', 'def other():\n    return 1\n');
      git('add', '-A');
      git('commit', '-m', 'one');
      write('src/a.ts', ADD.replace('a + b', 'a + b + 1'));
      await runWith(deps, 'index', dir);
      out = '';
      return deps;
    }

    it('lists the changed symbols with their callers', async () => {
      const deps = await editedRepo();
      await runWith(deps, 'changes', '--root', dir);
      expect(err).toBe('');
      expect(out).toContain(
        'Changed symbols against HEAD: 1 file, 1 symbol (0 added, 1 modified, 0 removed)',
      );
      expect(out).toContain('src/a.ts');
      expect(out).toContain(
        'add (function) lines 1-3  modified, 1 changed line  1 call site in 1 file',
      );
      expect(process.exitCode).toBeUndefined();
    });

    it('names a function deleted from a file that still exists, in base lines', async () => {
      const deps = await editedRepo();
      write('src/a.ts', ADD + 'export function extra() {\n  return 0;\n}\n');
      git('add', '-A');
      git('commit', '-m', 'two');
      write('src/a.ts', ADD);
      await runWith(deps, 'index', dir);
      out = '';
      await runWith(deps, 'changes', '--root', dir);
      expect(err).toBe('');
      expect(out).toContain('extra (function) lines 4-6 in base  removed, 3 changed lines');
    });

    it('--json prints the result and defaults the root to the working directory', async () => {
      const deps = await editedRepo();
      write('notes/new.ts', 'export const unindexed = 1;\n');
      const cwd = process.cwd();
      process.chdir(dir);
      try {
        await runWith(deps, 'changes', '--json');
      } finally {
        process.chdir(cwd);
      }
      const result = JSON.parse(out) as {
        base: string;
        files: {
          path: string;
          stale: boolean;
          symbols: { name: string; change: string; callSites: number }[];
        }[];
        unindexed: string[];
      };
      expect(result.base).toBe('HEAD');
      expect(result.files).toHaveLength(1);
      expect(result.files[0]).toMatchObject({ path: 'src/a.ts', stale: false });
      expect(result.files[0]!.symbols).toMatchObject([
        { name: 'add', change: 'modified', callSites: 1 },
      ]);
      expect(result.unindexed).toEqual(['notes/new.ts']);
    });

    it('--path and --language filter the files', async () => {
      const deps = await editedRepo();
      write('lib/c.py', 'def other():\n    return 2\n');
      await runWith(deps, 'index', dir);
      out = '';
      await runWith(deps, 'changes', '--root', dir, '--path', 'lib/');
      expect(out).toContain('1 file, 1 symbol');
      expect(out).toContain('lib/c.py');
      expect(out).not.toContain('src/a.ts');
      out = '';
      await runWith(deps, 'changes', '--root', dir, '--language', 'typescript');
      expect(out).toContain('src/a.ts');
      expect(out).not.toContain('lib/c.py');
      out = '';
      await runWith(deps, 'changes', '--root', dir, '--path', 'nowhere/');
      expect(out).toContain('No changed files against HEAD match the filters.');
    });

    it('--include-tests reports changed test files', async () => {
      const deps = await editedRepo();
      write('src/a.test.ts', 'export function checks() {\n  return 1;\n}\n');
      await runWith(deps, 'index', dir);
      out = '';
      await runWith(deps, 'changes', '--root', dir);
      expect(out).toContain('1 test file skipped');
      out = '';
      await runWith(deps, 'changes', '--root', dir, '--include-tests');
      expect(out).toContain('src/a.test.ts');
    });

    it('compares against the merge base with a ref', async () => {
      const deps = await editedRepo();
      git('checkout', '-q', '-b', 'topic');
      git('add', '-A');
      git('commit', '-m', 'edit add');
      await runWith(deps, 'changes', '--root', dir);
      expect(out).toContain('No changes against HEAD.');
      out = '';
      await runWith(deps, 'changes', 'main', '--root', dir);
      expect(out).toContain('Changed symbols against main: 1 file, 1 symbol');
      expect(out).toContain(
        'add (function) lines 1-3  modified, 1 changed line  1 call site in 1 file',
      );
    });

    it('reports an unknown ref and exits 1', async () => {
      const deps = await editedRepo();
      await runWith(deps, 'changes', 'no-such-ref', '--root', dir);
      expect(err).toMatch(/^error: .*no-such-ref/);
      expect(out).toBe('');
      expect(process.exitCode).toBe(1);
    });

    it('reports a directory that is not a git repository and exits 1', async () => {
      const { deps } = memory();
      await runWith(deps, 'changes', '--root', dir);
      expect(err).toBe(`error: ${dir} is not inside a git repository\n`);
      expect(process.exitCode).toBe(1);
    });
  });

  describe('review', () => {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', dir, '-c', 'user.name=T', '-c', 'user.email=t@t', ...args], {
        stdio: 'ignore',
      });
    const ADD = 'export function add(a: number, b: number): number {\n  return a + b;\n}\n';
    const CALLER =
      "import { add } from './a.js';\nexport function total() {\n  return add(1, 2);\n}\n";

    /** Commits src/a.ts and src/b.ts (b calls add), edits add on disk and re-indexes. */
    async function editedRepo() {
      const { deps } = memory();
      execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main']);
      write('src/a.ts', ADD);
      write('src/b.ts', CALLER);
      git('add', '-A');
      git('commit', '-m', 'one');
      write('src/a.ts', ADD.replace('a + b', 'a + b + 1'));
      await runWith(deps, 'index', dir);
      out = '';
      return deps;
    }

    it('prints the called symbols and the changed files by importers', async () => {
      const deps = await editedRepo();
      await runWith(deps, 'review', '--root', dir);
      expect(err).toBe('');
      expect(out).toContain('Review of the working tree against HEAD: 1 file, 1 symbol changed');
      expect(out).toContain('add (function, modified)  1 call site in 1 file');
      expect(out).toContain('src/a.ts (modified, +1 -1, 1 symbol) imported by 1 file');
      expect(process.exitCode).toBeUndefined();
    });

    it('lists the test files to run', async () => {
      const deps = await editedRepo();
      write(
        'src/a.test.ts',
        "import { add } from './a.js';\nexport function checks() {\n  return add(1, 1);\n}\n",
      );
      await runWith(deps, 'index', dir);
      out = '';
      await runWith(deps, 'review', '--root', dir, '--depth', '1', '--limit', '5');
      expect(out).toContain('Tests to run:');
      expect(out).toContain('src/a.test.ts');
    });

    it('--json prints the summary', async () => {
      const deps = await editedRepo();
      await runWith(deps, 'review', '--root', dir, '--json');
      const result = JSON.parse(out) as {
        base: string;
        calledSymbols: { path: string; name: string; callerFiles: number }[];
        files: { path: string; importers: number }[];
        tests: unknown[];
        truncated: boolean;
      };
      expect(result.base).toBe('HEAD');
      expect(result.calledSymbols).toMatchObject([
        { path: 'src/a.ts', name: 'add', callerFiles: 1 },
      ]);
      expect(result.files).toMatchObject([{ path: 'src/a.ts', importers: 1 }]);
      expect(result.tests).toEqual([]);
      expect(result.truncated).toBe(false);
    });

    it('reports an unknown ref and exits 1', async () => {
      const deps = await editedRepo();
      await runWith(deps, 'review', 'no-such-ref', '--root', dir);
      expect(err).toMatch(/^error: .*no-such-ref/);
      expect(out).toBe('');
      expect(process.exitCode).toBe(1);
    });

    it.each([
      [['--limit', '0'], /positive integer/],
      [['--limit', '51'], /at most 50/],
      [['--depth', '6'], /at most 5/],
    ])('rejects %j', async (args, message) => {
      await run('review', ...args);
      expect(err).toContain('error:');
      expect(err).toMatch(message);
      expect(process.exitCode).toBe(1);
      process.exitCode = undefined;
    });
  });

  describe('untested', () => {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', dir, '-c', 'user.name=T', '-c', 'user.email=t@t', ...args], {
        stdio: 'ignore',
      });
    const ADD = 'export function add(a: number, b: number): number {\n  return a + b;\n}\n';
    const CALLER =
      "import { add } from './a.js';\nexport function total() {\n  return add(1, 2);\n}\n";

    /** Commits src/a.ts and src/b.ts (b calls add, no test does), edits add and re-indexes. */
    async function editedRepo() {
      const { deps } = memory();
      execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main']);
      write('src/a.ts', ADD);
      write('src/b.ts', CALLER);
      git('add', '-A');
      git('commit', '-m', 'one');
      write('src/a.ts', ADD.replace('a + b', 'a + b + 1'));
      await runWith(deps, 'index', dir);
      out = '';
      return deps;
    }

    it('lists a changed function that no test calls under Untested', async () => {
      const deps = await editedRepo();
      await runWith(deps, 'untested', '--root', dir);
      expect(err).toBe('');
      expect(out).toContain('Test coverage of changes against HEAD:');
      expect(out).toContain('Untested (no test calls them):');
      expect(out).toContain('add');
      expect(process.exitCode).toBeUndefined();
    });

    it('does not list the function once a test imports the file and calls it', async () => {
      const deps = await editedRepo();
      write(
        'src/a.test.ts',
        "import { add } from './a.js';\nexport function checks() {\n  return add(1, 1);\n}\n",
      );
      await runWith(deps, 'index', dir);
      out = '';
      await runWith(deps, 'untested', '--root', dir, '--depth', '1', '--limit', '5');
      expect(out).not.toContain('Untested (no test calls them):');
    });

    it('--json prints the result', async () => {
      const deps = await editedRepo();
      await runWith(deps, 'untested', '--root', dir, '--json');
      const result = JSON.parse(out) as {
        base: string;
        untested: { path: string; name: string }[];
        truncated: boolean;
      };
      expect(result.base).toBe('HEAD');
      expect(result.untested).toMatchObject([{ path: 'src/a.ts', name: 'add' }]);
      expect(result.truncated).toBe(false);
    });

    it('reports an unknown ref and exits 1', async () => {
      const deps = await editedRepo();
      await runWith(deps, 'untested', 'no-such-ref', '--root', dir);
      expect(err).toMatch(/^error: .*no-such-ref/);
      expect(out).toBe('');
      expect(process.exitCode).toBe(1);
    });

    it.each([
      [['--limit', '0'], /positive integer/],
      [['--limit', '51'], /at most 50/],
      [['--depth', '6'], /at most 5/],
    ])('rejects %j', async (args, message) => {
      await run('untested', ...args);
      expect(err).toContain('error:');
      expect(err).toMatch(message);
      expect(process.exitCode).toBe(1);
      process.exitCode = undefined;
    });
  });

  it('serve --root gives the served runtime the checkout, and --watch does when --root is absent', async () => {
    const { deps } = memory();
    const seen: (Runtime | undefined)[] = [];
    const capture = { ...deps, serve: async (runtime: Runtime) => void seen.push(runtime) };
    await runWith(capture, 'serve', '--root', dir);
    expect(seen.pop()?.root).toBe(dir);
    await runWith(capture, 'serve');
    expect(seen.pop()?.root).toBeUndefined();
    const other = path.join(dir, 'other');
    mkdirSync(other);
    await runWith(capture, 'serve', '--root', other, '--watch', dir);
    expect(seen.pop()?.root).toBe(other);
    await runWith(capture, 'serve', '--watch', dir);
    expect(seen.pop()?.root).toBe(dir);
  });

  it('serve takes the tools from repolens.json, and --tools wins over it', async () => {
    write('.git/HEAD');
    write('repolens.json', JSON.stringify({ tools: ['history'] }));
    const { deps } = memory();
    const seen: (Runtime | undefined)[] = [];
    const capture = {
      ...deps,
      cwd: () => dir,
      serve: async (runtime: Runtime) => void seen.push(runtime),
    };
    await runWith(capture, 'serve');
    expect(seen.pop()?.tools).toEqual(['change_hotspots', 'co_change_pairs', 'file_experts']);
    await runWith(capture, 'serve', '--tools', 'get_symbol, search_code');
    expect(seen.pop()?.tools).toEqual(['search_code', 'get_symbol']);
    await runWith(capture, 'serve', '--tools', 'all');
    expect(seen.pop()?.tools).toHaveLength(30);
  });

  it('serve serves every tool without a selection and rejects bad --tools values', async () => {
    const { deps } = memory();
    const seen: (Runtime | undefined)[] = [];
    const capture = {
      ...deps,
      cwd: () => dir,
      serve: async (runtime: Runtime) => void seen.push(runtime),
    };
    await runWith(capture, 'serve');
    expect(seen.pop()?.tools).toBeUndefined();
    await expect(runWith(capture, 'serve', '--tools', 'nope')).rejects.toThrow(
      'unknown tool or group "nope"',
    );
    await expect(runWith(capture, 'serve', '--tools', ',')).rejects.toThrow(
      'at least one tool or group is needed',
    );
    expect(seen).toHaveLength(0);
  });

  it('tools shows the selection of repolens.json, or previews the given one', async () => {
    write('.git/HEAD');
    write('repolens.json', JSON.stringify({ tools: ['core'] }));
    const deps: Deps = {
      ...memory().deps,
      cwd: () => dir,
      createRuntime: () => {
        throw new Error('tools must not need a store');
      },
    };
    await runWith(deps, 'tools');
    expect(out).toContain('[x] search_code');
    expect(out).toContain('[ ] call_graph');
    expect(out).toContain('Served: 6 of 30 tools');
    out = '';
    await runWith(deps, 'tools', 'call_graph', '--json');
    const report = JSON.parse(out) as { served: { tools: number }; total: { tools: number } };
    expect(report.served.tools).toBe(1);
    expect(report.total.tools).toBe(30);
    expect(process.exitCode).toBeUndefined();
  });

  it('serve --root rejects a path that is not a directory', async () => {
    const { deps } = memory();
    served.length = 0;
    await runWith(deps, 'serve', '--root', path.join(dir, 'missing'));
    expect(err).toContain('is not a directory');
    expect(process.exitCode).toBe(1);
    expect(served).toHaveLength(0);
  });

  it('similar prints the code that resembles a file', async () => {
    const { deps } = memory();
    const body = 'export function load() {\n  return JSON.parse(readFileSync(path));\n}\n';
    write('src/a.ts', body);
    write('src/b.ts', body.replace('load', 'read'));
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'similar', 'src/a.ts');
    expect(out).toContain('Similar to src/a.ts: 1 chunk compared, min score 0.8');
    expect(out).toMatch(/\d\.\d{3} {2}src\/b\.ts:1-3 {2}function read \(like load 1-3\)/);
    expect(out.endsWith('\n')).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it('similar --json and the options print the result as JSON', async () => {
    const { deps } = memory();
    const body = 'export function load() {\n  return 1;\n}\n';
    write('src/a.ts', body);
    write('src/b.ts', body.replace('load', 'read'));
    write('lib/c.ts', body.replace('load', 'fetchIt'));
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(
      deps,
      'similar',
      'src/a.ts',
      '--json',
      '--symbol',
      'load',
      '--scope',
      'src/',
      '--language',
      'typescript',
      '--include-same-file',
      '--limit',
      '5',
      '--min-score',
      '0.5',
    );
    const result = JSON.parse(out) as {
      symbol: string;
      sources: number;
      minScore: number;
      matches: { path: string; score: number }[];
    };
    expect(result).toMatchObject({ symbol: 'load', sources: 1, minScore: 0.5 });
    expect(result.matches.map((m) => m.path)).toEqual(['src/b.ts']);
  });

  it('similar reports an unknown file and an unknown symbol with exit code 1', async () => {
    const { deps } = memory();
    write('src/a.ts', 'export function a() { return 1; }\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'similar', 'a.ts');
    expect(err).toContain('error: a.ts is not indexed.');
    expect(out).toBe('');
    expect(process.exitCode).toBe(1);
    err = '';
    await runWith(deps, 'similar', 'src/a.ts', '--symbol', 'nothing');
    expect(err).toContain('Symbol "nothing" is not defined in src/a.ts');
    expect(out).toBe('');
  });

  it.each(['0', '51', '2.5', 'many'])('similar rejects --limit %s', async (limit) => {
    await run('similar', 'a.ts', '--limit', limit);
    expect(err).toMatch(/positive integer|at most 50/);
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });

  it.each(['-0.1', '1.5', 'high', ''])('similar rejects --min-score "%s"', async (score) => {
    await run('similar', 'a.ts', '--min-score', score);
    expect(err).toContain('must be a number from 0 to 1');
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });

  it('duplicates prints groups of near-duplicate code', async () => {
    const { deps } = memory();
    const body = 'export function load() {\n  return JSON.parse(readFileSync(path));\n}\n';
    write('src/a.ts', body);
    write('src/b.ts', body.replace('load', 'read'));
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'duplicates', '--min-score', '0.5');
    expect(out).toContain('Duplicate code: 1 group (1 pair) among 2 chunks, min score 0.5');
    expect(out).toContain('Group 1: 2 chunks, score ');
    expect(out).toContain('  src/a.ts:1-3  function load');
    expect(out).toContain('  src/b.ts:1-3  function read');
    expect(out.endsWith('\n')).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it('duplicates --json and the options print the result as JSON', async () => {
    const { deps } = memory();
    const body = 'export function load() {\n  return 1;\n}\n';
    write('src/a.ts', body);
    write('src/b.ts', body.replace('load', 'read'));
    write('lib/c.ts', body.replace('load', 'fetchIt'));
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(
      deps,
      'duplicates',
      '--json',
      '--path',
      'src',
      '--language',
      'typescript',
      '--include-tests',
      '--limit',
      '5',
      '--min-score',
      '0.5',
    );
    const result = JSON.parse(out) as {
      scanned: number;
      minScore: number;
      groups: { members: { path: string }[] }[];
    };
    expect(result).toMatchObject({ scanned: 2, minScore: 0.5 });
    expect(result.groups.map((g) => g.members.map((m) => m.path))).toEqual([
      ['src/a.ts', 'src/b.ts'],
    ]);
  });

  it.each(['0', '51', '2.5', 'many'])('duplicates rejects --limit %s', async (limit) => {
    await run('duplicates', '--limit', limit);
    expect(err).toMatch(/positive integer|at most 50/);
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });

  it.each(['-0.1', '1.5', 'high', ''])('duplicates rejects --min-score "%s"', async (score) => {
    await run('duplicates', '--min-score', score);
    expect(err).toContain('must be a number from 0 to 1');
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });

  it('outline prints the symbols of a directory without code', async () => {
    const { deps } = memory();
    write(
      'src/a.ts',
      'export class A {\n  run() {\n    return 1;\n  }\n}\nexport function helper() {\n  return 2;\n}\n',
    );
    write('lib/b.py', 'def other():\n    return 1\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'outline', './src/');
    expect(out).toContain('Outline of src/ (1 file, 3 symbols):');
    expect(out).toContain('  class A  lines 1-1');
    expect(out).toContain('    method run  lines 2-4');
    expect(out).toContain('  function helper  lines 6-8');
    expect(out).not.toContain('return 2');
    expect(out.endsWith('\n')).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it('outline --json, --language and --kind print the filtered result as JSON', async () => {
    const { deps } = memory();
    write(
      'src/a.ts',
      'export class A {\n  run() {\n    return 1;\n  }\n}\nexport function f() {}\n',
    );
    write('lib/b.py', 'def other():\n    return 1\n');
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'outline', '--json', '--language', 'typescript', '--kind', 'method, class');
    const result = JSON.parse(out) as {
      files: { path: string; symbols: { name: string }[] }[];
      totalFiles: number;
    };
    expect(result.totalFiles).toBe(1);
    expect(result.files[0]?.symbols.map((s) => s.name)).toEqual(['A', 'run']);
  });

  it('outline rejects an unknown kind and prints the empty text with exit code 0', async () => {
    const { deps } = memory();
    await runWith(deps, 'outline', '--kind', 'class,widget');
    expect(err).toContain('error: Unknown kind "widget"; use function, method, class');
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    err = '';
    await runWith(deps, 'outline', '--kind', ',');
    expect(err).toContain('(none given)');
    process.exitCode = undefined;
    out = '';
    await runWith(deps, 'outline', 'nowhere');
    expect(out).toBe('Nothing is indexed under nowhere.\n');
    expect(process.exitCode).toBeUndefined();
  });

  it('cycles prints the files that import each other in a ring', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', "import { a } from './a.js';\nexport function b() { return a(); }\n");
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'cycles');
    expect(out).toContain('Import cycles (1) covering 2 files:');
    expect(out).toContain('src/a.ts:1 imports ./b.js -> src/b.ts');
    expect(out.endsWith('\n')).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it('cycles --json --path prints the result as JSON', async () => {
    const { deps } = memory();
    write('src/a.ts', "import { b } from './b.js';\nexport function a() { return b(); }\n");
    write('src/b.ts', "import { a } from './a.js';\nexport function b() { return a(); }\n");
    await runWith(deps, 'index', dir);
    out = '';
    await runWith(deps, 'cycles', '--json', '--path', 'x');
    expect(JSON.parse(out)).toMatchObject({ cycles: [], total: 0, truncated: false });
  });

  it('tests rejects a bad --depth', async () => {
    await run('tests', 'a.ts', '--depth', '0');
    expect(err).toContain('must be a positive integer');
    expect(process.exitCode).toBe(1);
    err = '';
    await run('tests', 'a.ts', '--depth', '6');
    expect(err).toContain('must be at most 5');
  });

  it('serve without --watch does not start a watcher', async () => {
    const { deps } = memory();
    await runWith(deps, 'serve');
    expect(watchCalls).toHaveLength(0);
  });

  it('bench indexes into memory and prints a markdown result', async () => {
    const { deps, store } = memory();
    write('src/auth.ts', 'export function loginUser(password: string) { return password; }\n');
    write('queries.json', '[{"query":"loginUser password","expect":["src/auth.ts"]}]');
    await runWith(
      deps,
      'bench',
      dir,
      '--queries',
      path.join(dir, 'queries.json'),
      '--label',
      'demo',
    );
    expect(out).toContain('### demo');
    expect(out).toContain('| Recall@5 (1 queries) | 100% |');
    expect(out).toContain('| Search mode | hybrid |');
    expect(await store.count()).toBe(0);
  });

  it('bench --qdrant uses the runtime store', async () => {
    const { deps, store } = memory();
    write('src/auth.ts', 'export function loginUser(password: string) { return password; }\n');
    write('queries.json', '[{"query":"loginUser","expect":["src/auth.ts"]}]');
    await runWith(deps, 'bench', dir, '--queries', path.join(dir, 'queries.json'), '--qdrant');
    expect(await store.count()).toBeGreaterThan(0);
  });

  it('bench --mode semantic is shown in the output and other modes are rejected', async () => {
    const { deps } = memory();
    write('src/auth.ts', 'export function loginUser(password: string) { return password; }\n');
    write('queries.json', '[{"query":"loginUser","expect":["src/auth.ts"]}]');
    const queries = path.join(dir, 'queries.json');
    await runWith(deps, 'bench', dir, '--queries', queries, '--mode', 'semantic');
    expect(out).toContain('| Search mode | semantic |');
    out = '';
    await run('bench', dir, '--queries', queries, '--mode', 'bogus');
    expect(err).toContain('must be "hybrid" or "semantic"');
    expect(out).toBe('');
    expect(process.exitCode).toBe(1);
  });

  it('bench reports an invalid queries file', async () => {
    const { deps } = memory();
    write('queries.json', '[]');
    await runWith(deps, 'bench', dir, '--queries', path.join(dir, 'queries.json'));
    expect(err).toContain('non-empty JSON array');
    expect(process.exitCode).toBe(1);
  });

  describe('boundaries', () => {
    const RULES = {
      boundaries: [{ from: 'src/ui', disallow: ['src/db'], description: 'UI stays off the db' }],
    };

    beforeEach(() => {
      // A .git directory makes dir the repo root, so the config lookup never leaves the temp dir.
      mkdirSync(path.join(dir, '.git'));
      vi.stubEnv('REPOLENS_INDEX', '');
    });
    afterEach(() => vi.unstubAllEnvs());

    async function indexProject(deps: Deps): Promise<void> {
      write(
        'src/ui/a.ts',
        "import { x } from '../db/x.js';\nexport function a() { return x(); }\n",
      );
      write('src/ui/a.test.ts', "import { x } from '../db/x.js';\nexport const t = x;\n");
      write('src/db/x.ts', 'export function x() { return 1; }\n');
      await runWith(deps, 'index', dir);
      out = '';
    }

    it('prints the violations and exits with 1', async () => {
      const { deps } = memory();
      write('repolens.json', JSON.stringify(RULES));
      await indexProject(deps);
      await runWith(deps, 'boundaries');
      expect(out).toContain('Boundary violations (1 violation across 1 rule):');
      expect(out).toContain('boundaries[0] (UI stays off the db): 1 violation');
      expect(out).toContain('  src/ui/a.ts:1 imports src/db/x.ts ("../db/x.js")');
      expect(out).not.toContain('a.test.ts');
      expect(out.endsWith('\n')).toBe(true);
      expect(process.exitCode).toBe(1);
    });

    it('--include-tests, --path and --json shape the result', async () => {
      const { deps } = memory();
      write('repolens.json', JSON.stringify(RULES));
      await indexProject(deps);
      await runWith(deps, 'boundaries', '--json', '--include-tests');
      const all = JSON.parse(out) as { total: number; testsChecked: boolean };
      expect(all).toMatchObject({ total: 2, testsChecked: true });
      out = '';
      await runWith(deps, 'boundaries', '--json', '--include-tests', '--path', 'src/other');
      expect(JSON.parse(out)).toMatchObject({ total: 0, filtered: true });
      expect(process.exitCode).toBe(1);
    });

    it('exits with 0 when nothing is violated', async () => {
      const { deps } = memory();
      write(
        'repolens.json',
        JSON.stringify({ boundaries: [{ from: 'src/db', disallow: ['src/ui'] }] }),
      );
      await indexProject(deps);
      await runWith(deps, 'boundaries');
      expect(out).toContain('No boundary violations: 1 rule checked against 1 file.');
      expect(process.exitCode).toBeUndefined();
    });

    it.each([
      ['no repolens.json', undefined],
      ['no boundaries key', {}],
      ['an empty boundaries list', { boundaries: [] }],
    ])('explains how to add rules and exits with 2 with %s', async (_name, config) => {
      const { deps } = memory();
      if (config !== undefined) write('repolens.json', JSON.stringify(config));
      await runWith(deps, 'boundaries');
      expect(err).toContain('error: No boundary rules are configured.');
      expect(err).toContain('"boundaries"');
      expect(out).toBe('');
      expect(process.exitCode).toBe(2);
      expect(requestedIndexes).toEqual([]);
    });

    it('passes --index to createRuntime', async () => {
      const { deps } = memory();
      write('repolens.json', JSON.stringify(RULES));
      await runWith(deps, 'boundaries', '--index', 'team-a');
      expect(requestedIndexes).toEqual(['team-a']);
    });

    it('reports a store failure as an error', async () => {
      const { deps } = memory();
      write('repolens.json', JSON.stringify(RULES));
      const failing = {
        ...deps,
        createRuntime: () => {
          throw new Error('qdrant down');
        },
      };
      await runWith(failing, 'boundaries');
      expect(err).toBe('error: qdrant down\n');
      expect(process.exitCode).toBe(1);
    });

    it('serve gives the served runtime the rules from repolens.json', async () => {
      const { deps } = memory();
      write('repolens.json', JSON.stringify(RULES));
      const seen: Runtime[] = [];
      const capture = { ...deps, serve: async (runtime: Runtime) => void seen.push(runtime) };
      await runWith(capture, 'serve');
      expect(seen.pop()?.boundaries).toEqual([
        { from: 'src/ui/', disallow: ['src/db/'], description: 'UI stays off the db' },
      ]);
      rmSync(path.join(dir, 'repolens.json'));
      await runWith(capture, 'serve');
      expect(seen.pop()?.boundaries).toBeUndefined();
    });
  });

  describe('named indexes', () => {
    it.each([
      ['index', (d: string) => ['index', d]],
      ['search', () => ['search', 'x']],
      ['watch', (d: string) => ['watch', d]],
      ['serve', () => ['serve']],
      ['status', () => ['status']],
      ['deps', () => ['deps', 'a.ts']],
      ['impact', () => ['impact', 'a.ts']],
      ['context', () => ['context', 'a']],
      ['brief', () => ['brief', 'a.ts']],
      ['task', () => ['task', 'a']],
      ['tests', () => ['tests', 'a.ts']],
      ['unused', () => ['unused']],
      ['orphans', () => ['orphans']],
      ['hubs', () => ['hubs']],
      ['hotspots', () => ['hotspots']],
      ['cochange', () => ['cochange']],
      ['experts', () => ['experts']],
      ['changes', (d: string) => ['changes', '--root', d]],
      ['review', (d: string) => ['review', '--root', d]],
      ['untested', (d: string) => ['untested', '--root', d]],
      ['similar', () => ['similar', 'a.ts']],
      ['duplicates', () => ['duplicates']],
      ['outline', () => ['outline']],
      ['cycles', () => ['cycles']],
      ['map', (d: string) => ['map', '-o', path.join(d, 'm.html')]],
      ['bench', (d: string) => ['bench', d, '--queries', path.join(d, 'q.json'), '--qdrant']],
    ])('%s passes --index to createRuntime, and undefined without it', async (_name, args) => {
      const { deps } = memory();
      write('q.json', '[{"query":"x","expect":["a.ts"]}]');
      await runWith(deps, ...args(dir), '--index', 'team-a');
      expect(requestedIndexes).toEqual(['team-a']);
      requestedIndexes.length = 0;
      await runWith(deps, ...args(dir));
      expect(requestedIndexes).toEqual([undefined]);
    });

    it('bench without --qdrant ignores --index', async () => {
      const { deps } = memory();
      write('q.json', '[{"query":"x","expect":["a.ts"]}]');
      await runWith(deps, 'bench', dir, '--queries', path.join(dir, 'q.json'), '--index', 'x');
      expect(requestedIndexes).toEqual([]);
    });

    it('rejects an invalid --index through the real runtime', async () => {
      await run('search', 'x', '--index', 'a b');
      expect(err).toMatch(/^error: .*a b/);
      expect(process.exitCode).toBe(1);
      expect(out).toBe('');
    });

    it('rejects an invalid --index on index before touching the store', async () => {
      const { deps } = memory();
      await runWith(deps, 'index', dir, '--index', 'a b');
      expect(err).toMatch(/^error: /);
      expect(process.exitCode).toBe(1);
      expect(requestedIndexes).toEqual([]);
    });

    it('index prints the index name first', async () => {
      const { deps } = memory();
      await runWith(deps, 'index', dir, '--index', 'team-a');
      expect(out.split('\n')[0]).toBe('Index: team-a');
    });

    it('index falls back to REPOLENS_INDEX, then to the default name', async () => {
      const { deps } = memory();
      const saved = process.env.REPOLENS_INDEX;
      try {
        process.env.REPOLENS_INDEX = 'from-env';
        await runWith(deps, 'index', dir);
        expect(out.split('\n')[0]).toBe('Index: from-env');
        out = '';
        delete process.env.REPOLENS_INDEX;
        await runWith(deps, 'index', dir);
        expect(out.split('\n')[0]).toBe('Index: repolens');
      } finally {
        if (saved === undefined) delete process.env.REPOLENS_INDEX;
        else process.env.REPOLENS_INDEX = saved;
      }
    });

    it('watch and serve --watch print the index name', async () => {
      const { deps } = memory();
      await runWith(deps, 'watch', dir, '--index', 'w');
      expect(out).toContain('Index: w\n');
      served.length = 0;
      err = '';
      await runWith(deps, 'serve', '--watch', dir, '--index', 's');
      expect(err).toContain('Index: s\n');
    });

    it('indexes prints an aligned table', async () => {
      const { deps } = memory();
      indexInfos = [
        { name: 'alpha', chunks: 1200, graphFiles: 80, dimensions: 384 },
        { name: 'repolens', chunks: 5, graphFiles: 2, dimensions: 1536 },
      ];
      await runWith(deps, 'indexes');
      expect(out).toBe(
        [
          'name      chunks  files  dims',
          'alpha       1200     80   384',
          'repolens       5      2  1536',
          '',
        ].join('\n'),
      );
    });

    it('indexes explains when there are none', async () => {
      const { deps } = memory();
      await runWith(deps, 'indexes');
      expect(out).toBe('No indexes yet. Run `repolens index <path>` to create one.\n');
      expect(process.exitCode).toBeUndefined();
    });

    it('indexes reports errors', async () => {
      const { deps } = memory();
      await runWith(
        { ...deps, listIndexes: () => Promise.reject(new Error('qdrant down')) },
        'indexes',
      );
      expect(err).toBe('error: qdrant down\n');
      expect(process.exitCode).toBe(1);
    });

    it('drop without --yes asks for confirmation and deletes nothing', async () => {
      const { deps } = memory();
      await runWith(deps, 'drop', 'old');
      expect(err).toBe(
        'This deletes index "old" and its graph. Run again with --yes to confirm.\n',
      );
      expect(process.exitCode).toBe(1);
      expect(dropCalls).toEqual([]);
    });

    it('drop --yes deletes an existing index', async () => {
      const { deps } = memory();
      await runWith(deps, 'drop', 'old', '--yes');
      expect(dropCalls).toEqual(['old']);
      expect(out).toBe('Dropped index "old".\n');
      expect(process.exitCode).toBeUndefined();
    });

    it('drop --yes reports a missing index', async () => {
      const { deps } = memory();
      dropResult = { chunks: false, graph: false };
      await runWith(deps, 'drop', 'ghost', '--yes');
      expect(err).toBe('No index named "ghost".\n');
      expect(out).toBe('');
      expect(process.exitCode).toBe(1);
    });

    it('drop validates the name before anything else', async () => {
      const { deps } = memory();
      await runWith(deps, 'drop', 'a b', '--yes');
      expect(err).toMatch(/^error: /);
      expect(process.exitCode).toBe(1);
      expect(dropCalls).toEqual([]);
    });

    it('drop reports errors from Qdrant', async () => {
      const { deps } = memory();
      await runWith(
        { ...deps, dropIndex: () => Promise.reject(new Error('boom')) },
        'drop',
        'x',
        '--yes',
      );
      expect(err).toBe('error: boom\n');
      expect(process.exitCode).toBe(1);
    });
  });

  describe('project config (repolens.json)', () => {
    const writeConfig = (rel: string, config: unknown) =>
      write(rel, typeof config === 'string' ? config : JSON.stringify(config));

    beforeEach(() => {
      // A .git directory makes dir the repo root, so the lookup never leaves the temp dir.
      mkdirSync(path.join(dir, '.git'));
      vi.stubEnv('REPOLENS_INDEX', '');
    });
    afterEach(() => vi.unstubAllEnvs());

    it('uses the index from repolens.json in the current directory', async () => {
      const { deps } = memory();
      writeConfig('repolens.json', { index: 'proj-a' });
      await runWith(deps, 'search', 'x');
      expect(requestedIndexes).toEqual(['proj-a']);
    });

    it('lets --index win over repolens.json', async () => {
      const { deps } = memory();
      writeConfig('repolens.json', { index: 'proj-a' });
      await runWith(deps, 'search', 'x', '--index', 'other');
      expect(requestedIndexes).toEqual(['other']);
    });

    it('lets REPOLENS_INDEX win over repolens.json', async () => {
      const { deps } = memory();
      vi.stubEnv('REPOLENS_INDEX', 'envidx');
      writeConfig('repolens.json', { index: 'proj-a' });
      await runWith(deps, 'search', 'x');
      expect(requestedIndexes).toEqual([undefined]);
      expect(resolveIndexName(requestedIndexes[0])).toBe('envidx');
    });

    it('passes undefined without a repolens.json', async () => {
      const { deps } = memory();
      await runWith(deps, 'search', 'x');
      expect(requestedIndexes).toEqual([undefined]);
    });

    it('index <dir> reads repolens.json from that directory, not the current one', async () => {
      const { deps } = memory();
      writeConfig('repolens.json', { index: 'from-cwd' });
      writeConfig('proj/repolens.json', { index: 'from-dir' });
      write('proj/a.ts', 'export const a = 1;\n');
      await runWith(deps, 'index', path.join(dir, 'proj'));
      expect(requestedIndexes).toEqual(['from-dir']);
      expect(out).toContain('from-dir');
    });

    it('index <dir> finds a repolens.json in an ancestor below the git root', async () => {
      const { deps } = memory();
      writeConfig('repolens.json', { index: 'root-idx' });
      write('pkg/deep/a.ts', 'export const a = 1;\n');
      await runWith(deps, 'index', path.join(dir, 'pkg', 'deep'));
      expect(requestedIndexes).toEqual(['root-idx']);
    });

    it('serve --watch reads repolens.json from the watched directory', async () => {
      const { deps } = memory();
      writeConfig('proj/repolens.json', { index: 'watched' });
      await runWith(deps, 'serve', '--watch', path.join(dir, 'proj'));
      expect(requestedIndexes).toEqual(['watched']);
    });

    it('serve --watch honours maxFileSize from repolens.json', async () => {
      const { deps, store } = memory();
      writeConfig('proj/repolens.json', { index: 'watched', maxFileSize: 100 });
      write('proj/small.ts', 'export const a = 1;\n');
      write('proj/big.ts', `export const b = '${'b'.repeat(1000)}';\n`);
      await runWith(deps, 'serve', '--watch', path.join(dir, 'proj'));
      expect([...(await store.listIdsByPath()).keys()].sort()).toEqual([
        'repolens.json',
        'small.ts',
      ]);
    });

    it('index --dry-run honours maxFileSize from repolens.json and lets the flag override it', async () => {
      const { deps } = memory();
      writeConfig('repolens.json', { maxFileSize: 100 });
      write('small.ts', 'a');
      write('big.ts', 'a'.repeat(1000));
      await runWith(deps, 'index', dir, '--dry-run');
      expect(out).toMatch(/typescript\s+1\n/);
      out = '';
      await runWith(deps, 'index', dir, '--dry-run', '--max-file-size', '5000');
      expect(out).toMatch(/typescript\s+2\n/);
    });

    it('fails with exit code 1 on an invalid repolens.json and does not run the action', async () => {
      const { deps } = memory();
      writeConfig('repolens.json', { idnex: 'typo' });
      await expect(runWith(deps, 'search', 'x')).rejects.toThrow();
      expect(err).toContain(path.join(dir, 'repolens.json'));
      expect(err).toContain('unknown key');
      expect(process.exitCode).toBe(1);
      expect(requestedIndexes).toEqual([]);
      expect(out).toBe('');
    });

    it('main reports an invalid repolens.json without throwing', async () => {
      writeConfig('repolens.json', '{ not json');
      const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir);
      await run('status');
      cwd.mockRestore();
      expect(err).toContain('invalid JSON');
      expect(process.exitCode).toBe(1);
    });

    it('indexes and drop ignore a broken repolens.json', async () => {
      const { deps } = memory();
      writeConfig('repolens.json', { bad: true });
      await runWith(deps, 'indexes');
      expect(err).toBe('');
      await runWith(deps, 'drop', 'x', '--yes');
      expect(dropCalls).toEqual(['x']);
      expect(err).toBe('');
      expect(process.exitCode).toBeUndefined();
    });
  });

  describe('init', () => {
    it('creates repolens.json named after the directory', async () => {
      const project = path.join(dir, 'My Repo');
      mkdirSync(project);
      await run('init', project);
      expect(JSON.parse(readFileSync(path.join(project, 'repolens.json'), 'utf8'))).toEqual({
        index: 'my-repo',
      });
      expect(out).toContain('created repolens.json (index "my-repo")');
      expect(process.exitCode).toBeUndefined();
    });

    it('--index and --mcp also write .mcp.json, and a re-run is unchanged', async () => {
      await run('init', dir, '--index', 'x', '--mcp');
      const mcp = JSON.parse(readFileSync(path.join(dir, '.mcp.json'), 'utf8')) as {
        mcpServers: Record<string, unknown>;
      };
      expect(mcp.mcpServers).toHaveProperty('repolens');
      expect(out).toContain('created .mcp.json');
      out = '';
      await run('init', dir, '--index', 'x', '--mcp');
      expect(out).toContain('unchanged repolens.json');
      expect(out).toContain('unchanged .mcp.json');
    });

    it('--mcp --http writes an HTTP entry with the chosen port', async () => {
      await run('init', dir, '--index', 'x', '--mcp', '--http', '9000');
      expect(readFileSync(path.join(dir, '.mcp.json'), 'utf8')).toContain(
        '"url": "http://127.0.0.1:9000/mcp/x"',
      );
      expect(out).toContain('repolens serve --http 9000 --project');
      await run('init', dir, '--index', 'x', '--mcp', '--http', '--force');
      expect(readFileSync(path.join(dir, '.mcp.json'), 'utf8')).toContain(':7420/mcp/x"');
    });

    it('rejects --http without --mcp and writes nothing', async () => {
      await run('init', dir, '--http');
      expect(err).toContain('--http needs --mcp.');
      expect(process.exitCode).toBe(1);
      expect(existsSync(path.join(dir, 'repolens.json'))).toBe(false);
    });

    it('skips an existing different config and overwrites it with --force', async () => {
      write('repolens.json', '{"index":"old"}');
      await run('init', dir, '--index', 'new');
      expect(out).toContain('skipped repolens.json');
      expect(JSON.parse(readFileSync(path.join(dir, 'repolens.json'), 'utf8'))).toEqual({
        index: 'old',
      });
      await run('init', dir, '--index', 'new', '--force');
      expect(JSON.parse(readFileSync(path.join(dir, 'repolens.json'), 'utf8'))).toEqual({
        index: 'new',
      });
    });

    it('rejects an invalid index name', async () => {
      await run('init', dir, '--index', 'bad name');
      expect(err).toMatch(/^error: .*bad name/);
      expect(process.exitCode).toBe(1);
      expect(existsSync(path.join(dir, 'repolens.json'))).toBe(false);
    });

    it('fails on a missing path', async () => {
      await run('init', path.join(dir, 'missing'));
      expect(err).toMatch(/^error: Not a directory/);
      expect(process.exitCode).toBe(1);
    });
  });

  it('doctor exits 1 and prints the failing check', async () => {
    const saved = process.env.QDRANT_URL;
    delete process.env.QDRANT_URL;
    try {
      await run('doctor');
    } finally {
      if (saved !== undefined) process.env.QDRANT_URL = saved;
    }
    expect(out).toContain('FAIL  Qdrant');
    expect(process.exitCode).toBe(1);
  });
});
