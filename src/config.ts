import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { toDirectoryPrefix } from './deps.js';
import { DEFAULT_INDEX, validateIndexName } from './indexes.js';
import { resolveTools, type ToolName } from './toolsets.js';

export const CONFIG_FILE = 'repolens.json';

const MAX_NAME_LENGTH = 48;
export const MAX_BOUNDARY_RULES = 100;

/** One import boundary: files under `from` must not import files under any `disallow` directory. */
export interface BoundaryRule {
  /** Directory prefix of the importing files, normalised with a trailing `/` (`''` is the whole repo). */
  from: string;
  /** Directory prefixes (trailing `/`) that files under `from` may not import. */
  disallow: string[];
  /** Directory prefixes (trailing `/`) inside a disallowed directory that may be imported anyway. */
  allow?: string[];
  description?: string;
}

export interface ProjectConfig {
  /** Index name for this project; validated with validateIndexName from ./indexes.js. */
  index?: string;
  /** Default for --max-file-size, a positive safe integer (bytes). */
  maxFileSize?: number;
  /** Import boundary rules checked by `repolens boundaries` and the boundary_violations tool. */
  boundaries?: BoundaryRule[];
  /** MCP tools `serve` offers, expanded from the tool and group names in the file. */
  tools?: ToolName[];
}

export interface LoadedConfig {
  /** Absolute path of the config file. */
  path: string;
  config: ProjectConfig;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Walks from startDir upward and returns the absolute path of the first repolens.json file.
 * A directory containing `.git` (file or directory) is the repo root and the last one searched.
 */
export function findProjectConfig(startDir: string): string | undefined {
  let dir = resolve(startDir);
  for (;;) {
    const candidate = join(dir, CONFIG_FILE);
    if (isFile(candidate)) return candidate;
    if (existsSync(join(dir, '.git'))) return undefined;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

const RULE_KEYS: readonly string[] = ['from', 'disallow', 'allow', 'description'];

/** A directory prefix relative to the repo root: no absolute path and no `..` segment. */
function boundaryPrefix(file: string, field: string, value: unknown, allowRoot: boolean): string {
  if (typeof value !== 'string') {
    throw new Error(`${file}: "${field}" must be a string`);
  }
  const prefix = toDirectoryPrefix(value);
  if (prefix.startsWith('/') || /^[A-Za-z]:/.test(prefix)) {
    throw new Error(`${file}: "${field}" must be relative to the repo root, got "${value}"`);
  }
  if (prefix.split('/').includes('..')) {
    throw new Error(`${file}: "${field}" must not contain ".." segments, got "${value}"`);
  }
  if (prefix === '' && !allowRoot) {
    throw new Error(`${file}: "${field}" must name a directory, not the repo root`);
  }
  return prefix;
}

function prefixList(file: string, field: string, value: unknown, required: boolean): string[] {
  if (!Array.isArray(value) || (required && value.length === 0)) {
    throw new Error(
      `${file}: "${field}" must be ${required ? 'a non-empty' : 'an'} array of strings`,
    );
  }
  return value.map((entry, i) => boundaryPrefix(file, `${field}[${i}]`, entry, false));
}

function readBoundaries(file: string, value: unknown): BoundaryRule[] {
  if (!Array.isArray(value) || value.length > MAX_BOUNDARY_RULES) {
    throw new Error(
      `${file}: "boundaries" must be an array of at most ${MAX_BOUNDARY_RULES} rules`,
    );
  }
  return value.map((raw: unknown, i) => {
    const at = `boundaries[${i}]`;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error(`${file}: "${at}" must be an object`);
    }
    const rule = raw as Record<string, unknown>;
    for (const key of Object.keys(rule)) {
      if (!RULE_KEYS.includes(key)) throw new Error(`${file}: unknown key "${at}.${key}"`);
    }
    if (rule.from === undefined) throw new Error(`${file}: "${at}.from" is required`);
    const result: BoundaryRule = {
      from: boundaryPrefix(file, `${at}.from`, rule.from, true),
      disallow: prefixList(file, `${at}.disallow`, rule.disallow, true),
    };
    if (rule.allow !== undefined) result.allow = prefixList(file, `${at}.allow`, rule.allow, false);
    if (rule.description !== undefined) {
      if (typeof rule.description !== 'string') {
        throw new Error(`${file}: "${at}.description" must be a string`);
      }
      result.description = rule.description;
    }
    return result;
  });
}

function readTools(file: string, value: unknown): ToolName[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    throw new Error(`${file}: "tools" must be an array of tool or group names`);
  }
  try {
    return resolveTools(value);
  } catch (error) {
    throw new Error(`${file}: "tools": ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

/** Reads and validates a config file. Every error message starts with the file path. */
export function readProjectConfig(file: string): ProjectConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${file}: invalid JSON (${reason})`, { cause: error });
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${file}: must be a JSON object`);
  }

  const config: ProjectConfig = {};
  for (const [key, value] of Object.entries(parsed)) {
    switch (key) {
      case '$schema':
        if (typeof value !== 'string') throw new Error(`${file}: "$schema" must be a string`);
        break;
      case 'index':
        if (typeof value !== 'string') throw new Error(`${file}: "index" must be a string`);
        try {
          config.index = validateIndexName(value);
        } catch (error) {
          throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`, {
            cause: error,
          });
        }
        break;
      case 'maxFileSize':
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
          throw new Error(`${file}: "maxFileSize" must be a positive integer`);
        }
        config.maxFileSize = value;
        break;
      case 'boundaries':
        config.boundaries = readBoundaries(file, value);
        break;
      case 'tools':
        config.tools = readTools(file, value);
        break;
      default:
        throw new Error(`${file}: unknown key "${key}"`);
    }
  }
  return config;
}

/** findProjectConfig + readProjectConfig; undefined when no file is found. */
export function loadProjectConfig(startDir: string): LoadedConfig | undefined {
  const path = findProjectConfig(startDir);
  return path === undefined ? undefined : { path, config: readProjectConfig(path) };
}

/** Turns a directory's basename into a valid index name, falling back to "repolens". */
export function defaultIndexName(dir: string): string {
  let name = basename(resolve(dir))
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+$/, '')
    .slice(0, MAX_NAME_LENGTH)
    .replace(/-+$/, '');
  if (name.endsWith('_graph')) name = `${name.slice(0, -'_graph'.length)}-graph`;
  return name === '' ? DEFAULT_INDEX : name;
}
