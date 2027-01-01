import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chunkFile } from '../chunker/index.js';
import { extractGraph } from '../graph/index.js';
import type { Runtime } from '../runtime.js';
import { chunkId } from '../store/index.js';
import { FakeEmbeddingProvider, indexSources } from '../testing.js';
import { SOURCES, seededRuntime } from './fixtures.js';
import { TOOL_NAMES, type ToolName } from '../toolsets.js';
import { createServer } from './server.js';

let client: Client;
let runtime: Runtime;

async function connect(
  withTests = false,
  root?: string,
  tools?: readonly ToolName[],
): Promise<void> {
  runtime = await seededRuntime({ withTests });
  if (root !== undefined) runtime.root = root;
  if (tools !== undefined) runtime.tools = tools;
  const server = createServer(runtime, '1.2.3');
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
}

beforeEach(async () => {
  await connect();
});

afterEach(async () => {
  await client.close();
});

async function call(name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  return { isError: result.isError === true, text: content[0]?.text ?? '' };
}

describe('repolens MCP server', () => {
  it('identifies itself and advertises the thirty tools with schemas', async () => {
    expect(client.getServerVersion()).toMatchObject({ name: 'repolens', version: '1.2.3' });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'affected_tests',
      'boundary_violations',
      'call_graph',
      'call_path',
      'change_hotspots',
      'change_impact',
      'changed_symbols',
      'co_change_pairs',
      'duplicate_code',
      'file_brief',
      'file_context',
      'file_dependencies',
      'file_experts',
      'find_references',
      'get_symbol',
      'hub_files',
      'import_cycles',
      'index_status',
      'list_files',
      'method_implementations',
      'review_summary',
      'search_code',
      'similar_code',
      'symbol_context',
      'symbol_outline',
      'task_context',
      'type_hierarchy',
      'unimported_files',
      'untested_changes',
      'unused_symbols',
    ]);
    const search = tools.find((t) => t.name === 'search_code');
    expect(search?.inputSchema.required).toEqual(['query']);
    expect(search?.annotations?.readOnlyHint).toBe(true);
  });

  it('registers exactly the tools that the groups name', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
  });

  it('serves only the selected tools and keeps the prompts', async () => {
    await client.close();
    await connect(false, undefined, ['get_symbol', 'list_files']);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['get_symbol', 'list_files']);
    expect((await call('list_files', {})).text).toContain('src/db.ts');
    const left = await call('search_code', { query: 'login' });
    expect(left.isError).toBe(true);
    expect(left.text).toContain('Tool search_code disabled');
    expect((await client.listPrompts()).prompts).toHaveLength(3);
    const prompt = await client.getPrompt({
      name: 'before_editing',
      arguments: { file: 'src/db.ts' },
    });
    expect(JSON.stringify(prompt.messages)).toContain('repolens file_brief');
  });

  it('search_code returns matching code', async () => {
    const { isError, text } = await call('search_code', {
      query: 'openDatabase url connected',
      limit: 1,
    });
    expect(isError).toBe(false);
    expect(text).toContain('src/db.ts');
  });

  it('search_code puts a named symbol first and supports mode semantic', async () => {
    const hybrid = await call('search_code', { query: 'AuthService.login', limit: 1 });
    expect(hybrid.isError).toBe(false);
    expect(hybrid.text.split('\n')[0]).toMatch(/AuthService\.login .*name match$/);
    const semantic = await call('search_code', { query: 'login', limit: 1, mode: 'semantic' });
    expect(semantic.isError).toBe(false);
    expect(semantic.text).not.toContain('name match');
    const bad = await call('search_code', { query: 'login', mode: 'bogus' });
    expect(bad.isError).toBe(true);
  });

  it('get_symbol returns code for a known symbol and an error result for an unknown one', async () => {
    const found = await call('get_symbol', { name: 'AuthService.login' });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('password.length');
    const missing = await call('get_symbol', { name: 'nothing' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('No symbol named "nothing"');
  });

  it('index_status describes the index and takes no input', async () => {
    const { isError, text } = await call('index_status', {});
    expect(isError).toBe(false);
    expect(text).toContain('Index: test');
    expect(text).toContain('Files: 3');
    expect(text).toContain('Watching: no');
    const tool = (await client.listTools()).tools.find((t) => t.name === 'index_status');
    expect(tool?.annotations?.readOnlyHint).toBe(true);
  });

  it('list_files lists and filters', async () => {
    const all = await call('list_files', {});
    expect(all.text).toContain('3 files');
    const some = await call('list_files', { path: 'scripts/' });
    expect(some.text).toBe('1 file\nscripts/seed.py');
  });

  it('file_context returns the outline of a file', async () => {
    const { isError, text } = await call('file_context', { path: 'src/db.ts' });
    expect(isError).toBe(false);
    expect(text).toContain('- openDatabase (function)');
    expect((await call('file_context', { path: 'nope.ts' })).isError).toBe(true);
  });

  it('file_dependencies shows imports and importers and reports unknown files as errors', async () => {
    const found = await call('file_dependencies', { path: 'src/auth.ts' });
    expect(found.isError).toBe(false);
    expect(found.text).toContain("Imports (1):\n  src/db.ts  line 1  './db.js'");
    const importers = await call('file_dependencies', {
      path: 'src/db.ts',
      direction: 'importers',
      depth: 2,
    });
    expect(importers.isError).toBe(false);
    expect(importers.text).toContain("  src/auth.ts  line 1  './db.js'");
    const missing = await call('file_dependencies', { path: 'db.ts' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('Did you mean src/db.ts?');
    const tooDeep = await call('file_dependencies', { path: 'src/db.ts', depth: 9 });
    expect(tooDeep.isError).toBe(true);
  });

  it('change_impact lists importers and callers and reports bad input as errors', async () => {
    const found = await call('change_impact', { path: 'src/db.ts' });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('src/auth.ts  direct import');
    expect(found.text).toContain('line 3  openDatabase  in AuthService.login');
    expect(found.text).toContain('scripts/seed.py  name-only caller');
    const one = await call('change_impact', {
      path: 'src/db.ts',
      symbol: 'openDatabase',
      depth: 2,
    });
    expect(one.isError).toBe(false);
    expect(one.text).toContain('(symbol: openDatabase)');
    const missing = await call('change_impact', { path: 'db.ts' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('Did you mean src/db.ts?');
    const unknown = await call('change_impact', { path: 'src/db.ts', symbol: 'nothing' });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain('Symbol "nothing" is not defined in src/db.ts');
    const tooDeep = await call('change_impact', { path: 'src/db.ts', depth: 9 });
    expect(tooDeep.isError).toBe(true);
  });

  it('symbol_context returns the code with callees, callers and tests and reports bad input', async () => {
    await client.close();
    await connect(true);
    const found = await call('symbol_context', { name: 'AuthService.login' });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('src/auth.ts:2-4  AuthService.login (method, typescript)');
    expect(found.text).toContain('Called from (1 call site in 1 file):');
    expect(found.text).toContain('src/auth.ts:6  in AuthService.logout  same-file');
    expect(found.text).toContain('src/auth.test.ts  1 call  imported');
    const plain = await call('symbol_context', { name: 'openDatabase', depth: 2, limit: 5 });
    expect(plain.isError).toBe(false);
    expect(plain.text).toContain('src/auth.ts:3  in AuthService.login  imported (depth 1)');
    expect(plain.text).toContain('scripts/seed.py:2  in seed_database  name-only');
    const missing = await call('symbol_context', { name: 'nothing' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('Symbol "nothing" is not indexed');
    expect((await call('symbol_context', { name: '' })).isError).toBe(true);
    expect((await call('symbol_context', { name: 'login', limit: 51 })).isError).toBe(true);
    expect((await call('symbol_context', { name: 'login', depth: 6 })).isError).toBe(true);
  });

  it('file_brief lists symbols with their users, imports, importers and tests', async () => {
    await client.close();
    await connect(true);
    const { tools } = await client.listTools();
    const brief = tools.find((t) => t.name === 'file_brief');
    expect(brief?.inputSchema.required).toEqual(['path']);
    expect(brief?.annotations?.readOnlyHint).toBe(true);
    const found = await call('file_brief', { path: 'src/auth.ts' });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('src/auth.ts (typescript, 7 lines)');
    expect(found.text).toContain('AuthService.login (method) lines 2-4  used by 1 test');
    expect(found.text).toContain("src/db.ts  line 1  './db.js'");
    expect(found.text).toContain('Tests to run (1):\n  src/auth.test.ts');
    const db = await call('file_brief', { path: 'src/db.ts', depth: 1, limit: 5 });
    expect(db.isError).toBe(false);
    expect(db.text).toContain('openDatabase (function) lines 1-3  used by 1 importing file');
    expect(db.text).toContain("src/auth.ts  line 1  './db.js'");
  });

  it('file_brief reports an unknown file and bad input as errors', async () => {
    const missing = await call('file_brief', { path: 'src/nothing.ts' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('src/nothing.ts');
    expect((await call('file_brief', { path: '' })).isError).toBe(true);
    expect((await call('file_brief', { path: 'src/db.ts', limit: 51 })).isError).toBe(true);
    expect((await call('file_brief', { path: 'src/db.ts', depth: 6 })).isError).toBe(true);
  });

  it('task_context returns files, links and tests for a task', async () => {
    await client.close();
    await connect(true);
    const { tools } = await client.listTools();
    const task = tools.find((t) => t.name === 'task_context');
    expect(task?.inputSchema.required).toEqual(['query']);
    expect(task?.annotations?.readOnlyHint).toBe(true);
    const found = await call('task_context', { query: 'AuthService.login', files: 2 });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('Task: AuthService.login');
    expect(found.text).toMatch(/1\. src\/auth\.ts \(typescript\)/);
    expect(found.text).toContain('Tests to run');
    const semantic = await call('task_context', {
      query: 'login',
      mode: 'semantic',
      depth: 1,
      include_tests: true,
    });
    expect(semantic.isError).toBe(false);
  });

  it('task_context reports bad input as errors', async () => {
    expect((await call('task_context', { query: '' })).isError).toBe(true);
    expect((await call('task_context', { query: 'login', files: 0 })).isError).toBe(true);
    expect((await call('task_context', { query: 'login', files: 21 })).isError).toBe(true);
    expect((await call('task_context', { query: 'login', depth: 6 })).isError).toBe(true);
    expect((await call('task_context', { query: 'login', mode: 'bogus' })).isError).toBe(true);
  });

  it('symbol_context reports a path filter that matches nothing', async () => {
    await client.close();
    await connect(true);
    const result = await call('symbol_context', { name: 'checksLogin', path: 'src/db.ts' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('is not indexed in src/db.ts');
  });

  it('type_hierarchy lists subtypes from a graph with inheritance', async () => {
    const source =
      "import { AuthService } from './auth.js';\nexport class Sso extends AuthService {}\n";
    const chunks = await chunkFile('src/sso.ts', 'typescript', source);
    const vectors = await runtime.embeddings.embed(chunks.map((chunk) => chunk.content));
    await runtime.store.upsert(
      chunks.map((chunk, i) => ({ id: chunkId(chunk), chunk, vector: vectors[i]! })),
    );
    const edges = await extractGraph('src/sso.ts', 'typescript', source);
    await runtime.graph.replaceFile('src/sso.ts', 'sso', edges);
    const { text } = await call('type_hierarchy', { name: 'AuthService', direction: 'subtypes' });
    expect(text).toContain('Subtypes (1):');
    expect(text).toContain('Sso (class)  src/sso.ts:2-2  imported  at src/sso.ts:2');
  });

  it('type_hierarchy lists the relatives of a type and reports bad input', async () => {
    const found = await call('type_hierarchy', { name: 'AuthService', direction: 'subtypes' });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('AuthService (class, typescript)');
    expect(found.text).toContain('no inheritance data');
    const notType = await call('type_hierarchy', { name: 'openDatabase' });
    expect(notType.isError).toBe(true);
    expect(notType.text).toContain('is not a type');
    expect((await call('type_hierarchy', { name: 'nothing' })).isError).toBe(true);
    expect((await call('type_hierarchy', { name: 'AuthService', depth: 11 })).isError).toBe(true);
    expect((await call('type_hierarchy', { name: 'AuthService', limit: 201 })).isError).toBe(true);
    expect((await call('type_hierarchy', { name: 'AuthService', direction: 'up' })).isError).toBe(
      true,
    );
  });

  it('method_implementations lists the implementations and overrides of a method', async () => {
    const source =
      "import { AuthService } from './auth.js';\nexport class Sso extends AuthService {\n  login() {}\n}\n";
    const chunks = await chunkFile('src/sso.ts', 'typescript', source);
    const vectors = await runtime.embeddings.embed(chunks.map((chunk) => chunk.content));
    await runtime.store.upsert(
      chunks.map((chunk, i) => ({ id: chunkId(chunk), chunk, vector: vectors[i]! })),
    );
    const edges = await extractGraph('src/sso.ts', 'typescript', source);
    await runtime.graph.replaceFile('src/sso.ts', 'sso', edges);
    const down = await call('method_implementations', { name: 'AuthService.login' });
    expect(down.isError).toBe(false);
    expect(down.text).toContain('Implementations (1):');
    expect(down.text).toContain('Sso.login  src/sso.ts:3-3  imported');
    const up = await call('method_implementations', { name: 'Sso.login' });
    expect(up.text).toContain('Overrides (1):');
    expect(up.text).toContain('AuthService.login  src/auth.ts');
    const impact = await call('change_impact', {
      path: 'src/auth.ts',
      symbol: 'AuthService.login',
    });
    expect(impact.isError).toBe(false);
    expect(impact.text).toContain(
      'line 3  Sso.login overrides or implements AuthService.login  (imported)',
    );
  });

  it('symbol_context shows every part of a partial class', async () => {
    for (const [path, field] of [
      ['src/Cart.cs', 'id'],
      ['src/Cart.Io.cs', 'log'],
    ] as const) {
      const source = `partial class Cart\n{\n    int ${field};\n}\n`;
      const [chunk] = await chunkFile(path, 'csharp', source);
      const [vector] = await runtime.embeddings.embed([source]);
      await runtime.store.upsert([{ id: chunkId(chunk!), chunk: chunk!, vector: vector! }]);
      const edges = await extractGraph(path, 'csharp', source);
      await runtime.graph.replaceFile(path, path, edges);
    }
    const found = await call('symbol_context', { name: 'Cart' });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('int id;');
    expect(found.text).toContain('int log;');
  });

  it('change_impact answers for a method that an interface only declares', async () => {
    const source = 'export interface Store {\n  open(): void;\n}\n';
    const chunks = await chunkFile('src/store.ts', 'typescript', source);
    const vectors = await runtime.embeddings.embed(chunks.map((chunk) => chunk.content));
    await runtime.store.upsert(
      chunks.map((chunk, i) => ({ id: chunkId(chunk), chunk, vector: vectors[i]! })),
    );
    const found = await call('change_impact', { path: 'src/store.ts', symbol: 'Store.open' });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('Store.open (method) lines 2-2');
    const unknown = await call('change_impact', { path: 'src/store.ts', symbol: 'Store.shut' });
    expect(unknown.isError).toBe(true);
  });

  it('method_implementations reports bad input as errors', async () => {
    const bare = await call('method_implementations', { name: 'login' });
    expect(bare.isError).toBe(true);
    expect(bare.text).toContain('Type.method');
    const missing = await call('method_implementations', { name: 'AuthService.nothing' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('was not found');
    for (const args of [
      { name: 'Nothing.login' },
      { name: 'AuthService.login', depth: 11 },
      { name: 'AuthService.login', limit: 201 },
    ]) {
      expect((await call('method_implementations', args)).isError).toBe(true);
    }
  });

  it('call_path returns the shortest call chains and reports bad input', async () => {
    const found = await call('call_path', { from: 'logout', to: 'openDatabase', limit: 2 });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('1 path to openDatabase, 2 calls each:');
    expect(found.text).toContain('AuthService.logout → login (src/auth.ts:6) → openDatabase');
    const none = await call('call_path', { from: 'seed_database', to: 'login', maxDepth: 2 });
    expect(none.isError).toBe(false);
    expect(none.text).toContain('No call path from seed_database to login within 2 calls');
    const missing = await call('call_path', { from: 'logout', to: 'nothing' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('Symbol "nothing" is not indexed');
    expect((await call('call_path', { from: 'nothing', to: 'login' })).isError).toBe(true);
    expect((await call('call_path', { from: '', to: 'login' })).isError).toBe(true);
    expect((await call('call_path', { from: 'login', to: 'logout', maxDepth: 9 })).isError).toBe(
      true,
    );
    expect((await call('call_path', { from: 'login', to: 'logout', limit: 11 })).isError).toBe(
      true,
    );
  });

  it('affected_tests lists tests with reasons and reports bad input as errors', async () => {
    await client.close();
    await connect(true);
    const found = await call('affected_tests', { paths: ['src/auth.ts'] });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('Tests to run (1):');
    expect(found.text).toContain('src/auth.test.ts\n    imports src/auth.ts directly');
    const missing = await call('affected_tests', { paths: ['db.ts'] });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('Did you mean src/db.ts?');
    expect((await call('affected_tests', { paths: [] })).isError).toBe(true);
    expect((await call('affected_tests', { paths: ['src/db.ts'], depth: 9 })).isError).toBe(true);
    const tooMany = await call('affected_tests', {
      paths: Array.from({ length: 51 }, (_, i) => `src/f${i}.ts`),
    });
    expect(tooMany.isError).toBe(true);
  });

  it('unused_symbols lists uncalled functions and honours its filters', async () => {
    const found = await call('unused_symbols', {});
    expect(found.isError).toBe(false);
    expect(found.text).toContain('  src/auth.ts:5-7  method  AuthService.logout');
    expect(found.text).toContain('  scripts/seed.py:1-2  function  seed_database');
    expect(found.text).not.toContain('openDatabase');
    const filtered = await call('unused_symbols', { path: 'scripts/', language: 'python' });
    expect(filtered.text).toContain('Unused symbols (1)');
    expect(filtered.text).not.toContain('AuthService');
    expect((await call('unused_symbols', { path: '' })).isError).toBe(true);
    expect((await call('unused_symbols', { include_tests: 'yes' })).isError).toBe(true);
  });

  it('unimported_files lists files nothing imports and validates its input', async () => {
    const found = await call('unimported_files', {});
    expect(found.isError).toBe(false);
    expect(found.text).toContain('  src/auth.ts (typescript, imports 1)');
    expect(found.text).not.toContain('src/db.ts');
    const filtered = await call('unimported_files', { path: 'scripts/', language: 'python' });
    expect(filtered.text).toContain('Unimported files (0) of 0');
    expect((await call('unimported_files', { path: '' })).isError).toBe(true);
    expect((await call('unimported_files', { include_tests: 'yes' })).isError).toBe(true);
  });

  it('similar_code lists resembling code and validates its input', async () => {
    const found = await call('similar_code', { path: 'src/auth.ts', min_score: 0 });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('Similar to src/auth.ts');
    expect(found.text).toContain('src/db.ts:1-3');
    const one = await call('similar_code', {
      path: 'src/auth.ts',
      symbol: 'AuthService.login',
      scope: 'scripts/',
      language: 'python',
      include_same_file: true,
      limit: 1,
      min_score: 0,
    });
    expect(one.isError).toBe(false);
    expect(one.text).toContain('Similar to AuthService.login in src/auth.ts');
    const missing = await call('similar_code', { path: 'db.ts' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('db.ts is not indexed');
    const unknown = await call('similar_code', { path: 'src/db.ts', symbol: 'nothing' });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain('Symbol "nothing" is not defined in src/db.ts');
    expect((await call('similar_code', { path: 'src/db.ts', limit: 50 })).isError).toBe(false);
    for (const bad of [
      {},
      { path: '' },
      { path: 'src/db.ts', symbol: '' },
      { path: 'src/db.ts', scope: '' },
      { path: 'src/db.ts', language: '' },
      { path: 'src/db.ts', include_same_file: 'yes' },
      { path: 'src/db.ts', limit: 0 },
      { path: 'src/db.ts', limit: 51 },
      { path: 'src/db.ts', limit: 1.5 },
      { path: 'src/db.ts', min_score: -0.1 },
      { path: 'src/db.ts', min_score: 1.1 },
    ]) {
      expect((await call('similar_code', bad)).isError).toBe(true);
    }
  });

  it('duplicate_code lists duplicate groups and validates its input', async () => {
    const found = await call('duplicate_code', { min_score: 0 });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('Duplicate code:');
    const filtered = await call('duplicate_code', {
      path: 'scripts',
      language: 'rust',
      include_tests: true,
      min_score: 0.5,
      limit: 50,
    });
    expect(filtered.isError).toBe(false);
    expect(filtered.text).toContain('No chunks with stored vectors matched the filter');
    for (const bad of [
      { path: '' },
      { language: '' },
      { include_tests: 'yes' },
      { limit: 0 },
      { limit: 51 },
      { limit: 1.5 },
      { min_score: -0.1 },
      { min_score: 1.1 },
    ]) {
      expect((await call('duplicate_code', bad)).isError).toBe(true);
    }
  });

  it('hub_files ranks files by importers and validates its input', async () => {
    const found = await call('hub_files', {});
    expect(found.isError).toBe(false);
    expect(found.text).toContain('  src/db.ts (typescript): 1 importer, reach 1, imports 0');
    const limited = await call('hub_files', { path: 'scripts/', language: 'python', limit: 1 });
    expect(limited.isError).toBe(false);
    expect(limited.text).toContain('No indexed file that matches the filters is imported');
    expect((await call('hub_files', { limit: 100 })).isError).toBe(false);
    expect((await call('hub_files', { limit: 0 })).isError).toBe(true);
    expect((await call('hub_files', { limit: 101 })).isError).toBe(true);
    expect((await call('hub_files', { limit: 1.5 })).isError).toBe(true);
    expect((await call('hub_files', { path: '' })).isError).toBe(true);
    expect((await call('hub_files', { language: '' })).isError).toBe(true);
    expect((await call('hub_files', { include_tests: 'yes' })).isError).toBe(true);
  });

  it('boundary_violations reports the rules from repolens.json and explains when there are none', async () => {
    const none = await call('boundary_violations', {});
    expect(none.isError).toBe(true);
    expect(none.text).toContain('No boundary rules are configured');
    await client.close();
    const runtime = await seededRuntime({ withTests: true });
    runtime.boundaries = [{ from: 'src/', disallow: ['src/'], description: 'flat src' }];
    const server = createServer(runtime, '1.2.3');
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '0' });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    const found = await call('boundary_violations', {});
    expect(found.isError).toBe(false);
    expect(found.text).toContain('boundaries[0] (flat src): 1 violation');
    expect(found.text).toContain('  src/auth.ts:1 imports src/db.ts ("./db.js")');
    expect(found.text).not.toContain('auth.test.ts');
    const withTests = await call('boundary_violations', { include_tests: true });
    expect(withTests.text).toContain('  src/auth.test.ts:1 imports src/auth.ts ("./auth.js")');
    const scoped = await call('boundary_violations', { path: 'scripts/' });
    expect(scoped.text).toContain('No boundary violations');
    expect((await call('boundary_violations', { path: '' })).isError).toBe(true);
    expect((await call('boundary_violations', { include_tests: 'yes' })).isError).toBe(true);
  });

  it('change_hotspots needs the repository checkout and validates its input', async () => {
    const missing = await call('change_hotspots', {});
    expect(missing.isError).toBe(true);
    expect(missing.text).toBe(
      'change_hotspots reads git history, so it needs the repository checkout: start the server with `repolens serve --root <path>` (or `--watch <path>`).',
    );
    for (const bad of [
      { since: '-x' },
      { since: '' },
      { since: 'x'.repeat(101) },
      { limit: 0 },
      { limit: 101 },
      { limit: 1.5 },
      { path: '' },
      { language: '' },
      { include_tests: 'yes' },
    ]) {
      expect((await call('change_hotspots', bad)).isError).toBe(true);
    }
  });

  describe('change_hotspots with a git checkout', () => {
    let repo: string;
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        stdio: 'ignore',
      });
    const commit = (file: string, content: string) => {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), content);
      git('add', '-A');
      git('commit', '-m', `change ${file}`);
    };

    beforeEach(async () => {
      repo = mkdtempSync(path.join(tmpdir(), 'repolens-hotspots-'));
      git('init', '-q');
      commit('src/auth.ts', 'a1\n');
      commit('src/db.ts', 'd1\n');
      commit('src/db.ts', 'd2\n');
      commit('scripts/seed.py', 's1\n');
      commit('docs/readme.md', 'r1\n');
      await client.close();
      await connect(false, repo);
    });

    afterEach(() => {
      rmSync(repo, { recursive: true, force: true });
    });

    it('ranks changed indexed files by commits times importers', async () => {
      const { isError, text } = await call('change_hotspots', {});
      expect(isError).toBe(false);
      const lines = text.split('\n');
      expect(lines[0]).toContain('Change hotspots (3 of 3 changed files');
      expect(lines[1]).toContain('src/db.ts (typescript): 2 commits, 3 lines, 1 importer, score 4');
      expect(lines[2]).toContain('scripts/seed.py (python): 1 commit');
      expect(text).toContain('1 changed path is not in the index.');
    });

    it('applies the filters', async () => {
      const found = await call('change_hotspots', {
        path: 'src/',
        language: 'typescript',
        limit: 1,
        since: '1 year ago',
      });
      expect(found.isError).toBe(false);
      expect(found.text).toContain('Change hotspots since 1 year ago (1 of 2 changed files');
      expect(found.text).not.toContain('scripts/seed.py');
    });

    it('returns git failures as tool errors', async () => {
      const notRepo = mkdtempSync(path.join(tmpdir(), 'repolens-nogit-'));
      try {
        await client.close();
        await connect(false, notRepo);
        const result = await call('change_hotspots', {});
        expect(result.isError).toBe(true);
        expect(result.text).toContain('is not inside a git repository');
      } finally {
        rmSync(notRepo, { recursive: true, force: true });
      }
    });
  });

  it('co_change_pairs needs the repository checkout and validates its input', async () => {
    const missing = await call('co_change_pairs', {});
    expect(missing.isError).toBe(true);
    expect(missing.text).toBe(
      'co_change_pairs reads git history, so it needs the repository checkout: start the server with `repolens serve --root <path>` (or `--watch <path>`).',
    );
    for (const bad of [
      { since: '-x' },
      { since: '' },
      { min_together: 1 },
      { min_together: 2.5 },
      { min_coupling: 2 },
      { min_coupling: -0.1 },
      { limit: 0 },
      { limit: 101 },
      { path: '' },
      { language: '' },
      { include_tests: 'yes' },
      { include_linked: 'yes' },
    ]) {
      expect((await call('co_change_pairs', bad)).isError).toBe(true);
    }
  });

  describe('co_change_pairs with a git checkout', () => {
    let repo: string;
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        stdio: 'ignore',
      });

    beforeEach(async () => {
      repo = mkdtempSync(path.join(tmpdir(), 'repolens-cochange-'));
      git('init', '-q');
      for (let i = 1; i <= 3; i++) {
        for (const file of ['src/db.ts', 'scripts/seed.py']) {
          mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
          writeFileSync(path.join(repo, file), `v${i}\n`);
        }
        git('add', '-A');
        git('commit', '-m', `change ${i}`);
      }
      await client.close();
      await connect(false, repo);
    });

    afterEach(() => {
      rmSync(repo, { recursive: true, force: true });
    });

    it('lists files that change together without an import link', async () => {
      const { isError, text } = await call('co_change_pairs', {});
      expect(isError).toBe(false);
      expect(text).toContain('Co-change pairs (1 of 1 pair');
      expect(text).toContain(
        'scripts/seed.py <-> src/db.ts: 3 commits together (a 3, b 3), coupling 1',
      );
    });

    it('applies the filters', async () => {
      const none = await call('co_change_pairs', { min_together: 4, since: '1 year ago' });
      expect(none.isError).toBe(false);
      expect(none.text).toContain('No indexed files changed together in at least 4 commits');
      const found = await call('co_change_pairs', {
        path: 'src/',
        language: 'python',
        min_coupling: 1,
        limit: 1,
      });
      expect(found.text).toContain('scripts/seed.py <-> src/db.ts');
    });

    it('returns git failures as tool errors', async () => {
      const notRepo = mkdtempSync(path.join(tmpdir(), 'repolens-nogit-'));
      try {
        await client.close();
        await connect(false, notRepo);
        const result = await call('co_change_pairs', {});
        expect(result.isError).toBe(true);
        expect(result.text).toContain('is not inside a git repository');
      } finally {
        rmSync(notRepo, { recursive: true, force: true });
      }
    });
  });

  it('file_experts needs the repository checkout and validates its input', async () => {
    const missing = await call('file_experts', {});
    expect(missing.isError).toBe(true);
    expect(missing.text).toBe(
      'file_experts reads git history, so it needs the repository checkout: start the server with `repolens serve --root <path>` (or `--watch <path>`).',
    );
    for (const bad of [
      { since: '-x' },
      { since: '' },
      { limit: 0 },
      { limit: 51 },
      { limit: 1.5 },
      { path: '' },
      { language: '' },
      { include_tests: 'yes' },
    ]) {
      expect((await call('file_experts', bad)).isError).toBe(true);
    }
  });

  describe('file_experts with a git checkout', () => {
    let repo: string;
    const commit = (author: string, message: string, files: string[]) => {
      for (const file of files) {
        mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
        writeFileSync(path.join(repo, file), `${message}\n`);
      }
      const git = (...args: string[]) =>
        execFileSync(
          'git',
          ['-C', repo, '-c', `user.name=${author}`, '-c', `user.email=${author}@t`, ...args],
          { stdio: 'ignore' },
        );
      git('add', '-A');
      git('commit', '-m', message);
    };

    beforeEach(async () => {
      repo = mkdtempSync(path.join(tmpdir(), 'repolens-experts-'));
      execFileSync('git', ['-C', repo, 'init', '-q']);
      commit('Alice', 'one', ['src/db.ts', 'scripts/seed.py']);
      commit('Alice', 'two', ['src/db.ts']);
      commit('Bob', 'three', ['src/db.ts']);
      await client.close();
      await connect(false, repo);
    });

    afterEach(() => {
      rmSync(repo, { recursive: true, force: true });
    });

    it('ranks the authors of a file', async () => {
      const { isError, text } = await call('file_experts', { path: 'src/db.ts' });
      expect(isError).toBe(false);
      expect(text).toContain('Experts for src/db.ts (file, 3 commits, bus factor 1):');
      expect(text).toMatch(/Alice: 2 commits \(67%\)/);
      expect(text).toMatch(/Bob: 1 commit \(33%\)/);
    });

    it('applies the filters and reports unknown paths as tool errors', async () => {
      const found = await call('file_experts', {
        language: 'python',
        limit: 1,
        since: '1 year ago',
        include_tests: false,
      });
      expect(found.isError).toBe(false);
      expect(found.text).toContain('Experts for . (directory, 1 commit since 1 year ago');
      const unknown = await call('file_experts', { path: 'nope.ts' });
      expect(unknown.isError).toBe(true);
      expect(unknown.text).toContain('nope.ts is not an indexed file or directory');
    });

    it('returns git failures as tool errors', async () => {
      const notRepo = mkdtempSync(path.join(tmpdir(), 'repolens-nogit-'));
      try {
        await client.close();
        await connect(false, notRepo);
        const result = await call('file_experts', {});
        expect(result.isError).toBe(true);
        expect(result.text).toContain('is not inside a git repository');
      } finally {
        rmSync(notRepo, { recursive: true, force: true });
      }
    });
  });

  it('changed_symbols needs the repository checkout and validates its input', async () => {
    const missing = await call('changed_symbols', {});
    expect(missing.isError).toBe(true);
    expect(missing.text).toBe(
      'changed_symbols reads git history, so it needs the repository checkout: start the server with `repolens serve --root <path>` (or `--watch <path>`).',
    );
    for (const bad of [
      { ref: '' },
      { ref: '--output=x' },
      { ref: 5 },
      { path: '' },
      { language: '' },
      { includeTests: 'yes' },
    ]) {
      expect((await call('changed_symbols', bad)).isError).toBe(true);
    }
  });

  describe('changed_symbols with a git checkout', () => {
    let repo: string;
    let runtime: Awaited<ReturnType<typeof seededRuntime>>;
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@t', ...args], {
        stdio: 'ignore',
      });

    beforeEach(async () => {
      repo = mkdtempSync(path.join(tmpdir(), 'repolens-changes-'));
      execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
      for (const [file, text] of Object.entries(SOURCES)) {
        mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
        writeFileSync(path.join(repo, file), text);
      }
      git('add', '-A');
      git('commit', '-m', 'one');
      const edited = SOURCES['src/db.ts']!.replace('connected: true', 'connected: false');
      writeFileSync(path.join(repo, 'src/db.ts'), edited);
      writeFileSync(path.join(repo, 'src/new.ts'), 'export const fresh = 1;\n');
      runtime = await seededRuntime();
      runtime.root = repo;
      await runtime.store.deleteByPath('src/db.ts');
      const embeddings = new FakeEmbeddingProvider();
      const chunks = await chunkFile('src/db.ts', 'typescript', edited);
      const vectors = await embeddings.embed(chunks.map((c) => c.content));
      await runtime.store.upsert(
        chunks.map((chunk, i) => ({ id: chunkId(chunk), chunk, vector: vectors[i]! })),
      );
      await client.close();
      const server = createServer(runtime, '1.2.3');
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      client = new Client({ name: 'test', version: '0' });
      await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    });

    afterEach(() => {
      rmSync(repo, { recursive: true, force: true });
    });

    it('lists the modified symbol, its call sites and unindexed files', async () => {
      const { isError, text } = await call('changed_symbols', {});
      expect(isError).toBe(false);
      expect(text).toContain('Changed symbols against HEAD: 1 file, 1 symbol');
      expect(text).toContain('src/db.ts (modified, +1 -1)');
      expect(text).toContain('openDatabase (function)');
      expect(text).toContain('modified, 1 changed line  2 call sites in 2 files');
      expect(text).toContain('Not indexed: src/new.ts');
      expect(text).not.toContain('index out of date');
    });

    it('names a method deleted from a committed file that still exists, with base lines', async () => {
      const trimmed = SOURCES['src/auth.ts']!.replace(
        '  logout(user: string): void {\n    console.log(user);\n  }\n',
        '',
      );
      writeFileSync(path.join(repo, 'src/auth.ts'), trimmed);
      await runtime.store.deleteByPath('src/auth.ts');
      const embeddings = new FakeEmbeddingProvider();
      const chunks = await chunkFile('src/auth.ts', 'typescript', trimmed);
      const vectors = await embeddings.embed(chunks.map((c) => c.content));
      await runtime.store.upsert(
        chunks.map((chunk, i) => ({ id: chunkId(chunk), chunk, vector: vectors[i]! })),
      );
      const { isError, text } = await call('changed_symbols', { path: 'src/auth.ts' });
      expect(isError).toBe(false);
      expect(text).toContain(
        'AuthService.logout (method) lines 5-7 in base  removed, 3 changed lines',
      );
      expect(text).toContain('(0 added, 0 modified, 1 removed)');
    });

    it('applies the path and language filters', async () => {
      const python = await call('changed_symbols', { language: 'python' });
      expect(python.isError).toBe(false);
      expect(python.text).not.toContain('openDatabase');
      const other = await call('changed_symbols', { path: 'scripts/', includeTests: true });
      expect(other.text).not.toContain('openDatabase');
    });

    it('compares against a ref and reports an unknown ref as a tool error', async () => {
      const committed = await call('changed_symbols', { ref: 'main' });
      expect(committed.text).toContain('Changed symbols against main: 1 file, 1 symbol');
      const unknown = await call('changed_symbols', { ref: 'no-such-ref' });
      expect(unknown.isError).toBe(true);
      expect(unknown.text).toContain('no-such-ref');
    });

    it('returns a non-repository root as a tool error', async () => {
      const notRepo = mkdtempSync(path.join(tmpdir(), 'repolens-nogit-'));
      try {
        await client.close();
        await connect(false, notRepo);
        const result = await call('changed_symbols', {});
        expect(result.isError).toBe(true);
        expect(result.text).toContain('is not inside a git repository');
      } finally {
        rmSync(notRepo, { recursive: true, force: true });
      }
    });
  });

  it('review_summary needs the repository checkout and validates its input', async () => {
    const missing = await call('review_summary', {});
    expect(missing.isError).toBe(true);
    expect(missing.text).toBe(
      'review_summary reads git history, so it needs the repository checkout: start the server with `repolens serve --root <path>` (or `--watch <path>`).',
    );
    for (const bad of [
      { ref: '' },
      { ref: '--output=x' },
      { path: '' },
      { language: '' },
      { includeTests: 'yes' },
      { depth: 0 },
      { depth: 6 },
      { limit: 0 },
      { limit: 51 },
      { limit: 1.5 },
    ]) {
      expect((await call('review_summary', bad)).isError).toBe(true);
    }
  });

  describe('review_summary with a git checkout', () => {
    let repo: string;
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@t', ...args], {
        stdio: 'ignore',
      });

    beforeEach(async () => {
      repo = mkdtempSync(path.join(tmpdir(), 'repolens-review-'));
      execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
      for (const [file, text] of Object.entries(SOURCES)) {
        mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
        writeFileSync(path.join(repo, file), text);
      }
      git('add', '-A');
      git('commit', '-m', 'one');
      const edited = SOURCES['src/db.ts']!.replace('connected: true', 'connected: false');
      writeFileSync(path.join(repo, 'src/db.ts'), edited);
      const runtime = await seededRuntime({ withTests: true });
      runtime.root = repo;
      await runtime.store.deleteByPath('src/db.ts');
      const embeddings = new FakeEmbeddingProvider();
      const chunks = await chunkFile('src/db.ts', 'typescript', edited);
      const vectors = await embeddings.embed(chunks.map((c) => c.content));
      await runtime.store.upsert(
        chunks.map((chunk, i) => ({ id: chunkId(chunk), chunk, vector: vectors[i]! })),
      );
      await client.close();
      const server = createServer(runtime, '1.2.3');
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      client = new Client({ name: 'test', version: '0' });
      await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    });

    afterEach(() => {
      rmSync(repo, { recursive: true, force: true });
    });

    it('summarises the called symbol, the changed file and the test to run', async () => {
      const { isError, text } = await call('review_summary', {});
      expect(isError).toBe(false);
      expect(text).toContain('Review of the working tree against HEAD: 1 file, 1 symbol changed');
      expect(text).toContain('openDatabase (function, modified)  2 call sites in 2 files');
      expect(text).toContain('src/db.ts (modified, +1 -1, 1 symbol) imported by 1 file');
      expect(text).toContain('Tests to run:');
      expect(text).toContain('src/auth.test.ts');
    });

    it('reports an out-of-range limit and an unknown ref as tool errors', async () => {
      const limit = await call('review_summary', { limit: 1000 });
      expect(limit.isError).toBe(true);
      const unknown = await call('review_summary', { ref: 'no-such-ref' });
      expect(unknown.isError).toBe(true);
      expect(unknown.text).toContain('no-such-ref');
    });
  });

  it('untested_changes needs the repository checkout and validates its input', async () => {
    const missing = await call('untested_changes', {});
    expect(missing.isError).toBe(true);
    expect(missing.text).toBe(
      'untested_changes reads git history, so it needs the repository checkout: start the server with `repolens serve --root <path>` (or `--watch <path>`).',
    );
    for (const bad of [
      { ref: '' },
      { ref: '--output=x' },
      { path: '' },
      { language: '' },
      { includeTests: true },
      { depth: 0 },
      { depth: 6 },
      { limit: 0 },
      { limit: 51 },
      { limit: 1.5 },
    ]) {
      expect((await call('untested_changes', bad)).isError).toBe(true);
    }
  });

  describe('untested_changes with a git checkout', () => {
    let repo: string;
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@t', ...args], {
        stdio: 'ignore',
      });

    beforeEach(async () => {
      repo = mkdtempSync(path.join(tmpdir(), 'repolens-untested-'));
      execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
      for (const [file, text] of Object.entries(SOURCES)) {
        mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
        writeFileSync(path.join(repo, file), text);
      }
      git('add', '-A');
      git('commit', '-m', 'one');
      const edited = SOURCES['src/db.ts']!.replace('connected: true', 'connected: false');
      writeFileSync(path.join(repo, 'src/db.ts'), edited);
      const runtime = await seededRuntime({ withTests: true });
      runtime.root = repo;
      await runtime.store.deleteByPath('src/db.ts');
      const embeddings = new FakeEmbeddingProvider();
      const chunks = await chunkFile('src/db.ts', 'typescript', edited);
      const vectors = await embeddings.embed(chunks.map((c) => c.content));
      await runtime.store.upsert(
        chunks.map((chunk, i) => ({ id: chunkId(chunk), chunk, vector: vectors[i]! })),
      );
      await client.close();
      const server = createServer(runtime, '1.2.3');
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      client = new Client({ name: 'test', version: '0' });
      await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    });

    afterEach(() => {
      rmSync(repo, { recursive: true, force: true });
    });

    it('reports the changed function against the tests in the index', async () => {
      const { isError, text } = await call('untested_changes', {});
      expect(isError).toBe(false);
      expect(text).toContain('Test coverage of changes against HEAD:');
      expect(text).toContain('openDatabase');
    });

    it('reports an out-of-range limit and an unknown ref as tool errors', async () => {
      const limit = await call('untested_changes', { limit: 1000 });
      expect(limit.isError).toBe(true);
      const unknown = await call('untested_changes', { ref: 'no-such-ref' });
      expect(unknown.isError).toBe(true);
      expect(unknown.text).toContain('no-such-ref');
    });
  });

  it('symbol_outline lists symbols without code and validates its input', async () => {
    const found = await call('symbol_outline', { path: 'src' });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('Outline of src/ (2 files, 4 symbols):');
    expect(found.text).toContain('  class AuthService  lines 1-1');
    expect(found.text).toContain('    method login  lines 2-4');
    expect(found.text).not.toContain('password.length');
    const filtered = await call('symbol_outline', { language: 'python', kinds: ['function'] });
    expect(filtered.text).toContain('function seed_database  lines 1-2');
    const missing = await call('symbol_outline', { path: 'nowhere' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('list_files');
    expect((await call('symbol_outline', { kinds: ['file'] })).isError).toBe(true);
    expect((await call('symbol_outline', { kinds: [] })).isError).toBe(true);
    expect((await call('symbol_outline', { path: 123 })).isError).toBe(true);
    expect((await call('symbol_outline', { language: '' })).isError).toBe(true);
  });

  it('import_cycles answers normally and rejects an empty path', async () => {
    const found = await call('import_cycles', {});
    expect(found.isError).toBe(false);
    expect(found.text).toContain('Import cycles (0):');
    expect((await call('import_cycles', { path: 'src/' })).isError).toBe(false);
    expect((await call('import_cycles', { path: '' })).isError).toBe(true);
  });

  it('find_references lists calls and imports, and answers normally when there are none', async () => {
    const found = await call('find_references', { name: 'openDatabase' });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('src/auth.ts:1  import from "./db.js"');
    expect(found.text).toContain('src/auth.ts:3  call in AuthService.login');
    expect(found.text).toContain('scripts/seed.py:2  call in seed_database');
    const none = await call('find_references', { name: 'nothing' });
    expect(none.isError).toBe(false);
    expect(none.text).toContain('name only');
  });

  it('call_graph walks callers and callees and reports unknown symbols as errors', async () => {
    const callers = await call('call_graph', { name: 'openDatabase', depth: 2 });
    expect(callers.text).toContain('  login  src/auth.ts:3');
    expect(callers.text).toContain('    logout  src/auth.ts:6');
    const callees = await call('call_graph', { name: 'logout', direction: 'callees' });
    expect(callees.text).toContain('  login  src/auth.ts:6\n    openDatabase  src/auth.ts:3');
    const missing = await call('call_graph', { name: 'nothing', direction: 'callees' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('search_code');
  });

  it('rejects out-of-range call_graph depth', async () => {
    const result = await client.callTool({
      name: 'call_graph',
      arguments: { name: 'x', depth: 9 },
    });
    expect(result.isError).toBe(true);
  });

  it('rejects invalid input before running the tool', async () => {
    await expect(
      client.callTool({ name: 'search_code', arguments: { query: '' } }),
    ).resolves.toMatchObject({ isError: true });
    const tooMany = await client.callTool({
      name: 'search_code',
      arguments: { query: 'x', limit: 500 },
    });
    expect(tooMany.isError).toBe(true);
  });

  it('turns unexpected failures into error results without crashing', async () => {
    const runtime = await seededRuntime();
    runtime.store.findChunks = async () => {
      throw new Error('qdrant is down');
    };
    const server = createServer(runtime, '1');
    const [a, b] = InMemoryTransport.createLinkedPair();
    const other = new Client({ name: 'test2', version: '0' });
    await Promise.all([server.connect(b), other.connect(a)]);
    const result = await other.callTool({ name: 'get_symbol', arguments: { name: 'x' } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('qdrant is down');
    await other.close();
  });

  it('shows a C# property written below the constructor with its class', async () => {
    const { store, graph } = await indexSources('csharp', {
      'Order.cs': `public class Order
{
    public Order() { }
    public string Note { get; set; }
}
`,
    });
    // The server reads its stores on every call.
    Object.assign(runtime, { store, graph });

    const symbol = await call('get_symbol', { name: 'Order' });
    expect(symbol.text).toContain('Order.cs:1-2  Order (class, csharp)');
    expect(symbol.text).toContain(
      'Order.cs:4-4  Order (members, csharp)\n```csharp\n    public string Note { get; set; }',
    );
    const file = await call('file_context', { path: 'Order.cs' });
    expect(file.text).toContain('- Order (members) lines 4-4');
    const graphed = await call('call_graph', { name: 'Order', direction: 'callees' });
    expect(graphed.isError).toBe(false);
    const context = await call('symbol_context', { name: 'Order' });
    expect(context.text).toContain(
      'Order.cs:4-4  more members of Order\n```\n    public string Note { get; set; }',
    );
  });
});
