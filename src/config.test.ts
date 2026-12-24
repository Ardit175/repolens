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

describe('readProjectConfig tools', () => {
  it('expands groups and tool names', () => {
    const file = write(root, JSON.stringify({ tools: ['history', 'search_code'] }));
    expect(readProjectConfig(file).tools).toEqual([
      'search_code',
      'change_hotspots',
      'co_change_pairs',
      'file_experts',
    ]);
  });

  it.each([
    ['a string', 'core', '"tools" must be an array of tool or group names'],
    ['a non-string entry', ['core', 1], '"tools" must be an array of tool or group names'],
    ['an empty list', [], '"tools": at least one tool or group is needed'],
    ['an unknown name', ['cor'], '"tools": unknown tool or group "cor"'],
  ])('rejects %s', (_case, tools, message) => {
    const file = write(root, JSON.stringify({ tools }));
    expect(() => readProjectConfig(file)).toThrow(`${file}: ${message}`);
  });
});

describe('readProjectConfig boundaries', () => {
  function boundaries(value: unknown): string {
    return write(root, JSON.stringify({ boundaries: value }));
  }

  it('reads rules and normalises the directories to whole-directory prefixes', () => {
    const file = boundaries([
      {
        from: './src/ui',
        disallow: ['src\\db', 'src/internal/'],
        allow: ['src/db/types'],
        description: 'UI stays off the database',
      },
      { from: '.', disallow: ['vendor'] },
    ]);
    expect(readProjectConfig(file).boundaries).toEqual([
      {
        from: 'src/ui/',
        disallow: ['src/db/', 'src/internal/'],
        allow: ['src/db/types/'],
        description: 'UI stays off the database',
      },
      { from: '', disallow: ['vendor/'] },
    ]);
  });

  it('accepts an empty list and exactly 100 rules', () => {
    expect(readProjectConfig(boundaries([])).boundaries).toEqual([]);
    const rules = Array.from({ length: 100 }, () => ({ from: 'a', disallow: ['b'] }));
    expect(readProjectConfig(boundaries(rules)).boundaries).toHaveLength(100);
  });

  it.each([
    ['not an array', {}, '"boundaries" must be an array of at most 100 rules'],
    [
      'more than 100 rules',
      Array.from({ length: 101 }, () => ({ from: 'a', disallow: ['b'] })),
      '"boundaries" must be an array of at most 100 rules',
    ],
    ['a rule that is not an object', [1], '"boundaries[0]" must be an object'],
    ['a rule that is an array', [[]], '"boundaries[0]" must be an object'],
    ['a missing from', [{ disallow: ['a'] }], '"boundaries[0].from" is required'],
    ['a non-string from', [{ from: 1, disallow: ['a'] }], '"boundaries[0].from" must be a string'],
    [
      'a missing disallow',
      [{ from: 'a', disallow: ['b'] }, { from: 'a', disallow: ['b'] }, { from: 'a' }],
      '"boundaries[2].disallow" must be a non-empty array of strings',
    ],
    [
      'an empty disallow',
      [{ from: 'a', disallow: [] }],
      '"boundaries[0].disallow" must be a non-empty array of strings',
    ],
    [
      'a non-string disallow entry',
      [{ from: 'a', disallow: ['b', 2] }],
      '"boundaries[0].disallow[1]" must be a string',
    ],
    [
      'the root as a disallow entry',
      [{ from: 'a', disallow: ['.'] }],
      '"boundaries[0].disallow[0]" must name a directory, not the repo root',
    ],
    [
      'an empty disallow entry',
      [{ from: 'a', disallow: [''] }],
      '"boundaries[0].disallow[0]" must name a directory, not the repo root',
    ],
    [
      'an absolute path',
      [{ from: '/etc', disallow: ['b'] }],
      '"boundaries[0].from" must be relative to the repo root',
    ],
    [
      'a drive path',
      [{ from: 'a', disallow: ['C:/x'] }],
      '"boundaries[0].disallow[0]" must be relative to the repo root',
    ],
    [
      'a .. segment',
      [{ from: 'a/../b', disallow: ['c'] }],
      '"boundaries[0].from" must not contain ".." segments',
    ],
    [
      'a non-array allow',
      [{ from: 'a', disallow: ['b'], allow: 'b/c' }],
      '"boundaries[0].allow" must be an array of strings',
    ],
    [
      'a .. segment in allow',
      [{ from: 'a', disallow: ['b'], allow: ['../c'] }],
      '"boundaries[0].allow[0]" must not contain ".." segments',
    ],
    [
      'a non-string description',
      [{ from: 'a', disallow: ['b'], description: 3 }],
      '"boundaries[0].description" must be a string',
    ],
    [
      'an unknown key in a rule',
      [{ from: 'a', disallow: ['b'], deny: ['c'] }],
      'unknown key "boundaries[0].deny"',
    ],
  ])('rejects %s', (_name, value, message) => {
    const file = boundaries(value);
    expect(() => readProjectConfig(file)).toThrow(`${file}: ${message}`);
  });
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
