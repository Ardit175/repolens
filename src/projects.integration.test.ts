import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildProgram, defaultDeps, type Deps } from './cli.js';
import { dropIndex, qdrantConnection } from './indexes.js';
import { serveHttp, type HttpServerHandle } from './mcp/http.js';
import { createRuntime } from './runtime.js';
import { FakeEmbeddingProvider } from './testing.js';
import { watchRepository, type Watcher } from './watch.js';

describe.skipIf(!process.env.QDRANT_URL)('serve --project (Qdrant integration)', () => {
  const run = randomUUID().slice(0, 8);
  const names = { web: `test-web-${run}`, api: `test-api-${run}` };
  const dir = mkdtempSync(join(tmpdir(), 'repolens-shared-'));
  const watchers: Watcher[] = [];
  const clients: Client[] = [];
  let handle: HttpServerHandle | undefined;

  afterAll(async () => {
    await Promise.all(clients.map((client) => client.close()));
    await Promise.all(watchers.map((watcher) => watcher.close()));
    await handle?.close();
    for (const name of Object.values(names)) await dropIndex(qdrantConnection(), name);
    rmSync(dir, { recursive: true, force: true });
  });

  async function connect(url: string): Promise<Client> {
    const client = new Client({ name: 'shared-test', version: '0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(url)));
    clients.push(client);
    return client;
  }

  async function files(client: Client): Promise<string> {
    return JSON.stringify((await client.callTool({ name: 'list_files', arguments: {} })).content);
  }

  it('keeps two watched projects apart in one server and picks up edits', async () => {
    for (const [name, index] of Object.entries(names)) {
      mkdirSync(join(dir, name, '.git'), { recursive: true });
      writeFileSync(join(dir, name, 'repolens.json'), JSON.stringify({ index }));
      writeFileSync(join(dir, name, `${name}.ts`), `export function ${name}Main() {}\n`);
    }
    const log: string[] = [];
    const deps: Deps = {
      ...defaultDeps,
      cwd: () => dir,
      createRuntime: (index, embeddings) =>
        createRuntime(process.env, {
          ...(index === undefined ? {} : { index }),
          embeddings: embeddings ?? new FakeEmbeddingProvider(),
        }),
      watch: (options) => {
        const watcher = watchRepository(options);
        watchers.push(watcher);
        return watcher;
      },
      serveHttp: async (runtimes, version, options) => {
        handle = await serveHttp(runtimes, version, { ...options, port: 0 });
        return handle;
      },
    };
    const io = { out: () => {}, err: (text: string) => void log.push(text) };
    const args = ['serve', '--http', '--project', 'web', '--project', 'api'];
    await buildProgram(io, deps).parseAsync(['node', 'repolens', ...args]);
    expect(
      handle?.endpoints.map(({ index }) => index),
      log.join(''),
    ).toEqual([names.web, names.api]);

    const [web, api] = await Promise.all(handle!.endpoints.map(({ url }) => connect(url)));
    expect(await files(web!)).toContain('web.ts');
    expect(await files(web!)).not.toContain('api.ts');
    expect(await files(api!)).toContain('api.ts');

    writeFileSync(join(dir, 'api', 'added.ts'), 'export function added() {}\n');
    await vi.waitFor(async () => expect(await files(api!)).toContain('added.ts'), {
      timeout: 10_000,
      interval: 100,
    });
    expect(await files(web!)).not.toContain('added.ts');
  }, 20_000);
});
