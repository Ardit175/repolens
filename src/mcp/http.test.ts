import { request as httpRequest } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InMemoryGraphStore } from '../graph/store.js';
import { InMemoryVectorStore } from '../store/index.js';
import { seededRuntime } from './fixtures.js';
import { isLoopbackHost, serveHttp, type HttpServeOptions, type HttpServerHandle } from './http.js';

const TOKEN = 'test-token-123';
const handles: HttpServerHandle[] = [];
const clients: Client[] = [];

async function start(options: HttpServeOptions = {}): Promise<HttpServerHandle> {
  const handle = await serveHttp([await seededRuntime()], '1.2.3', {
    port: 0,
    ...options,
  });
  handles.push(handle);
  return handle;
}

async function connect(url: string, token?: string): Promise<Client> {
  const client = new Client({ name: 'http-test', version: '0' });
  const headers: Record<string, string> =
    token === undefined ? {} : { authorization: `Bearer ${token}` };
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
  );
  clients.push(client);
  return client;
}

interface Reply {
  status: number;
  headers: Record<string, unknown>;
  body: string;
}

/** Sends a raw request, because fetch does not let a test set the Host header. */
function send(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      url,
      {
        method: options.method ?? 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...options.headers,
        },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (body += chunk));
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body }),
        );
      },
    );
    request.on('error', reject);
    request.end(options.body ?? LIST_TOOLS);
  });
}

const LIST_TOOLS = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
});

describe('serveHttp', () => {
  it('serves tools and prompts to an MCP client', async () => {
    const { url } = await start();
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const client = await connect(url);
    expect(client.getServerVersion()).toMatchObject({ name: 'repolens', version: '1.2.3' });
    expect((await client.listTools()).tools).toHaveLength(28);
    expect((await client.listPrompts()).prompts).toHaveLength(3);
    const found = await client.callTool({ name: 'get_symbol', arguments: { name: 'login' } });
    expect(JSON.stringify(found.content)).toContain('password.length');
    const missing = await client.callTool({ name: 'get_symbol', arguments: { name: 'nope' } });
    expect(missing.isError).toBe(true);
  });

  it('answers several clients at the same time from one runtime', async () => {
    const { url } = await start();
    const several = await Promise.all([connect(url), connect(url), connect(url)]);
    const names = ['login', 'logout', 'openDatabase'];
    const results = await Promise.all(
      several.map((client, i) =>
        client.callTool({ name: 'get_symbol', arguments: { name: names[i] } }),
      ),
    );
    results.forEach((result, i) => expect(JSON.stringify(result.content)).toContain(names[i]));
  });

  it('serves each index under its own path and keeps their data apart', async () => {
    const web = { ...(await seededRuntime()), index: 'web' };
    const empty = {
      ...web,
      index: 'api',
      store: new InMemoryVectorStore(),
      graph: new InMemoryGraphStore(),
    };
    const handle = await serveHttp([web, empty], '1.2.3', { port: 0 });
    handles.push(handle);
    expect(handle.endpoints).toEqual([
      { index: 'web', url: `${handle.url}/web` },
      { index: 'api', url: `${handle.url}/api` },
    ]);
    const login = { name: 'get_symbol', arguments: { name: 'login' } };
    const [webClient, apiClient] = await Promise.all(
      handle.endpoints.map(({ url }) => connect(url)),
    );
    expect(JSON.stringify((await webClient!.callTool(login)).content)).toContain('password.length');
    expect((await apiClient!.callTool(login)).isError).toBe(true);

    for (const path of ['', '/', '/other', '/web/extra']) {
      const reply = await send(`${handle.url}${path}`);
      expect(reply.status).toBe(404);
      expect(reply.body).toContain('/mcp/web, /mcp/api');
    }
  });

  it('serves a single index under /mcp and under its own name', async () => {
    const { url, endpoints } = await start();
    expect(endpoints).toHaveLength(1);
    expect((await send(url)).status).toBe(200);
    expect((await send(endpoints[0]!.url)).status).toBe(200);
    expect((await send(`${url}/other-project`)).status).toBe(404);
  });

  it('does not name the served indexes to a client without the token', async () => {
    const { url } = await start({ token: TOKEN });
    const reply = await send(`${url}/guess`);
    expect(reply.status).toBe(401);
    expect(reply.body).not.toContain('/mcp/');
  });

  it('refuses to serve no index or the same index twice', async () => {
    const runtime = await seededRuntime();
    await expect(serveHttp([], '1.2.3', { port: 0 })).rejects.toThrow('Nothing to serve');
    await expect(serveHttp([runtime, runtime], '1.2.3', { port: 0 })).rejects.toThrow(
      `Index "${runtime.index}" is served twice.`,
    );
  });

  it('requires the bearer token when one is set', async () => {
    const { url } = await start({ token: TOKEN });
    for (const authorization of [undefined, 'Bearer wrong', `Basic ${TOKEN}`, 'Bearer ']) {
      const reply = await send(url, { headers: authorization ? { authorization } : {} });
      expect(reply.status).toBe(401);
      expect(reply.headers['www-authenticate']).toBe('Bearer');
      expect(reply.body).not.toContain(TOKEN);
    }
    const client = await connect(url, TOKEN);
    expect((await client.listTools()).tools).toHaveLength(28);
  });

  it('refuses to listen beyond loopback without a token', async () => {
    await expect(start({ host: '0.0.0.0' })).rejects.toThrow('REPOLENS_HTTP_TOKEN');
    const { url } = await start({ host: '0.0.0.0', token: TOKEN });
    const local = url.replace('0.0.0.0', '127.0.0.1');
    const headers = { host: 'build-box:7420', authorization: `Bearer ${TOKEN}` };
    expect((await send(local, { headers })).status).toBe(200);
    expect((await send(local, { headers: { host: 'build-box:7420' } })).status).toBe(401);
  });

  it('rejects foreign Host and Origin headers', async () => {
    const { url } = await start();
    const status = async (headers: Record<string, string>) => (await send(url, { headers })).status;
    expect(await status({ host: 'evil.example' })).toBe(403);
    expect(await status({ host: '127.0.0.1.evil.example' })).toBe(403);
    expect(await status({ origin: 'https://evil.example' })).toBe(403);
    expect(await status({ origin: 'null' })).toBe(403);
    expect(await status({ host: 'localhost:7420' })).toBe(200);
    expect(await status({ origin: 'http://localhost:3000' })).toBe(200);
  });

  it('answers 404 off the endpoint and 405 for other methods', async () => {
    const { url } = await start();
    expect((await send(url.replace('/mcp', '/other'))).status).toBe(404);
    for (const method of ['GET', 'DELETE', 'OPTIONS']) {
      const reply = await send(url, { method, body: '' });
      expect(reply.status).toBe(405);
      expect(reply.headers.allow).toBe('POST');
    }
  });

  it('answers 400 for a body that is not JSON and keeps serving', async () => {
    const { url } = await start();
    expect((await send(url, { body: '{not json' })).status).toBe(400);
    expect((await send(url)).status).toBe(200);
  });

  it('hides the cause of an unexpected failure from the client and logs it', async () => {
    const runtime = await seededRuntime();
    const { StreamableHTTPServerTransport } =
      await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
    vi.spyOn(StreamableHTTPServerTransport.prototype, 'handleRequest').mockRejectedValue(
      new Error('internal detail'),
    );
    const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const handle = await serveHttp([runtime], '1.2.3', { port: 0 });
    handles.push(handle);
    const reply = await send(handle.url);
    expect(reply.status).toBe(500);
    expect(reply.body).not.toContain('internal detail');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('internal detail'));
  });

  it('reports a port that is already in use', async () => {
    const { url } = await start();
    await expect(start({ port: Number(new URL(url).port) })).rejects.toThrow('EADDRINUSE');
  });
});

describe('isLoopbackHost', () => {
  it.each(['localhost', 'LOCALHOST', '127.0.0.1', '127.8.8.8', '::1', '[::1]'])(
    'accepts %s',
    (host) => expect(isLoopbackHost(host)).toBe(true),
  );
  it.each(['0.0.0.0', '::', '192.168.1.5', '127.evil.example', 'localhost.evil.example', ''])(
    'rejects "%s"',
    (host) => expect(isLoopbackHost(host)).toBe(false),
  );
});
