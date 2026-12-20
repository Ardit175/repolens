import { describe, expect, it } from 'vitest';
import {
  formatBoundaryViolations,
  getBoundaryViolations,
  MAX_BOUNDARY_VIOLATIONS,
  type BoundaryViolationsInput,
} from './boundaries.js';
import type { BoundaryRule } from './config.js';
import { InMemoryGraphStore } from './graph/store.js';
import type { GraphEdge } from './graph/types.js';
import { detectLanguage } from './language.js';
import { loadFileLinks } from './map/links.js';
import { chunkId, InMemoryVectorStore } from './store/index.js';

/** Files plus their imports as module specifiers, one import per line. */
async function setup(files: string[], imports: Record<string, string[]> = {}) {
  const store = new InMemoryVectorStore();
  await store.ensureCollection(2);
  for (const path of files) {
    const chunk = {
      path,
      language: detectLanguage(path) ?? ('markdown' as const),
      name: 'c',
      kind: 'file' as const,
      startLine: 1,
      endLine: 1,
      content: path,
      hash: path,
    };
    await store.upsert([{ id: chunkId(chunk), chunk, vector: [1, 0] }]);
  }
  const graph = new InMemoryGraphStore();
  for (const [path, modules] of Object.entries(imports)) {
    const edges: GraphEdge[] = modules.map((module, i) => ({
      path,
      language: 'typescript',
      kind: 'import',
      target: '*',
      module,
      line: i + 1,
    }));
    await graph.replaceFile(path, 'h', edges);
  }
  return { store, graph };
}

async function check(
  files: string[],
  imports: Record<string, string[]>,
  rules: BoundaryRule[],
  options: Omit<BoundaryViolationsInput, 'rules'> = {},
) {
  const { store, graph } = await setup(files, imports);
  return getBoundaryViolations(store, graph, { rules, ...options });
}

const UI_RULE: BoundaryRule = {
  from: 'src/ui/',
  disallow: ['src/db/'],
  description: 'UI stays off the database',
};

describe('getBoundaryViolations', () => {
  it('reports an import from a restricted directory into a disallowed one', async () => {
    const result = await check(
      ['src/ui/a.ts', 'src/ui/b.ts', 'src/db/x.ts'],
      { 'src/ui/a.ts': ['./b.js', '../db/x.js'] },
      [UI_RULE],
    );
    expect(result.violations).toEqual([
      {
        rule: 0,
        description: 'UI stays off the database',
        from: 'src/ui/a.ts',
        to: 'src/db/x.ts',
        line: 2,
        module: '../db/x.js',
      },
    ]);
    expect(result).toMatchObject({ total: 1, truncated: false, warnings: [], filtered: false });
    expect(result.rules).toEqual([
      {
        rule: 0,
        from: 'src/ui/',
        description: 'UI stays off the database',
        violations: 1,
        filesChecked: 2,
      },
    ]);
  });

  it('ignores imports in the other direction and imports a file makes of itself', async () => {
    const result = await check(
      ['src/ui/a.ts', 'src/db/x.ts'],
      { 'src/db/x.ts': ['../ui/a.js', './x.js'], 'src/ui/a.ts': ['./a.js'] },
      [UI_RULE],
    );
    expect(result.total).toBe(0);
  });

  it('lets an allow directory inside a disallowed one through', async () => {
    const files = ['src/ui/a.ts', 'src/db/x.ts', 'src/db/types/t.ts'];
    const imports = { 'src/ui/a.ts': ['../db/x.js', '../db/types/t.js'] };
    const strict = await check(files, imports, [UI_RULE]);
    expect(strict.violations.map((v) => v.to)).toEqual(['src/db/x.ts', 'src/db/types/t.ts']);
    const relaxed = await check(files, imports, [{ ...UI_RULE, allow: ['src/db/types/'] }]);
    expect(relaxed.violations.map((v) => v.to)).toEqual(['src/db/x.ts']);
  });

  it('skips test files as importers unless includeTests is set', async () => {
    const files = ['src/ui/a.ts', 'src/ui/a.test.ts', 'src/db/x.ts'];
    const imports = { 'src/ui/a.test.ts': ['../db/x.js'] };
    const skipped = await check(files, imports, [UI_RULE]);
    expect(skipped.total).toBe(0);
    expect(skipped.testsChecked).toBe(false);
    expect(skipped.rules[0]!.filesChecked).toBe(1);
    const included = await check(files, imports, [UI_RULE], { includeTests: true });
    expect(included.violations.map((v) => v.from)).toEqual(['src/ui/a.test.ts']);
    expect(included).toMatchObject({ testsChecked: true });
    expect(included.rules[0]!.filesChecked).toBe(2);
  });

  it('matches whole path segments only', async () => {
    const result = await check(
      ['src/ui/a.ts', 'src/uikit/k.ts', 'src/db/x.ts', 'src/db2/y.ts'],
      { 'src/uikit/k.ts': ['../db/x.js'], 'src/ui/a.ts': ['../db2/y.js'] },
      [UI_RULE],
    );
    expect(result.total).toBe(0);
    expect(result.rules[0]!.filesChecked).toBe(1);
  });

  it('accepts rules whose directories are not normalised yet', async () => {
    const result = await check(['src/ui/a.ts', 'src/db/x.ts'], { 'src/ui/a.ts': ['../db/x.js'] }, [
      { from: './src/ui', disallow: ['src/db'] },
    ]);
    expect(result.total).toBe(1);
    expect(result.violations[0]).not.toHaveProperty('description');
  });

  it('orders by rule, importing file and line, and counts per rule', async () => {
    const files = ['a/z.ts', 'a/y.ts', 'b/m.ts', 'x/t.ts'];
    const result = await check(
      files,
      {
        'a/z.ts': ['../x/t.js'],
        'a/y.ts': ['../b/m.js', '../x/t.js'],
        'b/m.ts': ['../x/t.js'],
      },
      [
        { from: 'b/', disallow: ['x/'] },
        { from: 'a/', disallow: ['x/', 'b/'] },
      ],
    );
    expect(result.violations.map((v) => [v.rule, v.from, v.line])).toEqual([
      [0, 'b/m.ts', 1],
      [1, 'a/y.ts', 1],
      [1, 'a/y.ts', 2],
      [1, 'a/z.ts', 1],
    ]);
    expect(result.rules.map((r) => r.violations)).toEqual([1, 3]);
  });

  it('limits the importing files with a path prefix', async () => {
    const result = await check(
      ['src/ui/a.ts', 'src/ui/sub/b.ts', 'src/db/x.ts'],
      { 'src/ui/a.ts': ['../db/x.js'], 'src/ui/sub/b.ts': ['../../db/x.js'] },
      [UI_RULE],
      { pathPrefix: './src/ui/sub' },
    );
    expect(result.violations.map((v) => v.from)).toEqual(['src/ui/sub/b.ts']);
    expect(result).toMatchObject({ filtered: true, warnings: [] });
    expect(result.rules[0]!.filesChecked).toBe(1);
  });

  it('cuts the list at the cap but keeps the full counts', async () => {
    const count = MAX_BOUNDARY_VIOLATIONS + 20;
    const files = ['src/db/x.ts', 'src/ui/a.ts'];
    const imports = { 'src/ui/a.ts': Array.from({ length: count }, () => '../db/x.js') };
    const result = await check(files, imports, [UI_RULE]);
    expect(result.violations).toHaveLength(MAX_BOUNDARY_VIOLATIONS);
    expect(result).toMatchObject({ total: count, truncated: true });
    expect(result.rules[0]!.violations).toBe(count);
    expect(formatBoundaryViolations(result)).toContain(
      `Only the first ${MAX_BOUNDARY_VIOLATIONS} violations are listed.`,
    );
  });

  it('warns about a rule whose from directory matches no indexed file', async () => {
    const result = await check(['src/db/x.ts'], {}, [{ from: 'src/uii/', disallow: ['src/db/'] }]);
    expect(result.warnings).toEqual([
      'boundaries[0] matches no indexed file under "src/uii/"; check the "from" directory for a typo',
    ]);
    expect(result.rules[0]).toMatchObject({ violations: 0, filesChecked: 0 });
  });

  it('does not warn when only the path filter or the test filter hides the files', async () => {
    const files = ['src/ui/a.test.ts', 'src/db/x.ts'];
    const result = await check(files, {}, [UI_RULE], { pathPrefix: 'lib/' });
    expect(result.warnings).toEqual([]);
    expect((await check(files, {}, [UI_RULE])).warnings).toEqual([]);
  });

  it('treats an empty from as the whole repo', async () => {
    const result = await check(['a.ts', 'vendor/v.ts'], { 'a.ts': ['./vendor/v.js'] }, [
      { from: '', disallow: ['vendor/'] },
    ]);
    expect(result.violations.map((v) => [v.from, v.to])).toEqual([['a.ts', 'vendor/v.ts']]);
  });

  it('reuses preloaded links', async () => {
    const { store, graph } = await setup(['src/ui/a.ts', 'src/db/x.ts'], {
      'src/ui/a.ts': ['../db/x.js'],
    });
    const links = await loadFileLinks(store, graph);
    const empty = new InMemoryGraphStore();
    const result = await getBoundaryViolations(store, empty, { rules: [UI_RULE], links });
    expect(result.total).toBe(1);
  });
});

describe('formatBoundaryViolations', () => {
  it('says plainly when nothing is violated', async () => {
    const result = await check(['src/ui/a.ts', 'src/db/x.ts'], {}, [UI_RULE]);
    expect(formatBoundaryViolations(result)).toBe(
      [
        'No boundary violations: 1 rule checked against 1 file.',
        'Test files were not checked as importers.',
      ].join('\n'),
    );
  });

  it('lists violations grouped by rule, with warnings', async () => {
    const result = await check(
      ['src/ui/a.ts', 'src/db/x.ts', 'src/db/types/t.ts'],
      { 'src/ui/a.ts': ['../db/x.js', '../db/types/t.js'] },
      [UI_RULE, { from: 'nowhere/', disallow: ['src/db/'] }],
      { includeTests: true },
    );
    expect(formatBoundaryViolations(result)).toBe(
      [
        'Boundary violations (2 violations across 1 rule):',
        'boundaries[0] (UI stays off the database): 2 violations',
        '  src/ui/a.ts:1 imports src/db/x.ts ("../db/x.js")',
        '  src/ui/a.ts:2 imports src/db/types/t.ts ("../db/types/t.js")',
        'Warning: boundaries[1] matches no indexed file under "nowhere/"; check the "from" directory for a typo',
      ].join('\n'),
    );
  });

  it('shows how many of the violations are listed when truncated', async () => {
    const count = MAX_BOUNDARY_VIOLATIONS + 1;
    const result = await check(
      ['src/db/x.ts', 'src/ui/a.ts'],
      { 'src/ui/a.ts': Array.from({ length: count }, () => '../db/x.js') },
      [{ from: 'src/ui/', disallow: ['src/db/'] }],
    );
    const text = formatBoundaryViolations(result);
    expect(text).toContain(`(${MAX_BOUNDARY_VIOLATIONS} of ${count} violations across 1 rule)`);
    expect(text).toContain('boundaries[0]: 501 violations');
  });
});
