import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultIndexName } from './config.js';
import { formatInitResult, initProject, mcpServerEntry } from './init.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'repolens-init-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const read = (name: string) => readFileSync(join(dir, name), 'utf8');
const write = (name: string, text: string) => writeFileSync(join(dir, name), text, 'utf8');

describe('initProject repolens.json', () => {
  it('creates the file', () => {
    const result = initProject({ dir, index: 'my-repo' });
    expect(result.config).toEqual({ path: join(dir, 'repolens.json'), action: 'created' });
    expect(read('repolens.json')).toBe('{\n  "index": "my-repo"\n}\n');
    expect(result.mcp).toBeUndefined();
    expect(() => read('.mcp.json')).toThrow();
  });

  it('leaves a matching file alone, even with custom formatting', () => {
    const text = '{"index":"my-repo"}';
    write('repolens.json', text);
    expect(initProject({ dir, index: 'my-repo' }).config.action).toBe('unchanged');
    expect(initProject({ dir, index: 'my-repo', force: true }).config.action).toBe('unchanged');
    expect(read('repolens.json')).toBe(text);
  });

  it('skips a different index without force', () => {
    write('repolens.json', '{"index":"other"}');
    expect(initProject({ dir, index: 'my-repo' }).config.action).toBe('skipped');
    expect(read('repolens.json')).toBe('{"index":"other"}');
  });

  it('skips broken json without force', () => {
    write('repolens.json', 'nope');
    expect(initProject({ dir, index: 'a' }).config.action).toBe('skipped');
    expect(read('repolens.json')).toBe('nope');
  });

  it('updates the index with force and keeps other keys', () => {
    write('repolens.json', '{"index":"other","extra":1}');
    expect(initProject({ dir, index: 'new', force: true }).config.action).toBe('updated');
    expect(JSON.parse(read('repolens.json'))).toEqual({ index: 'new', extra: 1 });
    expect(read('repolens.json').endsWith('}\n')).toBe(true);
  });

  it('replaces invalid or non-object content with force', () => {
    write('repolens.json', 'nope');
    expect(initProject({ dir, index: 'a', force: true }).config.action).toBe('updated');
    expect(read('repolens.json')).toBe('{\n  "index": "a"\n}\n');
    write('repolens.json', '[1]');
    expect(initProject({ dir, index: 'a', force: true }).config.action).toBe('updated');
    expect(read('repolens.json')).toBe('{\n  "index": "a"\n}\n');
  });

  it('throws when dir is not a directory', () => {
    expect(() => initProject({ dir: join(dir, 'missing'), index: 'a' })).toThrow('Not a directory');
    write('file.txt', 'x');
    expect(() => initProject({ dir: join(dir, 'file.txt'), index: 'a' })).toThrow(
      `Not a directory: ${join(dir, 'file.txt')}`,
    );
  });
});

describe('initProject .mcp.json', () => {
  it('has the expected server entry', () => {
    expect(mcpServerEntry()).toEqual({
      command: 'npx',
      args: ['-y', '@ardit175/repolens', 'serve', '--watch', '.'],
      env: { QDRANT_URL: '${QDRANT_URL:-http://localhost:6333}' },
    });
  });

  it('creates the file', () => {
    const result = initProject({ dir, index: 'a', mcp: true });
    expect(result.mcp).toEqual({ path: join(dir, '.mcp.json'), action: 'created' });
    expect(read('.mcp.json')).toBe(
      JSON.stringify({ mcpServers: { repolens: mcpServerEntry() } }, null, 2) + '\n',
    );
  });

  it('is unchanged when the entry already matches, without rewriting', () => {
    const text = JSON.stringify({ mcpServers: { repolens: mcpServerEntry() } });
    write('.mcp.json', text);
    expect(initProject({ dir, index: 'a', mcp: true }).mcp?.action).toBe('unchanged');
    expect(read('.mcp.json')).toBe(text);
  });

  it('adds the server and keeps other keys and servers', () => {
    write('.mcp.json', JSON.stringify({ other: 1, mcpServers: { foo: { command: 'x' } } }));
    expect(initProject({ dir, index: 'a', mcp: true }).mcp?.action).toBe('updated');
    expect(JSON.parse(read('.mcp.json'))).toEqual({
      other: 1,
      mcpServers: { foo: { command: 'x' }, repolens: mcpServerEntry() },
    });
  });

  it('adds mcpServers when the file has none', () => {
    write('.mcp.json', '{}');
    expect(initProject({ dir, index: 'a', mcp: true }).mcp?.action).toBe('updated');
    expect(JSON.parse(read('.mcp.json'))).toEqual({ mcpServers: { repolens: mcpServerEntry() } });
  });

  it('skips a different repolens entry without force and replaces it with force', () => {
    const text = JSON.stringify({ mcpServers: { repolens: { command: 'custom' }, foo: {} } });
    write('.mcp.json', text);
    expect(initProject({ dir, index: 'a', mcp: true }).mcp?.action).toBe('skipped');
    expect(read('.mcp.json')).toBe(text);
    expect(initProject({ dir, index: 'a', mcp: true, force: true }).mcp?.action).toBe('updated');
    expect(JSON.parse(read('.mcp.json'))).toEqual({
      mcpServers: { repolens: mcpServerEntry(), foo: {} },
    });
  });

  it('throws on broken json and leaves the file untouched', () => {
    write('.mcp.json', '{ broken');
    for (const force of [false, true]) {
      expect(() => initProject({ dir, index: 'a', mcp: true, force })).toThrow(
        `${join(dir, '.mcp.json')}: not valid JSON, fix or remove it`,
      );
      expect(read('.mcp.json')).toBe('{ broken');
    }
  });

  it('throws when the json is not an object', () => {
    write('.mcp.json', '[]');
    expect(() => initProject({ dir, index: 'a', mcp: true })).toThrow('not valid JSON');
  });

  it('throws when mcpServers is not an object', () => {
    write('.mcp.json', '{"mcpServers":[]}');
    expect(() => initProject({ dir, index: 'a', mcp: true })).toThrow(
      `${join(dir, '.mcp.json')}: "mcpServers" must be an object`,
    );
    expect(read('.mcp.json')).toBe('{"mcpServers":[]}');
  });

  it('works in a nested directory', () => {
    const sub = join(dir, 'sub');
    mkdirSync(sub);
    expect(initProject({ dir: sub, index: 'a', mcp: true }).mcp?.path).toBe(join(sub, '.mcp.json'));
  });
});

describe('initProject .mcp.json for a shared HTTP server', () => {
  const url = () =>
    (JSON.parse(read('.mcp.json')) as { mcpServers: { repolens: { url: string } } }).mcpServers
      .repolens.url;

  it('points at the endpoint of the index and never contains a token', () => {
    const result = initProject({ dir, index: 'web', mcp: true, httpPort: 7420 });
    expect(JSON.parse(read('.mcp.json'))).toEqual({
      mcpServers: {
        repolens: {
          type: 'http',
          url: 'http://127.0.0.1:7420/mcp/web',
          headers: { Authorization: 'Bearer ${REPOLENS_HTTP_TOKEN:-}' },
        },
      },
    });
    expect(result.serveCommand).toBe(`repolens serve --http --project "${dir}"`);
  });

  it('uses another port in the URL and in the serve command', () => {
    const result = initProject({ dir, index: 'web', mcp: true, httpPort: 9000 });
    expect(url()).toBe('http://127.0.0.1:9000/mcp/web');
    expect(result.serveCommand).toContain('--http 9000 ');
  });

  it('uses the index of an existing repolens.json that was not overwritten', () => {
    write('repolens.json', '{"index":"old"}');
    initProject({ dir, index: 'new', mcp: true, httpPort: 7420 });
    expect(url()).toBe('http://127.0.0.1:7420/mcp/old');
    initProject({ dir, index: 'new', mcp: true, httpPort: 7420, force: true });
    expect(url()).toBe('http://127.0.0.1:7420/mcp/new');
  });

  it('falls back to the directory name when that repolens.json names no index', () => {
    write('repolens.json', '{"maxFileSize":100}');
    initProject({ dir, index: 'new', mcp: true, httpPort: 7420 });
    expect(url()).toBe(`http://127.0.0.1:7420/mcp/${defaultIndexName(dir)}`);
  });

  it('replaces a stdio entry only with force', () => {
    initProject({ dir, index: 'web', mcp: true });
    const again = (force: boolean) =>
      initProject({ dir, index: 'web', mcp: true, httpPort: 7420, force }).mcp?.action;
    expect(again(false)).toBe('skipped');
    expect(again(true)).toBe('updated');
    expect(again(false)).toBe('unchanged');
  });
});

describe('formatInitResult', () => {
  const config = (action: 'created' | 'updated' | 'unchanged' | 'skipped') => ({
    path: '/p/repolens.json',
    action,
  });
  const mcp = (action: 'created' | 'updated' | 'unchanged' | 'skipped') => ({
    path: '/p/.mcp.json',
    action,
  });

  it('describes a config only run', () => {
    expect(formatInitResult({ config: config('created') }, 'my-repo')).toBe(
      'created repolens.json (index "my-repo")\n' +
        'Next: repolens index . then add the server with repolens init --mcp or see README\n',
    );
  });

  it('tells how to start the shared server', () => {
    const text = formatInitResult(
      {
        config: config('created'),
        mcp: mcp('created'),
        serveCommand: 'repolens serve --http --project "/p"',
      },
      'x',
    );
    expect(text).toContain('run repolens serve --http --project "/p" (repeat --project');
    expect(text.match(/Next:/g)).toHaveLength(1);
  });

  it('describes every config action', () => {
    expect(formatInitResult({ config: config('updated') }, 'x')).toContain(
      'updated repolens.json (index "x")',
    );
    expect(formatInitResult({ config: config('unchanged') }, 'x')).toContain(
      'unchanged repolens.json\n',
    );
    expect(formatInitResult({ config: config('skipped') }, 'x')).toContain(
      'skipped repolens.json: already exists, use --force to overwrite',
    );
  });

  it('describes every mcp action and the Qdrant hint', () => {
    const out = (a: 'created' | 'updated' | 'unchanged' | 'skipped') =>
      formatInitResult({ config: config('created'), mcp: mcp(a) }, 'x');
    expect(out('created')).toContain('created .mcp.json with the repolens server');
    expect(out('updated')).toContain('updated .mcp.json: set the repolens server');
    expect(out('unchanged')).toContain('unchanged .mcp.json\n');
    expect(out('skipped')).toContain(
      'skipped .mcp.json: a different "repolens" server exists, use --force to replace it',
    );
    expect(out('created')).toMatch(/docker compose up -d qdrant.*\n$/);
  });
});
