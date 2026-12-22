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

export interface HttpServerHandle {
  /** The MCP endpoint, e.g. `http://127.0.0.1:7420/mcp`. */
  url: string;
  close: () => Promise<void>;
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
 * Decides whether a request may reach the MCP server. The Host and Origin checks stop a web page
 * from reading the index through the user's browser (DNS rebinding); the token stops everyone else.
 */
function checkRequest(
  request: IncomingMessage,
  options: { loopback: boolean; token: string | undefined },
): Rejection | undefined {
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
  if ((request.url ?? '').split('?')[0] !== MCP_PATH) {
    return { status: 404, message: `Not found; the MCP endpoint is ${MCP_PATH}` };
  }
  // Every request stands alone, so there is no session to stream from (GET) or to end (DELETE).
  if (request.method !== 'POST') {
    return { status: 405, message: 'Method not allowed; use POST', headers: { allow: 'POST' } };
  }
  return undefined;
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
 * every tool only reads the index, so no request depends on an earlier one.
 * Resolves once the server listens.
 */
export async function serveHttp(
  runtime: Runtime,
  version: string,
  options: HttpServeOptions = {},
): Promise<HttpServerHandle> {
  const host = bareHost(options.host ?? DEFAULT_HTTP_HOST);
  const loopback = isLoopbackHost(host);
  const { token } = options;
  if (!loopback && token === undefined) {
    throw new Error(
      `Refusing to serve on ${host} without a token: set REPOLENS_HTTP_TOKEN, or use a loopback host such as 127.0.0.1.`,
    );
  }

  const http = createHttpServer((request, response) => {
    const rejection = checkRequest(request, { loopback, token });
    if (rejection) {
      sendError(response, rejection);
      return;
    }
    handleMcpRequest(runtime, version, request, response).catch((error: unknown) => {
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
  return {
    url: `http://${host.includes(':') ? `[${host}]` : host}:${port}${MCP_PATH}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        http.close((error) => (error ? reject(error) : resolve()));
        http.closeAllConnections();
      }),
  };
}
