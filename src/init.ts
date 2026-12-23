import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { CONFIG_FILE, defaultIndexName, readProjectConfig } from './config.js';
import { DEFAULT_HTTP_HOST, DEFAULT_HTTP_PORT, indexPath } from './mcp/http.js';

export interface InitOptions {
  /** Project directory (must exist and be a directory, else throw Error `Not a directory: <dir>`). */
  dir: string;
  /** Index name to write; the caller has already validated it. */
  index: string;
  /** Also add the repolens server to <dir>/.mcp.json. */
  mcp?: boolean;
  /** With `mcp`: point the entry at a shared `repolens serve --http` on this port instead of starting one. */
  httpPort?: number;
  /** Overwrite an existing repolens.json / an existing "repolens" entry in .mcp.json. */
  force?: boolean;
}

export type FileAction = 'created' | 'updated' | 'unchanged' | 'skipped';

export interface InitResult {
  /** The project config, with its absolute path. */
  config: { path: string; action: FileAction };
  /** The Claude Code server file. Present only when `options.mcp` was set. */
  mcp?: { path: string; action: FileAction };
  /** The command that starts the shared server. Present only when `options.httpPort` was set. */
  serveCommand?: string;
}

const MCP_NAME = '.mcp.json';

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parses JSON text, returning undefined when it is not valid JSON. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

/** The .mcp.json entry that starts a stdio server for this project. */
export function mcpServerEntry(): JsonObject {
  return {
    command: 'npx',
    args: ['-y', '@ardit175/repolens', 'serve', '--watch', '.'],
    env: { QDRANT_URL: '${QDRANT_URL:-http://localhost:6333}' },
  };
}

/**
 * The .mcp.json entry of a project on a shared HTTP server. The token stays a variable reference,
 * so the file can be committed; it expands to nothing when the server needs no token.
 */
export function mcpHttpEntry(index: string, port: number): JsonObject {
  return {
    type: 'http',
    url: `http://${DEFAULT_HTTP_HOST}:${port}${indexPath(index)}`,
    headers: { Authorization: 'Bearer ${REPOLENS_HTTP_TOKEN:-}' },
  };
}

/** The index `serve --project <dir>` uses: a skipped repolens.json keeps its own name. */
function servedIndex(dir: string, config: InitResult['config'], index: string): string {
  if (config.action !== 'skipped') return index;
  return readProjectConfig(config.path).index ?? defaultIndexName(dir);
}

function writeConfig(path: string, index: string, force: boolean): FileAction {
  if (!existsSync(path)) {
    writeJson(path, { index });
    return 'created';
  }
  const existing = parseJson(readFileSync(path, 'utf8'));
  if (isObject(existing) && existing.index === index) return 'unchanged';
  if (!force) return 'skipped';
  writeJson(path, isObject(existing) ? { ...existing, index } : { index });
  return 'updated';
}

function writeMcp(path: string, entry: JsonObject, force: boolean): FileAction {
  if (!existsSync(path)) {
    writeJson(path, { mcpServers: { repolens: entry } });
    return 'created';
  }
  const root = parseJson(readFileSync(path, 'utf8'));
  if (!isObject(root)) throw new Error(`${path}: not valid JSON, fix or remove it`);
  const servers = root.mcpServers ?? {};
  if (!isObject(servers)) throw new Error(`${path}: "mcpServers" must be an object`);
  if (isDeepStrictEqual(servers.repolens, entry)) return 'unchanged';
  if (servers.repolens !== undefined && !force) return 'skipped';
  writeJson(path, { ...root, mcpServers: { ...servers, repolens: entry } });
  return 'updated';
}

/** Writes repolens.json in `dir` and, when asked, adds the repolens server to its .mcp.json. */
export function initProject(options: InitOptions): InitResult {
  const dir = resolve(options.dir);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new Error(`Not a directory: ${options.dir}`);
  }
  const force = options.force ?? false;
  const configPath = join(dir, CONFIG_FILE);
  const result: InitResult = {
    config: { path: configPath, action: writeConfig(configPath, options.index, force) },
  };
  if (options.mcp) {
    const mcpPath = join(dir, MCP_NAME);
    const { httpPort } = options;
    const entry =
      httpPort === undefined
        ? mcpServerEntry()
        : mcpHttpEntry(servedIndex(dir, result.config, options.index), httpPort);
    result.mcp = { path: mcpPath, action: writeMcp(mcpPath, entry, force) };
    if (httpPort !== undefined) {
      const port = httpPort === DEFAULT_HTTP_PORT ? '' : ` ${httpPort}`;
      result.serveCommand = `repolens serve --http${port} --project ${JSON.stringify(dir)}`;
    }
  }
  return result;
}

function describeConfig(action: FileAction, index: string): string {
  const name = CONFIG_FILE;
  switch (action) {
    case 'created':
      return `created ${name} (index "${index}")`;
    case 'updated':
      return `updated ${name} (index "${index}")`;
    case 'unchanged':
      return `unchanged ${name}`;
    case 'skipped':
      return `skipped ${name}: already exists, use --force to overwrite`;
  }
}

function describeMcp(action: FileAction): string {
  const name = MCP_NAME;
  switch (action) {
    case 'created':
      return `created ${name} with the repolens server`;
    case 'updated':
      return `updated ${name}: set the repolens server`;
    case 'unchanged':
      return `unchanged ${name}`;
    case 'skipped':
      return `skipped ${name}: a different "repolens" server exists, use --force to replace it`;
  }
}

/** Human readable summary of an init run, one line per file plus a next step. Ends with a newline. */
export function formatInitResult(result: InitResult, index: string): string {
  const lines = [describeConfig(result.config.action, index)];
  if (result.mcp) lines.push(describeMcp(result.mcp.action));
  if (result.serveCommand !== undefined) {
    lines.push(
      `Next: start Qdrant (docker compose up -d qdrant), run ${result.serveCommand} (repeat --project to share it with more projects) and restart Claude Code`,
    );
    return lines.join('\n') + '\n';
  }
  lines.push(
    result.mcp
      ? 'Next: start Qdrant (docker compose up -d qdrant) and restart Claude Code; the server indexes this directory on start'
      : 'Next: repolens index . then add the server with repolens init --mcp or see README',
  );
  return lines.join('\n') + '\n';
}
