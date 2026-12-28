import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Runtime } from '../runtime.js';
import { SOURCES, seededRuntime } from './fixtures.js';
import { extractGraph } from '../graph/index.js';
import { InMemoryGraphStore } from '../graph/store.js';
import type { GraphEdge } from '../graph/types.js';
import {
  affectedTests,
  boundaryViolations,
  callGraph,
  callPath,
  changeHotspots,
  changeImpact,
  changedSymbols,
  coChangePairs,
  fileBrief,
  fileContext,
  fileDependencies,
  fileExperts,
  findReferences,
  getSymbol,
  hubFiles,
  importCycles,
  indexStatus,
  listFiles,
  MAX_GRAPH_LEVEL_NODES,
  searchCode,
  taskContext,
  duplicateCode,
  similarCode,
  symbolOutline,
  ToolError,
  unimportedFiles,
  unusedSymbols,
} from './tools.js';

let runtime: Runtime;
beforeAll(async () => {
  runtime = await seededRuntime();
});

describe('searchCode', () => {
  it('returns the best match first with its code', async () => {
    const text = await searchCode(runtime, { query: 'openDatabase url connected', limit: 2 });
    expect(text.split('\n')[0]).toContain('src/db.ts');
    expect(text).toContain('openDatabase');
    expect(text).toContain('```typescript');
  });

  it('applies the language filter', async () => {
    const text = await searchCode(runtime, { query: 'database', language: 'python' });
    expect(text).toContain('scripts/seed.py');
    expect(text).not.toContain('src/db.ts');
  });

  it('says so when nothing matches the filters', async () => {
    expect(await searchCode(runtime, { query: 'database', path: 'nope/' })).toBe('No results.');
  });

  it('puts the symbol named in the query first and marks it as a name match', async () => {
    const text = await searchCode(runtime, { query: 'AuthService.login', limit: 3 });
    const first = text.split('\n')[0];
    expect(first).toContain('AuthService.login');
    expect(first).toMatch(/name match$/);
  });

  it('prints only the score in semantic mode', async () => {
    const text = await searchCode(runtime, { query: 'login', limit: 1, mode: 'semantic' });
    expect(text.split('\n')[0]).toMatch(/score \d\.\d{3}$/);
    expect(text).not.toContain('name match');
  });

  it('rejects an empty query', async () => {
    await expect(searchCode(runtime, { query: '  ' })).rejects.toThrow('must not be empty');
  });
});

describe('getSymbol', () => {
  it('finds a method by bare name', async () => {
    const text = await getSymbol(runtime, { name: 'login' });
    expect(text).toContain('src/auth.ts:2-4  AuthService.login (method, typescript)');
    expect(text).toContain('password.length > 0');
  });

  it('accepts Class.method and restricts to the parent', async () => {
    expect(await getSymbol(runtime, { name: 'AuthService.logout' })).toContain('logout');
    await expect(getSymbol(runtime, { name: 'Other.logout' })).rejects.toBeInstanceOf(ToolError);
  });

  it('restricts to a path', async () => {
    await expect(getSymbol(runtime, { name: 'login', path: 'src/db.ts' })).rejects.toThrow(
      'in src/db.ts',
    );
  });

  it('explains an unknown symbol and rejects a blank one', async () => {
    await expect(getSymbol(runtime, { name: 'missing' })).rejects.toThrow('search_code');
    await expect(getSymbol(runtime, { name: ' ' })).rejects.toThrow('must not be empty');
  });
});

describe('findReferences', () => {
  it('lists a subtype as the base type of it', async () => {
    const runtime = await seededRuntime();
    await runtime.graph.replaceFile('src/admin.ts', 'h', [
      {
        path: 'src/admin.ts',
        language: 'typescript',
        kind: 'inherit',
        target: 'AuthService',
        from: 'AdminService',
        line: 2,
      },
    ]);
    const text = await findReferences(runtime, { name: 'AuthService' });
    expect(text).toContain('src/admin.ts:2  base type of AdminService');
  });
});

describe('callPath', () => {
  it('shows the calls that lead from one symbol to another', async () => {
    const text = await callPath(runtime, { from: 'AuthService.logout', to: 'openDatabase' });
    expect(text).toContain('1 path to openDatabase, 2 calls each:');
    expect(text).toContain(
      'AuthService.logout → login (src/auth.ts:6) → openDatabase (src/auth.ts:3)',
    );
  });

  it('says so when there is no path and passes the options on', async () => {
    const text = await callPath(runtime, {
      from: 'logout',
      to: 'openDatabase',
      path: 'src/auth.ts',
      maxDepth: 1,
      limit: 1,
    });
    expect(text).toContain('No call path from AuthService.logout to openDatabase within 1 call');
  });

  it('turns unknown symbols and bad values into tool errors', async () => {
    await expect(callPath(runtime, { from: 'missing', to: 'login' })).rejects.toThrow(ToolError);
    await expect(callPath(runtime, { from: 'login', to: 'missing' })).rejects.toThrow(ToolError);
    await expect(callPath(runtime, { from: 'login', to: 'login' })).rejects.toThrow(ToolError);
  });
});

describe('listFiles', () => {
  it('lists every indexed file sorted', async () => {
    expect(await listFiles(runtime, {})).toBe('3 files\nscripts/seed.py\nsrc/auth.ts\nsrc/db.ts');
  });

  it('filters by prefix and truncates at the limit', async () => {
    expect(await listFiles(runtime, { path: 'src/', limit: 1 })).toBe(
      '2 files\nsrc/auth.ts\n... 1 more',
    );
    expect(await listFiles(runtime, { path: 'zzz/' })).toBe('No files.');
  });

  it('tells the user to index when the store is empty', async () => {
    const { InMemoryVectorStore } = await import('../store/index.js');
    const empty: Runtime = { ...runtime, store: new InMemoryVectorStore() };
    expect(await listFiles(empty, {})).toContain('repolens index');
  });
});

describe('fileContext', () => {
  it('shows an outline followed by each chunk in line order', async () => {
    const text = await fileContext(runtime, { path: 'src/auth.ts' });
    expect(text).toContain('Outline:\n- AuthService (class) lines');
    expect(text).toContain('- AuthService.login (method)');
    expect(text.indexOf('AuthService.login')).toBeLessThan(text.indexOf('AuthService.logout'));
    expect(text).toContain('```typescript');
  });

  it('rejects a path that is not indexed', async () => {
    await expect(fileContext(runtime, { path: 'src/none.ts' })).rejects.toThrow('list_files');
  });
});

function call(target: string, from: string | undefined, line: number, path = 'a.ts'): GraphEdge {
  return {
    path,
    language: 'typescript',
    kind: 'call',
    target,
    ...(from === undefined ? {} : { from }),
    line,
  };
}

async function withEdges(edges: GraphEdge[]): Promise<Runtime> {
  const graph = new InMemoryGraphStore();
  await graph.replaceFile('a.ts', 'h', edges);
  return { ...runtime, graph };
}

describe('findReferences', () => {
  it('lists imports and calls with their locations', async () => {
    const text = await findReferences(runtime, { name: 'openDatabase' });
    expect(text).toContain('References to "openDatabase" (3)');
    expect(text).toContain('src/auth.ts:1  import from "./db.js"');
    expect(text).toContain('src/auth.ts:3  call in AuthService.login');
  });

  it('names the alias of a renamed import', async () => {
    const edges = await extractGraph('a.ts', 'typescript', "import { x as y } from './x.js';");
    const text = await findReferences(await withEdges(edges), { name: 'x' });
    expect(text).toContain('a.ts:1  import from "./x.js" as y');
  });

  it('describes top-level calls', async () => {
    const rt = await withEdges([call('x', undefined, 4)]);
    expect(await findReferences(rt, { name: 'x' })).toContain('a.ts:4  call in top level');
  });

  it('answers normally and states the name-only limit when nothing is found', async () => {
    const text = await findReferences(runtime, { name: 'ghost' });
    expect(text).toContain('No references to "ghost" found');
    expect(text).toContain('name only');
  });

  it('truncates at the limit and rejects a blank name', async () => {
    const text = await findReferences(runtime, { name: 'openDatabase', limit: 1 });
    expect(text).toContain('(first 1)');
    expect(text).toContain('... more');
    await expect(findReferences(runtime, { name: ' ' })).rejects.toThrow('must not be empty');
  });
});

describe('callGraph', () => {
  it('renders callers as an indented tree up to the depth', async () => {
    expect(await callGraph(runtime, { name: 'openDatabase' })).toBe(
      [
        'openDatabase',
        '  seed_database  scripts/seed.py:2',
        '  login  src/auth.ts:3',
        '    logout  src/auth.ts:6',
      ].join('\n'),
    );
  });

  it('enforces the depth limit', async () => {
    const text = await callGraph(runtime, { name: 'openDatabase', depth: 1 });
    expect(text).not.toContain('logout');
  });

  it('follows callees, scoped to the symbol file', async () => {
    expect(await callGraph(runtime, { name: 'login', direction: 'callees' })).toBe(
      'login\n  openDatabase  src/auth.ts:3',
    );
  });

  it('marks cycles as seen instead of looping', async () => {
    const rt = await withEdges([call('b', 'a', 1), call('a', 'b', 2)]);
    expect(await callGraph(rt, { name: 'a', depth: 5 })).toBe(
      ['a', '  b  a.ts:2', '    a  a.ts:1 (seen)'].join('\n'),
    );
  });

  it('caps each level and reports the remainder', async () => {
    const edges = Array.from({ length: MAX_GRAPH_LEVEL_NODES + 3 }, (_, i) =>
      call('target', `caller${String(i).padStart(2, '0')}`, i + 1),
    );
    const text = await callGraph(await withEdges(edges), { name: 'target', depth: 1 });
    expect(text.split('\n')).toHaveLength(1 + MAX_GRAPH_LEVEL_NODES + 1);
    expect(text).toContain('  ... 3 more');
  });

  it('says so when there are no callers and ignores calls without an enclosing symbol', async () => {
    const rt = await withEdges([call('x', undefined, 1)]);
    const text = await callGraph(rt, { name: 'x' });
    expect(text).toContain('(no callers found)');
  });

  it('errors for callees of an unknown symbol and for a blank name', async () => {
    await expect(callGraph(runtime, { name: 'ghost', direction: 'callees' })).rejects.toThrow(
      'search_code',
    );
    await expect(callGraph(runtime, { name: '' })).rejects.toThrow('must not be empty');
  });
});

describe('indexStatus', () => {
  it('describes the seeded index without a watcher', async () => {
    const text = await indexStatus(await seededRuntime());
    expect(text).toContain('Index: test');
    expect(text).toContain('Files: 3');
    expect(text).toMatch(/typescript\D+2/);
    expect(text).toMatch(/python\D+1/);
    expect(text).toContain('Symbol graph: 2 files');
    expect(text).toContain('Watching: no');
  });

  it('shows the watcher and its last error as a warning', async () => {
    const watched = await seededRuntime();
    watched.watch = { root: 'repo', passes: 2, lastPassAt: new Date(), lastError: 'boom' };
    const text = await indexStatus(watched);
    expect(text).toContain('Watching: repo, 2 passes');
    expect(text).toContain('Warnings:');
    expect(text).toContain('boom');
  });
});

describe('fileDependencies', () => {
  it('renders the dependencies of a file', async () => {
    const text = await fileDependencies(runtime, { path: 'src/auth.ts', direction: 'imports' });
    expect(text.split('\n')[0]).toBe('src/auth.ts');
    expect(text).toContain("Imports (1):\n  src/db.ts  line 1  './db.js'");
    expect(text).toContain('Imported by (0):');
  });

  it('shows importers', async () => {
    const text = await fileDependencies(runtime, { path: 'src/db.ts', depth: 1 });
    expect(text).toContain("Imported by (1):\n  src/auth.ts  line 1  './db.js'");
  });

  it('turns an unknown file into a ToolError with suggestions', async () => {
    const failure = fileDependencies(runtime, { path: 'auth.ts' });
    await expect(failure).rejects.toBeInstanceOf(ToolError);
    await expect(failure).rejects.toThrow('Did you mean src/auth.ts?');
  });
});

describe('changeImpact', () => {
  it('lists the direct importer and the call sites of a file', async () => {
    const text = await changeImpact(runtime, { path: 'src/db.ts' });
    expect(text.split('\n')[0]).toBe('src/db.ts');
    expect(text).toContain(
      'Affected files (2): 1 direct importer, 0 transitive, 1 name-only caller',
    );
    expect(text).toContain(
      'src/auth.ts  direct import\n    line 3  openDatabase  in AuthService.login',
    );
    expect(text).toContain('scripts/seed.py  name-only caller');
  });

  it('narrows the impact to one symbol', async () => {
    const text = await changeImpact(runtime, { path: 'src/auth.ts', symbol: 'AuthService.login' });
    expect(text).toContain('src/auth.ts  (symbol: AuthService.login)');
    expect(text).toContain('Affected files (0):');
  });

  it('turns an unknown file into a ToolError with suggestions', async () => {
    const failure = changeImpact(runtime, { path: 'db.ts' });
    await expect(failure).rejects.toBeInstanceOf(ToolError);
    await expect(failure).rejects.toThrow('Did you mean src/db.ts?');
  });

  it('turns an unknown symbol into a ToolError that lists the symbols', async () => {
    const failure = changeImpact(runtime, { path: 'src/db.ts', symbol: 'nothing' });
    await expect(failure).rejects.toBeInstanceOf(ToolError);
    await expect(failure).rejects.toThrow('Symbols in this file: openDatabase');
  });

  it('lets an invalid depth through as a RangeError', async () => {
    await expect(changeImpact(runtime, { path: 'src/db.ts', depth: 9 })).rejects.toBeInstanceOf(
      RangeError,
    );
  });
});

describe('affectedTests', () => {
  let withTests: Runtime;
  beforeAll(async () => {
    withTests = await seededRuntime({ withTests: true });
  });

  it('lists the tests that import or call the changed file, with reasons', async () => {
    const text = await affectedTests(withTests, { paths: ['src/auth.ts'] });
    expect(text).toContain('Changed (1): src/auth.ts');
    expect(text).toContain('Tests to run (1):');
    expect(text).toContain(
      'src/auth.test.ts\n    imports src/auth.ts directly\n    makes 1 call into src/auth.ts',
    );
  });

  it('answers normally when no test is affected', async () => {
    const text = await affectedTests(withTests, { paths: ['scripts/seed.py'], depth: 1 });
    expect(text).toContain('Tests to run (0):');
    expect(text).toContain('(none)');
  });

  it('turns an unknown file into a ToolError with suggestions', async () => {
    const failure = affectedTests(withTests, { paths: ['db.ts'] });
    await expect(failure).rejects.toBeInstanceOf(ToolError);
    await expect(failure).rejects.toThrow('Did you mean src/db.ts?');
  });

  it('turns too many paths and a bad depth into ToolErrors', async () => {
    const many = Array.from({ length: 51 }, (_, i) => `src/f${i}.ts`);
    await expect(affectedTests(withTests, { paths: many })).rejects.toBeInstanceOf(ToolError);
    await expect(affectedTests(withTests, { paths: [] })).rejects.toBeInstanceOf(ToolError);
    await expect(affectedTests(withTests, { paths: ['src/db.ts'], depth: 9 })).rejects.toThrow(
      'depth must be an integer from 1 to 5',
    );
  });
});

describe('unusedSymbols', () => {
  it('lists functions and methods nothing calls, and skips the ones that are called', async () => {
    const text = await unusedSymbols(await seededRuntime(), {});
    expect(text).toContain('Unused symbols (2) of 4 functions and methods checked:');
    expect(text).toContain('scripts/seed.py:1-2  function  seed_database');
    expect(text).toContain('src/auth.ts:5-7  method  AuthService.logout');
    expect(text).not.toContain('openDatabase');
    expect(text).not.toContain('AuthService.login');
  });

  it('filters by path and language and counts test calls as uses', async () => {
    const withTests = await seededRuntime({ withTests: true });
    const text = await unusedSymbols(withTests, { path: 'src/', language: 'typescript' });
    expect(text).toContain('Unused symbols (1) of 3');
    const all = await unusedSymbols(withTests, { include_tests: true });
    expect(all).toContain('src/auth.test.ts:3-5  function  checksLogin');
  });

  it('answers normally for a prefix that matches nothing', async () => {
    const text = await unusedSymbols(await seededRuntime(), { path: 'nowhere/' });
    expect(text).toContain('Unused symbols (0) of 0');
    expect(text).toContain('(none)');
  });
});

describe('importCycles', () => {
  async function cyclic(): Promise<Runtime> {
    const graph = new InMemoryGraphStore();
    const edge = (path: string, module: string, line: number): GraphEdge => ({
      path,
      language: 'typescript',
      kind: 'import',
      target: 'x',
      module,
      line,
    });
    await graph.replaceFile('src/auth.ts', 'h', [edge('src/auth.ts', './db.js', 1)]);
    await graph.replaceFile('src/db.ts', 'h', [edge('src/db.ts', './auth.js', 4)]);
    return { ...(await seededRuntime()), graph };
  }

  it('answers (none) when no files import each other in a ring', async () => {
    const text = await importCycles(await seededRuntime(), {});
    expect(text).toContain('Import cycles (0):');
    expect(text).toContain('(none)');
  });

  it('lists a cycle with the lines of its import loop', async () => {
    const text = await importCycles(await cyclic(), {});
    expect(text).toContain('Import cycles (1) covering 2 files:');
    expect(text).toContain('1. 2 files: src/auth.ts, src/db.ts');
    expect(text).toContain('src/auth.ts:1 imports ./db.js -> src/db.ts');
    expect(text).toContain('src/db.ts:4 imports ./auth.js -> src/auth.ts');
  });

  it('keeps a cycle when a file under the path matches, and drops it otherwise', async () => {
    const rt = await cyclic();
    expect(await importCycles(rt, { path: 'src/' })).toContain('Import cycles (1)');
    expect(await importCycles(rt, { path: 'scripts/' })).toContain('Import cycles (0):');
  });
});

describe('unimportedFiles', () => {
  it('lists the files nothing imports and skips entry directories', async () => {
    const text = await unimportedFiles(await seededRuntime(), {});
    expect(text).toContain('Unimported files (1) of 2 files checked:');
    expect(text).toContain('  src/auth.ts (typescript, imports 1)');
    expect(text).not.toContain('src/db.ts');
    expect(text).not.toContain('scripts/seed.py');
  });

  it('filters by path and language, and can include tests', async () => {
    const withTests = await seededRuntime({ withTests: true });
    expect(await unimportedFiles(withTests, { path: 'src/', language: 'typescript' })).toContain(
      'Unimported files (0) of 2',
    );
    const all = await unimportedFiles(withTests, { include_tests: true });
    expect(all).toContain('src/auth.test.ts (typescript, imports 1)');
  });

  it('answers normally for a prefix that matches nothing', async () => {
    const text = await unimportedFiles(await seededRuntime(), { path: 'nowhere/' });
    expect(text).toContain('Unimported files (0) of 0');
    expect(text).toContain('(none)');
  });
});

describe('symbolOutline', () => {
  it('outlines a directory without code', async () => {
    const text = await symbolOutline(runtime, { path: 'src/' });
    expect(text).toContain('Outline of src/ (2 files, 4 symbols):');
    expect(text).toContain('src/auth.ts (typescript)');
    expect(text).toContain('    method logout  lines 5-7');
    expect(text).not.toContain('console.log');
  });

  it('outlines one file and applies the language and kind filters', async () => {
    expect(await symbolOutline(runtime, { path: 'src/db.ts' })).toContain(
      'Outline of src/db.ts (1 file, 1 symbol):',
    );
    const text = await symbolOutline(runtime, { language: 'typescript', kinds: ['method'] });
    expect(text).toContain('method AuthService.login');
    expect(text).not.toContain('class AuthService');
    expect(text).not.toContain('seed_database');
  });

  it('raises a ToolError that points to list_files when nothing matches', async () => {
    await expect(symbolOutline(runtime, { path: 'nowhere' })).rejects.toThrow(ToolError);
    await expect(symbolOutline(runtime, { path: 'nowhere' })).rejects.toThrow(
      'Nothing is indexed under nowhere. Use list_files',
    );
    await expect(symbolOutline(runtime, { language: 'rust' })).rejects.toThrow('for language rust');
  });
});

describe('hubFiles', () => {
  it('ranks the imported files with importers, reach and imports', async () => {
    const text = await hubFiles(await seededRuntime(), {});
    expect(text).toContain('Hub files (1 of 1 file with importers');
    expect(text).toContain('  src/db.ts (typescript): 1 importer, reach 1, imports 0');
  });

  it('leaves tests out by default and counts them with include_tests', async () => {
    const withTests = await seededRuntime({ withTests: true });
    expect(await hubFiles(withTests, {})).not.toContain('src/auth.ts');
    const all = await hubFiles(withTests, { include_tests: true, limit: 5 });
    expect(all).toContain('  src/auth.ts (typescript): 1 importer, reach 1, imports 1');
  });

  it('answers normally when nothing matches the filters', async () => {
    const text = await hubFiles(await seededRuntime(), { path: 'nowhere/', language: 'rust' });
    expect(text).toContain('No indexed file that matches the filters is imported');
  });
});

describe('boundaryViolations', () => {
  const rule = { from: 'src/', disallow: ['src/'], description: 'flat src' };

  it('raises a ToolError that explains how to add rules when there are none', async () => {
    const runtime = await seededRuntime();
    await expect(boundaryViolations(runtime, {})).rejects.toThrow(ToolError);
    await expect(boundaryViolations(runtime, {})).rejects.toThrow('"boundaries" array');
    runtime.boundaries = [];
    await expect(boundaryViolations(runtime, {})).rejects.toThrow('No boundary rules');
  });

  it('lists the violating imports and passes the filters on', async () => {
    const runtime = await seededRuntime({ withTests: true });
    runtime.boundaries = [rule];
    const text = await boundaryViolations(runtime, {});
    expect(text).toContain('src/auth.ts:1 imports src/db.ts ("./db.js")');
    expect(text).not.toContain('auth.test.ts');
    const all = await boundaryViolations(runtime, { include_tests: true });
    expect(all).toContain('src/auth.test.ts:1 imports src/auth.ts');
    const none = await boundaryViolations(runtime, { path: 'scripts/' });
    expect(none).toContain('No boundary violations');
  });
});

describe('changeHotspots', () => {
  it('raises a ToolError without a repository root', async () => {
    await expect(changeHotspots(await seededRuntime(), {})).rejects.toThrow(ToolError);
    await expect(changeHotspots(await seededRuntime(), {})).rejects.toThrow('--root <path>');
  });

  it('turns a git failure into a ToolError', async () => {
    const notRepo = mkdtempSync(path.join(tmpdir(), 'repolens-nogit-'));
    try {
      const withRoot = { ...(await seededRuntime()), root: notRepo };
      await expect(changeHotspots(withRoot, {})).rejects.toThrow(ToolError);
      await expect(changeHotspots(withRoot, {})).rejects.toThrow('not inside a git repository');
      await expect(changeHotspots(withRoot, { since: '-x' })).rejects.toThrow(
        'invalid --since value',
      );
    } finally {
      rmSync(notRepo, { recursive: true, force: true });
    }
  });

  it('reports an empty history without error', async () => {
    const repo = mkdtempSync(path.join(tmpdir(), 'repolens-empty-'));
    try {
      execFileSync('git', ['-C', repo, 'init', '-q']);
      const withRoot = { ...(await seededRuntime()), root: repo };
      expect(await changeHotspots(withRoot, { include_tests: true, limit: 5 })).toContain(
        'No indexed file was changed in git history.',
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('coChangePairs', () => {
  it('raises a ToolError without a repository root', async () => {
    await expect(coChangePairs(await seededRuntime(), {})).rejects.toThrow(ToolError);
    await expect(coChangePairs(await seededRuntime(), {})).rejects.toThrow(
      'co_change_pairs reads git history',
    );
  });

  it('turns a git failure into a ToolError', async () => {
    const notRepo = mkdtempSync(path.join(tmpdir(), 'repolens-nogit-'));
    try {
      const withRoot = { ...(await seededRuntime()), root: notRepo };
      await expect(coChangePairs(withRoot, {})).rejects.toThrow(ToolError);
      await expect(coChangePairs(withRoot, {})).rejects.toThrow('not inside a git repository');
      await expect(coChangePairs(withRoot, { since: '-x' })).rejects.toThrow(
        'invalid --since value',
      );
    } finally {
      rmSync(notRepo, { recursive: true, force: true });
    }
  });

  describe('with a git checkout', () => {
    let repo: string;
    let withRoot: Runtime;
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        stdio: 'ignore',
      });

    beforeAll(async () => {
      repo = mkdtempSync(path.join(tmpdir(), 'repolens-cochange-'));
      git('init', '-q');
      for (let i = 1; i <= 3; i++) {
        for (const file of ['src/auth.ts', 'src/db.ts', 'scripts/seed.py']) {
          mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
          writeFileSync(path.join(repo, file), `v${i}\n`);
        }
        git('add', '-A');
        git('commit', '-m', `change ${i}`);
      }
      withRoot = { ...(await seededRuntime()), root: repo };
    });

    afterAll(() => {
      rmSync(repo, { recursive: true, force: true });
    });

    it('reports files that change together without an import link', async () => {
      const text = await coChangePairs(withRoot, {});
      expect(text).toContain('Co-change pairs (2 of 2 pairs');
      expect(text).toContain('scripts/seed.py <-> src/db.ts: 3 commits together');
      expect(text).not.toContain('src/auth.ts <-> src/db.ts');
      expect(text).toContain('1 pair with an import link left out.');
    });

    it('passes every option through', async () => {
      const linked = await coChangePairs(withRoot, {
        include_linked: true,
        path: 'src/',
        language: 'typescript',
        min_together: 2,
        min_coupling: 0.9,
        limit: 1,
        since: '1 year ago',
        include_tests: true,
      });
      expect(linked).toContain('Co-change pairs since 1 year ago (1 of 3 pairs');
      expect(linked).toContain('changed together in at least 2 commits with coupling >= 0.9');
      expect(linked).toContain('scripts/seed.py <-> src/auth.ts');
      expect(await coChangePairs(withRoot, { min_together: 4 })).toContain(
        'No indexed files changed together in at least 4 commits',
      );
      expect(await coChangePairs(withRoot, { language: 'rust' })).toContain(
        'No indexed files that match the filters',
      );
    });
  });
});

describe('changedSymbols', () => {
  it('raises a ToolError without a repository root', async () => {
    const bare = await seededRuntime();
    await expect(changedSymbols(bare, {})).rejects.toThrow(ToolError);
    await expect(changedSymbols(bare, {})).rejects.toThrow('changed_symbols reads git history');
  });

  it('turns a git failure into a ToolError', async () => {
    const notRepo = mkdtempSync(path.join(tmpdir(), 'repolens-nogit-'));
    try {
      const withRoot = { ...(await seededRuntime()), root: notRepo };
      await expect(changedSymbols(withRoot, {})).rejects.toThrow(ToolError);
      await expect(changedSymbols(withRoot, {})).rejects.toThrow('not inside a git repository');
    } finally {
      rmSync(notRepo, { recursive: true, force: true });
    }
  });

  describe('with a git checkout', () => {
    let repo: string;
    let withRoot: Runtime;
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@t', ...args], {
        stdio: 'ignore',
      });

    beforeAll(async () => {
      repo = mkdtempSync(path.join(tmpdir(), 'repolens-changes-'));
      execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
      for (const [file, text] of Object.entries(SOURCES)) {
        mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
        writeFileSync(path.join(repo, file), text);
      }
      git('add', '-A');
      git('commit', '-m', 'one');
      withRoot = { ...(await seededRuntime()), root: repo };
    });

    afterAll(() => {
      rmSync(repo, { recursive: true, force: true });
    });

    it('says so when nothing changed', async () => {
      expect(await changedSymbols(withRoot, {})).toBe('No changes against HEAD.');
    });

    it('flags a changed file whose chunks no longer match the disk as stale', async () => {
      writeFileSync(
        path.join(repo, 'src/db.ts'),
        SOURCES['src/db.ts']!.replace('connected: true', 'connected: false'),
      );
      const text = await changedSymbols(withRoot, { path: 'src/db.ts' });
      expect(text).toContain('src/db.ts (modified, +1 -1)');
      expect(text).toContain('index out of date');
      git('checkout', '--', 'src/db.ts');
    });
  });
});

describe('fileExperts', () => {
  it('raises a ToolError without a repository root', async () => {
    await expect(fileExperts(await seededRuntime(), {})).rejects.toThrow(ToolError);
    await expect(fileExperts(await seededRuntime(), {})).rejects.toThrow(
      'file_experts reads git history',
    );
  });

  it('turns a git failure into a ToolError', async () => {
    const notRepo = mkdtempSync(path.join(tmpdir(), 'repolens-nogit-'));
    try {
      const withRoot = { ...(await seededRuntime()), root: notRepo };
      await expect(fileExperts(withRoot, {})).rejects.toThrow(ToolError);
      await expect(fileExperts(withRoot, {})).rejects.toThrow('not inside a git repository');
      await expect(fileExperts(withRoot, { since: '-x' })).rejects.toThrow('invalid --since value');
    } finally {
      rmSync(notRepo, { recursive: true, force: true });
    }
  });

  describe('with a git checkout', () => {
    let repo: string;
    let withRoot: Runtime;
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

    beforeAll(async () => {
      repo = mkdtempSync(path.join(tmpdir(), 'repolens-experts-'));
      execFileSync('git', ['-C', repo, 'init', '-q']);
      commit('Alice', 'one', ['src/auth.ts', 'src/db.ts', 'scripts/seed.py']);
      commit('Alice', 'two', ['src/auth.ts']);
      commit('Bob', 'three', ['src/auth.ts', 'src/db.ts']);
      withRoot = { ...(await seededRuntime()), root: repo };
    });

    afterAll(() => {
      rmSync(repo, { recursive: true, force: true });
    });

    it('ranks the authors of the whole index', async () => {
      const text = await fileExperts(withRoot, {});
      expect(text).toContain('Experts for . (directory, 3 commits, bus factor 1):');
      expect(text).toMatch(/Alice: 2 commits \(67%\), 3 files, /);
      expect(text).toMatch(/Bob: 1 commit \(33%\), 2 files, /);
      expect(text.indexOf('Alice')).toBeLessThan(text.indexOf('Bob'));
      expect(text).toContain('Single-author files: 1 of 3 changed.');
      expect(text).not.toContain('@t');
    });

    it('reports a single file and a directory', async () => {
      const file = await fileExperts(withRoot, { path: 'src/auth.ts', since: '1 year ago' });
      expect(file).toContain('Experts for src/auth.ts (file, 3 commits since 1 year ago');
      expect(file).not.toContain('Single-author files');
      const dir = await fileExperts(withRoot, { path: 'src/' });
      expect(dir).toContain('Experts for src/ (directory, 3 commits');
      expect(dir).toContain('Single-author files: 0 of 2 changed.');
    });

    it('raises a ToolError for an unknown path', async () => {
      await expect(fileExperts(withRoot, { path: 'nope/' })).rejects.toThrow(ToolError);
      await expect(fileExperts(withRoot, { path: 'nope/' })).rejects.toThrow(
        'nope/ is not an indexed file or directory',
      );
    });

    it('applies the language filter, the test switch and the limit', async () => {
      const python = await fileExperts(withRoot, { language: 'python', include_tests: true });
      expect(python).toContain('Experts for . (directory, 1 commit,');
      expect(python).not.toContain('Bob');
      const limited = await fileExperts(withRoot, { limit: 1 });
      expect(limited).toContain('(showing 1 of 2 authors)');
      expect(limited).not.toContain('Bob:');
    });
  });
});

describe('similarCode', () => {
  it('lists code that resembles a file, with the part it resembles', async () => {
    const text = await similarCode(await seededRuntime(), { path: 'src/auth.ts', min_score: 0 });
    expect(text).toContain('Similar to src/auth.ts: 3 chunks compared, min score 0');
    expect(text).toMatch(/src\/db\.ts:1-3 {2}function openDatabase \(like /);
    expect(text).toContain('not a proven duplicate');
  });

  it('narrows to a symbol and honours the filters and the limit', async () => {
    const runtime = await seededRuntime();
    const text = await similarCode(runtime, {
      path: 'src/auth.ts',
      symbol: 'AuthService.login',
      scope: 'scripts/',
      language: 'python',
      include_same_file: true,
      limit: 1,
      min_score: 0,
    });
    expect(text).toContain('Similar to AuthService.login in src/auth.ts: 1 chunk compared');
    expect(text).toContain('scripts/seed.py');
    expect(text).not.toContain('src/db.ts');
  });

  it('answers normally when nothing reaches the min score', async () => {
    const text = await similarCode(await seededRuntime(), { path: 'src/db.ts', min_score: 1 });
    expect(text).toContain('Nothing else in the index reaches the min score of 1.');
  });

  it('turns an unknown file or symbol into a ToolError', async () => {
    const runtime = await seededRuntime();
    await expect(similarCode(runtime, { path: 'db.ts' })).rejects.toThrow(ToolError);
    await expect(similarCode(runtime, { path: 'src/db.ts', symbol: 'nothing' })).rejects.toThrow(
      'Symbol "nothing" is not defined in src/db.ts',
    );
  });

  it('lets a bad number through as a plain error', async () => {
    const runtime = await seededRuntime();
    const error = await similarCode(runtime, { path: 'src/db.ts', limit: 0 }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(RangeError);
    expect(error).not.toBeInstanceOf(ToolError);
  });
});

describe('duplicateCode', () => {
  it('reports the groups found in the index', async () => {
    const text = await duplicateCode(await seededRuntime(), { min_score: 0 });
    expect(text).toContain('Duplicate code:');
    expect(text).toContain('Group 1:');
    expect(text).toContain('read both before merging them');
  });

  it('honours the filters and the limit', async () => {
    const runtime = await seededRuntime();
    const text = await duplicateCode(runtime, {
      path: 'src',
      language: 'typescript',
      include_tests: true,
      min_score: 0,
      limit: 1,
    });
    expect(text).toContain('among');
    expect(text).not.toContain('scripts/seed.py');
  });

  it('answers normally when nothing reaches the min score', async () => {
    const text = await duplicateCode(await seededRuntime(), { min_score: 1 });
    expect(text).toContain('No pair of chunks reaches the min score of 1.');
  });

  it('lets a bad number through as a plain error', async () => {
    const error = await duplicateCode(await seededRuntime(), { limit: 0 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RangeError);
    expect(error).not.toBeInstanceOf(ToolError);
  });
});

describe('fileBrief', () => {
  it('summarises a file and passes depth and limit through', async () => {
    const text = await fileBrief(runtime, { path: 'src/db.ts', depth: 1, limit: 1 });
    expect(text).toContain('src/db.ts (typescript, 3 lines)');
    expect(text).toContain('openDatabase (function) lines 1-3');
  });

  it('turns an unknown file and an out-of-range limit into ToolErrors', async () => {
    await expect(fileBrief(runtime, { path: 'src/nothing.ts' })).rejects.toBeInstanceOf(ToolError);
    await expect(fileBrief(runtime, { path: 'src/db.ts', limit: 51 })).rejects.toThrow(
      'limit must be an integer from 1 to 50',
    );
  });
});

describe('taskContext', () => {
  it('returns matching files with their symbols', async () => {
    const text = await taskContext(runtime, { query: 'openDatabase url connected' });
    expect(text).toContain('Task: openDatabase url connected');
    expect(text).toContain('src/db.ts (typescript)');
    expect(text).toContain('openDatabase (function) lines 1-3');
    expect(text).toContain('Tests to run');
  });

  it('passes files, depth, mode, path and language through', async () => {
    const text = await taskContext(runtime, {
      query: 'login',
      files: 1,
      depth: 1,
      mode: 'semantic',
      path: 'src/',
      language: 'typescript',
    });
    expect(text).toContain('Files to look at (1 of');
    expect(text).not.toContain('scripts/seed.py');
  });

  it('leaves test files out unless include_tests is set', async () => {
    const withTests = await seededRuntime({ withTests: true });
    const hidden = await taskContext(withTests, { query: 'checksLogin', files: 20 });
    expect(hidden).not.toMatch(/^\d+\. src\/auth\.test\.ts/m);
    const shown = await taskContext(withTests, {
      query: 'checksLogin',
      files: 20,
      include_tests: true,
    });
    expect(shown).toMatch(/^\d+\. src\/auth\.test\.ts/m);
  });

  it('turns bad input into ToolErrors', async () => {
    await expect(taskContext(runtime, { query: 'login', files: 0 })).rejects.toBeInstanceOf(
      ToolError,
    );
    await expect(taskContext(runtime, { query: 'login', depth: 6 })).rejects.toThrow(
      'depth must be an integer from 1 to 5',
    );
    await expect(taskContext(runtime, { query: '  ' })).rejects.toThrow('query must not be empty');
  });
});
