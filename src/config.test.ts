import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CONFIG_FILE,
  defaultIndexName,
  findProjectConfig,
  loadProjectConfig,
  readProjectConfig,
} from './config.js';
import { validateIndexName } from './indexes.js';

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'repolens-config-')));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(dir: string, content: string): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, CONFIG_FILE);
  writeFileSync(file, content);
  return file;
}

describe('findProjectConfig', () => {
  it('finds the file in the start directory', () => {
    const file = write(root, '{}');
    expect(findProjectConfig(root)).toBe(file);
  });

  it('finds the file in an ancestor', () => {
    const file = write(root, '{}');
    const deep = join(root, 'a', 'b');
    mkdirSync(deep, { recursive: true });
    expect(findProjectConfig(deep)).toBe(file);
  });

  it('stops at a directory containing .git', () => {
    write(root, '{}');
    const repo = join(root, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    const sub = join(repo, 'src');
    mkdirSync(sub);
    expect(findProjectConfig(sub)).toBeUndefined();
  });

  it('treats .git as a file (worktree or submodule) as the boundary too', () => {
    write(root, '{}');
    const repo = join(root, 'repo');
    mkdirSync(repo);
    writeFileSync(join(repo, '.git'), 'gitdir: elsewhere');
    expect(findProjectConfig(repo)).toBeUndefined();
  });

  it('finds a config in the same directory as .git', () => {
    const repo = join(root, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    const file = write(repo, '{}');
    expect(findProjectConfig(repo)).toBe(file);
  });

  it('returns undefined when there is no config', () => {
    mkdirSync(join(root, '.git'));
    expect(findProjectConfig(root)).toBeUndefined();
  });

  it('walks up to the filesystem root when there is no .git', () => {
    // No config exists anywhere under the temp dir; the walk must terminate.
    const result = findProjectConfig(root);
    expect(result === undefined || result.endsWith(CONFIG_FILE)).toBe(true);
  });

  it('ignores a directory named repolens.json', () => {
    mkdirSync(join(root, '.git'));
    mkdirSync(join(root, CONFIG_FILE));
    expect(findProjectConfig(root)).toBeUndefined();
  });
});

describe('readProjectConfig', () => {
  it('reads both keys and ignores $schema', () => {
    const file = write(
      root,
      JSON.stringify({ $schema: 'https://example.com/s.json', index: 'my-app', maxFileSize: 2048 }),
    );
    expect(readProjectConfig(file)).toEqual({ index: 'my-app', maxFileSize: 2048 });
  });

  it('reads an empty object', () => {
    expect(readProjectConfig(write(root, '{}'))).toEqual({});
  });

  it('rejects invalid JSON', () => {
    const file = write(root, '{ nope');
    expect(() => readProjectConfig(file)).toThrow(new RegExp(`^${escape(file)}: invalid JSON \\(`));
  });

  it('rejects a missing file as unreadable', () => {
    const file = join(root, 'missing.json');
    expect(() => readProjectConfig(file)).toThrow(`${file}: invalid JSON (`);
  });

  it.each(['[]', 'null', '"text"', '5'])('rejects non-object top level %s', (content) => {
    const file = write(root, content);
    expect(() => readProjectConfig(file)).toThrow(`${file}: must be a JSON object`);
  });

  it('rejects unknown keys', () => {
    const file = write(root, '{"indx": "a"}');
    expect(() => readProjectConfig(file)).toThrow(`${file}: unknown key "indx"`);
  });

  it('rejects a non-string $schema', () => {
    const file = write(root, '{"$schema": 1}');
    expect(() => readProjectConfig(file)).toThrow(`${file}: "$schema" must be a string`);
  });

  it('rejects a non-string index', () => {
    const file = write(root, '{"index": 5}');
    expect(() => readProjectConfig(file)).toThrow(`${file}: "index" must be a string`);
  });

  it.each(['"bad name"', '"x_graph"'])('rejects invalid index name %s', (value) => {
    const file = write(root, `{"index": ${value}}`);
    const name = JSON.parse(value) as string;
    let expected = '';
    try {
      validateIndexName(name);
    } catch (error) {
      expected = (error as Error).message;
    }
    expect(expected).not.toBe('');
    expect(() => readProjectConfig(file)).toThrow(`${file}: ${expected}`);
  });

  it.each(['0', '-1', '1.5', '"10"', 'null', '9007199254740993'])(
    'rejects maxFileSize %s',
    (value) => {
      const file = write(root, `{"maxFileSize": ${value}}`);
      expect(() => readProjectConfig(file)).toThrow(
        `${file}: "maxFileSize" must be a positive integer`,
      );
    },
  );
});

describe('loadProjectConfig', () => {
  it('returns the path and parsed config', () => {
    const file = write(root, '{"index": "demo"}');
    const sub = join(root, 'sub');
    mkdirSync(sub);
    expect(loadProjectConfig(sub)).toEqual({ path: file, config: { index: 'demo' } });
  });

  it('returns undefined when no file is found', () => {
    mkdirSync(join(root, '.git'));
    expect(loadProjectConfig(root)).toBeUndefined();
  });

  it('propagates validation errors', () => {
    const file = write(root, '{"bogus": 1}');
    expect(() => loadProjectConfig(root)).toThrow(`${file}: unknown key "bogus"`);
  });
});

describe('defaultIndexName', () => {
  it.each([
    ['My Repo', 'my-repo'],
    ['repo.lens', 'repo-lens'],
    ['__x', 'x'],
    ['!!!', 'repolens'],
    ['a_graph', 'a-graph'],
    ['trailing--', 'trailing'],
    ['/abs/path/Foo', 'foo'],
  ])('%s -> %s', (input, expected) => {
    expect(defaultIndexName(input)).toBe(expected);
  });

  it('cuts long names to at most 48 characters', () => {
    const name = defaultIndexName('a'.repeat(60));
    expect(name).toBe('a'.repeat(48));
  });

  it('trims a dash left at the cut point', () => {
    const name = defaultIndexName(`${'a'.repeat(47)}.b`);
    expect(name).toBe('a'.repeat(47));
  });

  it('always produces a valid index name', () => {
    const odd = [
      '',
      '.',
      '-',
      '_graph',
      'x_graph',
      'x_graph_graph',
      'Ünïcödé',
      'a b  c',
      '---a---',
      '9lives',
      `${'ab_'.repeat(30)}_graph`,
      `${'a'.repeat(42)}_graph`,
      `${'a'.repeat(47)}_graph`,
      '日本語',
      'name with / slash',
    ];
    for (const name of odd) {
      expect(() => validateIndexName(defaultIndexName(join(root, name || 'x')))).not.toThrow();
      expect(() => validateIndexName(defaultIndexName(name))).not.toThrow();
    }
  });
});

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
