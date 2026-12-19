import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DEFAULT_INDEX, validateIndexName } from './indexes.js';

export const CONFIG_FILE = 'repolens.json';

const MAX_NAME_LENGTH = 48;

export interface ProjectConfig {
  /** Index name for this project; validated with validateIndexName from ./indexes.js. */
  index?: string;
  /** Default for --max-file-size, a positive safe integer (bytes). */
  maxFileSize?: number;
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
