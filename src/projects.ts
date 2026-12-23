import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { defaultIndexName, loadProjectConfig, type ProjectConfig } from './config.js';

/** Enough for one developer's checkouts; each project costs a file watcher and an index pass. */
export const MAX_PROJECTS = 20;

export interface Project {
  /** Absolute path of the checkout. */
  root: string;
  /** Index name from its repolens.json, else named after the directory (as `repolens init` does). */
  index: string;
  config: ProjectConfig;
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

/**
 * Reads the settings of every directory one server should serve. All of them are checked before
 * anything is indexed. Two projects may not share an index: each index pass removes the files it
 * does not find, so they would keep deleting each other's chunks.
 */
export function resolveProjects(dirs: readonly string[], cwd: string): Project[] {
  if (dirs.length > MAX_PROJECTS) {
    throw new Error(
      `Too many projects: ${dirs.length}, the most one server takes is ${MAX_PROJECTS}.`,
    );
  }
  const byIndex = new Map<string, Project>();
  for (const dir of dirs) {
    const root = resolve(cwd, dir);
    if (!isDirectory(root)) throw new Error(`Not a directory: ${dir}`);
    const config = loadProjectConfig(root)?.config ?? {};
    const index = config.index ?? defaultIndexName(root);
    const other = byIndex.get(index);
    if (other !== undefined) {
      throw new Error(
        `${other.root} and ${root} both use the index "${index}". Give one its own name with \`repolens init <path> --index <name>\`.`,
      );
    }
    byIndex.set(index, { root, index, config });
  }
  return [...byIndex.values()];
}
