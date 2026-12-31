import { describe, expect, it, vi } from 'vitest';
import type { Chunk, SymbolKind } from './chunker/types.js';
import { AmbiguousSymbolError, SymbolNotFoundError } from './symbols.js';
import { InMemoryGraphStore } from './graph/store.js';
import type { GraphEdge } from './graph/types.js';
import {
  createSubtypeFinder,
  formatTypeHierarchy,
  getTypeHierarchy,
  type HierarchyEntry,
  type TypeHierarchyInput,
} from './hierarchy.js';
import { loadFileLinks } from './map/links.js';
import { chunkId, InMemoryVectorStore } from './store/index.js';

interface TypeSpec {
  name: string;
  kind?: SymbolKind;
  parent?: string;
  line?: number;
}

/** `from` extends `target`, written in `path`. */
interface Inherit {
  path: string;
  from: string;
  target: string;
  line?: number;
  fromParent?: string;
}

interface Project {
  files: Record<string, TypeSpec[]>;
  inherits?: Inherit[];
  /** File to the module specifiers it imports. */
  imports?: Record<string, string[]>;
}

async function setup({ files, inherits = [], imports = {} }: Project) {
  const store = new InMemoryVectorStore();
  await store.ensureCollection(2);
  for (const [path, types] of Object.entries(files)) {
    const chunks: Chunk[] = types.map((t) => ({
      path,
      language: 'typescript',
      name: t.name,
      kind: t.kind ?? 'class',
      ...(t.parent === undefined ? {} : { parent: t.parent }),
      startLine: t.line ?? 1,
      endLine: (t.line ?? 1) + 5,
      content: `code of ${t.name}`,
      hash: `${path}:${t.parent ?? ''}.${t.name}`,
    }));
    await store.upsert(chunks.map((chunk) => ({ id: chunkId(chunk), chunk, vector: [1, 0] })));
  }
  const edges: GraphEdge[] = [
    ...inherits.map((e) => ({
      path: e.path,
      language: 'typescript' as const,
      kind: 'inherit' as const,
      target: e.target,
      from: e.from,
      ...(e.fromParent === undefined ? {} : { fromParent: e.fromParent }),
      line: e.line ?? 1,
    })),
    ...Object.entries(imports).flatMap(([path, modules]) =>
      modules.map((module) => ({
        path,
        language: 'typescript' as const,
        kind: 'import' as const,
        target: '*',
        module,
        line: 1,
      })),
    ),
  ];
  const graph = new InMemoryGraphStore();
  for (const path of new Set(edges.map((edge) => edge.path))) {
    await graph.replaceFile(
      path,
      'h',
      edges.filter((edge) => edge.path === path),
    );
  }
  return { store, graph };
}

async function run(project: Project, input: TypeHierarchyInput) {
  const { store, graph } = await setup(project);
  return getTypeHierarchy(store, graph, input);
}

const brief = (entries: HierarchyEntry[]) =>
  entries.map((e) => [e.name, e.path ?? '-', e.depth, e.link]);

const shapes: Project = {
  files: {
    'src/named.ts': [{ name: 'Named', kind: 'interface' }],
    'src/shape.ts': [{ name: 'Shape', kind: 'interface', line: 3 }],
    'src/circle.ts': [{ name: 'Circle', line: 4 }],
    'src/disc.ts': [{ name: 'Disc' }],
  },
  inherits: [
    { path: 'src/shape.ts', from: 'Shape', target: 'Named', line: 3 },
    { path: 'src/circle.ts', from: 'Circle', target: 'Shape', line: 4 },
    { path: 'src/disc.ts', from: 'Disc', target: 'Circle' },
  ],
  imports: {
    'src/shape.ts': ['./named.js'],
    'src/circle.ts': ['./shape.js'],
    'src/disc.ts': ['./circle.js'],
  },
};

describe('createSubtypeFinder', () => {
  it('stops at the depth and reads only the edges of the types it visits', async () => {
    const { store, graph } = await setup(shapes);
    const links = await loadFileLinks(store, graph);
    const find = vi.spyOn(graph, 'findEdges');
    const finder = createSubtypeFinder(store, graph, links);
    const shape = { path: 'src/shape.ts', name: 'Shape', startLine: 3 };
    const disc = { path: 'src/disc.ts', name: 'Disc', startLine: 1 };
    expect(brief(await finder.subtypes(shape, 1))).toEqual([
      ['Circle', 'src/circle.ts', 1, 'imported'],
    ]);
    expect(await finder.subtypes(disc, 1)).toEqual([]);
    expect(find.mock.calls.map(([query]) => query.target)).toEqual(['Shape', 'Disc']);
  });

  it('finds the types whose removed base no longer has a definition', async () => {
    const { store, graph } = await setup({
      files: { 'src/a.ts': [{ name: 'A' }], 'src/b.ts': [{ name: 'B' }], 'src/c.ts': [] },
      inherits: [
        { path: 'src/a.ts', from: 'A', target: 'Gone' },
        { path: 'src/a.ts', from: 'A', target: 'B' },
      ],
    });
    const links = await loadFileLinks(store, graph);
    const removed = (name: string) =>
      ({ path: 'src/c.ts', name, startLine: 1, base: true }) as const;
    const finder = createSubtypeFinder(store, graph, links);
    expect(brief(await finder.subtypes(removed('Gone'), 1))).toEqual([
      ['A', 'src/a.ts', 1, 'name-only'],
    ]);
    expect(await finder.subtypes(removed('B'), 1)).toEqual([]);
  });
});

describe('getTypeHierarchy', () => {
  it('lists supertypes and subtypes with depth and via', async () => {
    const result = await run(shapes, { name: 'Shape' });
    expect(result).toMatchObject({
      type: { path: 'src/shape.ts', name: 'Shape', kind: 'interface', startLine: 3 },
      direction: 'both',
      depth: 3,
      counts: { supertypes: 1, subtypes: 2 },
      truncated: false,
      inheritanceIndexed: true,
    });
    expect(brief(result.supertypes)).toEqual([['Named', 'src/named.ts', 1, 'imported']]);
    expect(brief(result.subtypes)).toEqual([
      ['Circle', 'src/circle.ts', 1, 'imported'],
      ['Disc', 'src/disc.ts', 2, 'imported'],
    ]);
    expect(result.subtypes[0]).not.toHaveProperty('via');
    expect(result.subtypes[1]).toMatchObject({ via: 'Circle', at: { path: 'src/disc.ts' } });
  });

  it('keeps to the asked direction and depth, and reuses given links', async () => {
    const { store, graph } = await setup(shapes);
    const links = await loadFileLinks(store, graph);
    const listed = vi.spyOn(store, 'listIdsByPath');
    const find = vi.spyOn(graph, 'findEdges');
    const down = await getTypeHierarchy(store, graph, {
      name: 'Shape',
      direction: 'subtypes',
      depth: 1,
      links,
    });
    expect(down.supertypes).toEqual([]);
    expect(brief(down.subtypes)).toEqual([['Circle', 'src/circle.ts', 1, 'imported']]);
    expect(find).toHaveBeenCalledTimes(1);
    expect(listed).not.toHaveBeenCalled();
    const up = await getTypeHierarchy(store, graph, { name: 'Disc', direction: 'supertypes' });
    expect(up.supertypes.map((e) => [e.name, e.depth, e.via])).toEqual([
      ['Circle', 1, undefined],
      ['Shape', 2, 'Circle'],
      ['Named', 3, 'Shape'],
    ]);
    expect(up.subtypes).toEqual([]);
    const text = formatTypeHierarchy(up);
    expect(text).toContain('Supertypes (3):');
    expect(text).not.toContain('Subtypes');
    expect(formatTypeHierarchy(down)).not.toContain('Supertypes');
  });

  it('lists a diamond once at its smallest depth', async () => {
    const project: Project = {
      files: {
        'src/a.ts': ['Top', 'Left', 'Right', 'Bottom'].map((name, i) => ({
          name,
          line: i * 10 + 1,
        })),
      },
      inherits: [
        { path: 'src/a.ts', from: 'Left', target: 'Top' },
        { path: 'src/a.ts', from: 'Right', target: 'Top' },
        { path: 'src/a.ts', from: 'Bottom', target: 'Left' },
        { path: 'src/a.ts', from: 'Bottom', target: 'Right' },
      ],
    };
    const up = await run(project, { name: 'Bottom' });
    expect(up.supertypes.map((e) => [e.name, e.depth, e.link])).toEqual([
      ['Left', 1, 'same-file'],
      ['Right', 1, 'same-file'],
      ['Top', 2, 'same-file'],
    ]);
    const down = await run(project, { name: 'Top' });
    expect(down.subtypes.map((e) => e.name)).toEqual(['Left', 'Right', 'Bottom']);
  });

  it('ends on a cycle', async () => {
    const result = await run(
      {
        files: { 'src/a.ts': [{ name: 'A' }, { name: 'B', line: 10 }] },
        inherits: [
          { path: 'src/a.ts', from: 'A', target: 'B' },
          { path: 'src/a.ts', from: 'B', target: 'A' },
        ],
      },
      { name: 'A', depth: 10 },
    );
    expect(result.supertypes.map((e) => e.name)).toEqual(['B']);
    expect(result.subtypes.map((e) => e.name)).toEqual(['B']);
  });

  const twoBases: Project = {
    files: {
      'src/one/base.ts': [{ name: 'Base' }],
      'src/two/base.ts': [{ name: 'Base' }],
      'src/two/index.ts': [{ name: 'barrel', kind: 'function' }],
      'src/one/child.ts': [{ name: 'One' }],
      'src/two/child.ts': [{ name: 'Two' }],
      'src/loose.ts': [{ name: 'Loose' }],
    },
    inherits: [
      { path: 'src/one/child.ts', from: 'One', target: 'Base' },
      { path: 'src/two/child.ts', from: 'Two', target: 'Base' },
      { path: 'src/loose.ts', from: 'Loose', target: 'Base' },
    ],
    imports: {
      'src/one/child.ts': ['./base.js'],
      'src/two/child.ts': ['./index.js'],
      'src/two/index.ts': ['./base.js'],
    },
  };

  it('ties a shared base name by import and through a barrel', async () => {
    const one = await run(twoBases, { name: 'Base', path: 'src/one/base.ts' });
    expect(brief(one.subtypes)).toEqual([
      ['One', 'src/one/child.ts', 1, 'imported'],
      ['Loose', 'src/loose.ts', 1, 'name-only'],
    ]);
    const two = await run(twoBases, { name: 'Base', path: './src/two/base.ts' });
    expect(brief(two.subtypes)).toEqual([
      ['Two', 'src/two/child.ts', 1, 'imported'],
      ['Loose', 'src/loose.ts', 1, 'name-only'],
    ]);
  });

  it('lists every definition a name-only base may be', async () => {
    const result = await run(twoBases, { name: 'Loose' });
    expect(brief(result.supertypes)).toEqual([
      ['Base', 'src/one/base.ts', 1, 'name-only'],
      ['Base', 'src/two/base.ts', 1, 'name-only'],
    ]);
  });

  it('asks for a path when the type is in several files', async () => {
    await expect(run(twoBases, { name: 'Base' })).rejects.toThrow(AmbiguousSymbolError);
    await expect(run(twoBases, { name: 'Base' })).rejects.toThrow('Pass path');
  });

  it('lists library types as external and looks past the type itself', async () => {
    const result = await run(
      {
        files: { 'src/a.ts': [{ name: 'Bus' }, { name: 'Error', line: 10 }] },
        inherits: [
          { path: 'src/a.ts', from: 'Bus', target: 'EventEmitter', line: 3 },
          { path: 'src/a.ts', from: 'Error', target: 'Error', line: 10 },
        ],
      },
      { name: 'Bus' },
    );
    expect(result.supertypes).toEqual([
      { name: 'EventEmitter', depth: 1, link: 'external', at: { path: 'src/a.ts', line: 3 } },
    ]);
    expect(formatTypeHierarchy(result)).toContain('  EventEmitter  external  at src/a.ts:3');
  });

  it('lists a same-named library base as external', async () => {
    const result = await run(
      {
        files: { 'src/a.ts': [{ name: 'Error' }] },
        inherits: [{ path: 'src/a.ts', from: 'Error', target: 'Error' }],
      },
      { name: 'Error' },
    );
    expect(result.supertypes.map((e) => [e.name, e.link])).toEqual([['Error', 'external']]);
    expect(result.subtypes).toEqual([]);
  });

  it('finds relations written in another file than the type, and subtypes without a chunk', async () => {
    const project: Project = {
      files: {
        'src/point.ts': [{ name: 'Point' }],
        'src/display.ts': [{ name: 'Display', kind: 'interface' }],
        'src/impls.ts': [{ name: 'fmt', kind: 'function' }],
      },
      inherits: [
        { path: 'src/impls.ts', from: 'Point', target: 'Display', line: 7 },
        { path: 'src/impls.ts', from: 'i32', target: 'Display', line: 9, fromParent: 'ext' },
      ],
      imports: { 'src/impls.ts': ['./point.js', './display.js'] },
    };
    const up = await run(project, { name: 'Point' });
    expect(brief(up.supertypes)).toEqual([['Display', 'src/display.ts', 1, 'imported']]);
    expect(up.supertypes[0]!.at).toEqual({ path: 'src/impls.ts', line: 7 });
    const down = await run(project, { name: 'Display' });
    expect(brief(down.subtypes)).toEqual([
      ['i32', '-', 1, 'imported'],
      ['Point', 'src/point.ts', 1, 'imported'],
    ]);
    expect(formatTypeHierarchy(down)).toContain('  ext.i32  imported  at src/impls.ts:9');
  });

  it('tells nested types with one name apart', async () => {
    const project: Project = {
      files: {
        'src/a.ts': [
          { name: 'Node', parent: 'Tree' },
          { name: 'Node', parent: 'List', line: 20 },
          { name: 'Leaf', line: 40 },
          { name: 'Cell', line: 60 },
        ],
      },
      inherits: [
        { path: 'src/a.ts', from: 'Node', fromParent: 'Tree', target: 'Leaf' },
        { path: 'src/a.ts', from: 'Node', fromParent: 'List', target: 'Cell' },
      ],
    };
    const list = await run(project, { name: 'List.Node' });
    expect(list.type).toMatchObject({ parent: 'List', startLine: 20 });
    expect(list.supertypes.map((e) => e.name)).toEqual(['Cell']);
    const leaf = await run(project, { name: 'Leaf' });
    expect(leaf.subtypes).toMatchObject([{ name: 'Node', parent: 'Tree' }]);
    expect(formatTypeHierarchy(leaf)).toContain('  Tree.Node (class)  src/a.ts:1-6');
  });

  it('cuts each list at limit and says so', async () => {
    const result = await run(shapes, { name: 'Shape', limit: 1 });
    expect(result).toMatchObject({ truncated: true, counts: { supertypes: 1, subtypes: 2 } });
    expect(result.subtypes).toHaveLength(1);
    expect(formatTypeHierarchy(result)).toContain('  ... more, raise limit');
  });

  it('formats both lists and the note', async () => {
    const text = formatTypeHierarchy(await run(shapes, { name: 'Shape' }));
    expect(text.split('\n')).toEqual([
      'src/shape.ts:3-8  Shape (interface, typescript)',
      'Supertypes (1):',
      '  Named (interface)  src/named.ts:1-6  imported  at src/shape.ts:3',
      'Subtypes (2):',
      '  Circle (class)  src/circle.ts:4-9  imported  at src/circle.ts:4',
      '  Disc (class)  src/disc.ts:1-6  imported  at src/disc.ts:1  (depth 2 via Circle)',
      expect.stringContaining('name-only links may be another type'),
    ]);
    const alone = formatTypeHierarchy(await run(shapes, { name: 'Disc' }));
    expect(alone).toContain('Subtypes (0):\n  (none)');
  });

  it('does not claim a type has no relatives when the index has no inheritance data', async () => {
    const result = await run({ files: shapes.files }, { name: 'Shape' });
    expect(result.inheritanceIndexed).toBe(false);
    const text = formatTypeHierarchy(result);
    expect(text).toContain('no inheritance data');
    expect(text).toContain('repolens index');
    expect(text).not.toContain('(none)');
  });

  it('rejects unknown names, non-types and bad input', async () => {
    const project: Project = {
      files: { 'src/a.ts': [{ name: 'run', kind: 'function' }, { name: 'A' }] },
    };
    await expect(run(project, { name: 'nothing' })).rejects.toThrow(SymbolNotFoundError);
    await expect(run(project, { name: 'run' })).rejects.toThrow('is not a type');
    await expect(run(project, { name: 'A', path: 'src/b.ts' })).rejects.toThrow('src/b.ts');
    await expect(run(project, { name: '  ' })).rejects.toThrow(RangeError);
    await expect(run(project, { name: 'A', depth: 11 })).rejects.toThrow('depth');
    await expect(run(project, { name: 'A', limit: 201 })).rejects.toThrow('limit');
  });
});
