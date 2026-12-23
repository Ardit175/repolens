import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_PROJECTS, resolveProjects } from './projects.js';

let dir: string;

/** Creates a checkout (its own git root) and returns its path. */
function project(name: string, config?: unknown): string {
  const root = join(dir, name);
  mkdirSync(join(root, '.git'), { recursive: true });
  if (config !== undefined) writeFileSync(join(root, 'repolens.json'), JSON.stringify(config));
  return root;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'repolens-projects-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('resolveProjects', () => {
  it('reads each repolens.json and falls back to the directory name', () => {
    const web = project('web', { index: 'shop-web', maxFileSize: 100 });
    const api = project('My API');
    expect(resolveProjects([web, api], dir)).toEqual([
      { root: web, index: 'shop-web', config: { index: 'shop-web', maxFileSize: 100 } },
      { root: api, index: 'my-api', config: {} },
    ]);
  });

  it('resolves relative paths against the given directory', () => {
    const web = project('web');
    expect(resolveProjects(['web'], dir)[0]?.root).toBe(web);
  });

  it('rejects two projects with the same index and names both', () => {
    const a = project('a', { index: 'same' });
    const b = project('b', { index: 'same' });
    expect(() => resolveProjects([a, b], dir)).toThrow(`${a} and ${b} both use the index "same"`);
    expect(() => resolveProjects([a, a], dir)).toThrow('both use the index');
  });

  it('rejects a missing directory and a file', () => {
    writeFileSync(join(dir, 'file.txt'), 'x');
    expect(() => resolveProjects(['missing'], dir)).toThrow('Not a directory: missing');
    expect(() => resolveProjects(['file.txt'], dir)).toThrow('Not a directory: file.txt');
  });

  it('reports an invalid repolens.json with its path', () => {
    const bad = project('bad', { idnex: 'typo' });
    expect(() => resolveProjects([bad], dir)).toThrow(`${join(bad, 'repolens.json')}: unknown key`);
  });

  it('limits the number of projects', () => {
    const dirs = Array.from({ length: MAX_PROJECTS + 1 }, (_, i) => `p${i}`);
    expect(() => resolveProjects(dirs, dir)).toThrow('Too many projects');
  });
});
