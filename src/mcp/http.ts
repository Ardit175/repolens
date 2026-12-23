import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Runtime } from '../runtime.js';
import { createServer } from './server.js';

export const DEFAULT_HTTP_HOST = '127.0.0.1';
export const DEFAULT_HTTP_PORT = 7420;
export const MCP_PATH = '/mcp';

export interface HttpServeOptions {
  /** Address to listen on, default DEFAULT_HTTP_HOST. Anything but loopback needs a token. */
  host?: string;
  /** Port to listen on, default DEFAULT_HTTP_PORT. 0 picks a free port. */
  port?: number;
  /** When set, every request must send `Authorization: Bearer <token>`. */
  token?: string;
}

export interface HttpEndpoint {
  index: string;
  /** The MCP endpoint of this index, e.g. `http://127.0.0.1:7420/mcp/web`. */
  url: string;
}

export interface HttpServerHandle {
  /** The base endpoint, e.g. `http://127.0.0.1:7420/mcp`. It serves MCP itself only when there is one index. */
  url: string;
  /** One endpoint per served index, in the order given. */
  endpoints: HttpEndpoint[];
  close: () => Promise<void>;
}

/** The endpoint path of one index. Index names are URL-safe by their naming rule. */
export function indexPath(index: string): string {
  return `${MCP_PATH}/${index}`;
}

/** Maps every served path to its runtime. The bare /mcp exists only when it cannot be ambiguous. */
function routeRuntimes(runtimes: readonly Runtime[]): Map<string, Runtime> {
  const routes = new Map<string, Runtime>();
  for (const runtime of runtimes) {
    const path = indexPath(runtime.index);
    if (routes.has(path)) throw new Error(`Index "${runtime.index}" is served twice.`);
    routes.set(path, runtime);
  }
  const [only, ...others] = runtimes;
  if (only === undefined) throw new Error('Nothing to serve: no index given.');
  if (others.length === 0) routes.set(MCP_PATH, only);
  return routes;
}

/** Removes the brackets of an IPv6 host, so `[::1]` and `::1` compare equal. */
function bareHost(host: string): string {
  return host.replace(/^\[(.*)\]$/, '$1').toLowerCase();
}

export function isLoopbackHost(host: string): boolean {
  const bare = bareHost(host);
  return bare === 'localhost' || bare === '::1' || /^127(\.\d{1,3}){3}$/.test(bare);
}

/** The host name inside a URL, or undefined when it does not parse. */
function hostnameOf(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

function isLoopbackUrl(url: string): boolean {
  const hostname = hostnameOf(url);
  return hostname !== undefined && isLoopbackHost(hostname);
}

/** Compares digests, so neither the length nor the first wrong character shows in the timing. */
function sameToken(given: string, expected: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

function bearerToken(request: IncomingMessage): string | undefined {
  return /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
}

interface Rejection {
  status: number;
  message: string;
  headers?: Record<string, string>;
}

/**
 * Finds the runtime a request is for, or the reason it may not reach the MCP server. The Host and Origin checks stop a web page
 * from reading the index through the user's browser (DNS rebinding); the token stops everyone else.
 */
function checkRequest(
  request: IncomingMessage,
  options: { loopback: boolean; token: string | undefined; routes: Map<string, Runtime> },
): Rejection | Runtime {
  const { host, origin } = request.headers;
  if (options.loopback && !isLoopbackUrl(`http://${host ?? ''}`)) {
    return { status: 403, message: 'Host header not allowed' };
  }
  if (origin !== undefined && !isLoopbackUrl(origin)) {
    return { status: 403, message: 'Origin not allowed' };
  }
  if (options.token !== undefined) {
    const given = bearerToken(request);
    if (given === undefined || !sameToken(given, options.token)) {
      return {
        status: 401,
        message: 'Missing or wrong bearer token',
        headers: { 'www-authenticate': 'Bearer' },
      };
    }
  }
  const runtime = options.routes.get((request.url ?? '').split('?')[0] ?? '');
  if (runtime === undefined) {
    const paths = [...options.routes.keys()].join(', ');
    return { status: 404, message: `Not found; this server answers on ${paths}` };
  }
  // Every request stands alone, so there is no session to stream from (GET) or to end (DELETE).
  if (request.method !== 'POST') {
    return { status: 405, message: 'Method not allowed; use POST', headers: { allow: 'POST' } };
  }
  return runtime;
}

function sendError(response: ServerResponse, { status, message, headers }: Rejection): void {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

/** Answers one POST with its own MCP server; the runtime (stores, embedding model) is shared. */
async function handleMcpRequest(
  runtime: Runtime,
  version: string,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const server = createServer(runtime, version);
  const transport = new StreamableHTTPServerTransport();
  response.on('close', () => void server.close());
  await server.connect(transport);
  await transport.handleRequest(request, response);
}

/**
 * Serves MCP over Streamable HTTP, so several clients can share one warm process. It is stateless:
 * every tool only reads the index, so no request depends on an earlier one. Each runtime is served
 * under `/mcp/<index>`, so a client always names the project it wants.
 * Resolves once the server listens.
 */
export async function serveHttp(
  runtimes: readonly Runtime[],
  version: string,
  options: HttpServeOptions = {},
): Promise<HttpServerHandle> {
  const host = bareHost(options.host ?? DEFAULT_HTTP_HOST);
  const loopback = isLoopbackHost(host);
  const { token } = options;
  const routes = routeRuntimes(runtimes);
  if (!loopback && token === undefined) {
    throw new Error(
      `Refusing to serve on ${host} without a token: set REPOLENS_HTTP_TOKEN, or use a loopback host such as 127.0.0.1.`,
    );
  }

  const http = createHttpServer((request, response) => {
    const target = checkRequest(request, { loopback, token, routes });
    if ('status' in target) {
      sendError(response, target);
      return;
    }
    handleMcpRequest(target, version, request, response).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`repolens: HTTP request failed: ${message}\n`);
      if (response.headersSent) response.end();
      else sendError(response, { status: 500, message: 'Internal server error' });
    });
  });

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port ?? DEFAULT_HTTP_PORT, host, () => {
      http.off('error', reject);
      resolve();
    });
  });

  const { port } = http.address() as AddressInfo;
  const origin = `http://${host.includes(':') ? `[${host}]` : host}:${port}`;
  return {
    url: `${origin}${MCP_PATH}`,
    endpoints: runtimes.map(({ index }) => ({ index, url: `${origin}${indexPath(index)}` })),
    close: () =>
      new Promise<void>((resolve, reject) => {
        http.close((error) => (error ? reject(error) : resolve()));
        http.closeAllConnections();
      }),
  };
}
