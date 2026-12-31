import { describe, expect, it, vi } from 'vitest';
import type { Chunk, SymbolKind } from './chunker/types.js';
import { AmbiguousSymbolError, SymbolNotFoundError } from './symbols.js';
import { InMemoryGraphStore } from './graph/store.js';
import type { GraphEdge } from './graph/types.js';
import {
  formatMethodImplementations,
  getMethodImplementations,
  type MethodEntry,
  type MethodImplementationsInput,
} from './implementations.js';
import type { Language } from './language.js';
import { loadFileLinks } from './map/links.js';
import { chunkId, InMemoryVectorStore } from './store/index.js';
import { indexSources } from './testing.js';

interface Spec {
  name: string;
  kind?: SymbolKind;
  parent?: string;
  line?: number;
  content?: string;
}

/** `[file, from, target]`: `from` extends `target`, written in `file`. */
type Inherit = [string, string, string];

interface Project {
  files: Record<string, Spec[]>;
  inherits?: Inherit[];
  /** File to the module specifiers it imports. */
  imports?: Record<string, string[]>;
}

async function setup({ files, inherits = [], imports = {} }: Project) {
  const store = new InMemoryVectorStore();
  await store.ensureCollection(2);
  for (const [path, specs] of Object.entries(files)) {
    const chunks: Chunk[] = specs.map((s) => ({
      path,
      language: 'typescript',
      name: s.name,
      kind: s.kind ?? 'class',
      ...(s.parent === undefined ? {} : { parent: s.parent }),
      startLine: s.line ?? 1,
      endLine: (s.line ?? 1) + 2,
      content: s.content ?? `code of ${s.name}`,
      hash: `${path}:${s.parent ?? ''}.${s.name}:${s.line ?? 1}`,
    }));
    await store.upsert(chunks.map((chunk) => ({ id: chunkId(chunk), chunk, vector: [1, 0] })));
  }
  const edge = (path: string, rest: Partial<GraphEdge>): GraphEdge => ({
    path,
    language: 'typescript',
    kind: 'inherit',
    target: '*',
    line: 1,
    ...rest,
  });
  const edges = [
    ...inherits.map(([path, from, target]) => edge(path, { from, target })),
    ...Object.entries(imports).flatMap(([path, modules]) =>
      modules.map((module) => edge(path, { kind: 'import', module })),
    ),
  ];
  const graph = new InMemoryGraphStore();
  for (const path of new Set(edges.map((e) => e.path))) {
    await graph.replaceFile(
      path,
      'h',
      edges.filter((e) => e.path === path),
    );
  }
  return { store, graph };
}

async function run(project: Project, input: MethodImplementationsInput) {
  const { store, graph } = await setup(project);
  return getMethodImplementations(store, graph, input);
}

const area = (parent: string, line = 10): Spec => ({ name: 'area', kind: 'method', parent, line });

const brief = (entries: MethodEntry[]) =>
  entries.map((e) => [e.type, e.path, e.startLine, e.depth, e.declared]);

const shapes: Project = {
  files: {
    'src/base.ts': [{ name: 'Base' }, area('Base', 2)],
    'src/shape.ts': [
      { name: 'Shape', kind: 'interface', line: 3, content: 'interface Shape {\n  area(): n;\n}' },
    ],
    'src/circle.ts': [{ name: 'Circle' }, area('Circle')],
    'src/disc.ts': [{ name: 'Disc' }, area('Disc')],
    'src/blob.ts': [{ name: 'Blob' }],
  },
  inherits: [
    ['src/shape.ts', 'Shape', 'Base'],
    ['src/circle.ts', 'Circle', 'Shape'],
    ['src/disc.ts', 'Disc', 'Circle'],
    ['src/blob.ts', 'Blob', 'Shape'],
    ['src/blob.ts', 'Ghost', 'Shape'],
    ['src/shape.ts', 'Shape', 'Library'],
  ],
  imports: {
    'src/shape.ts': ['./base.js'],
    'src/circle.ts': ['./shape.js'],
    'src/disc.ts': ['./circle.js'],
    'src/blob.ts': ['./shape.js'],
  },
};

describe('getMethodImplementations', () => {
  it('lists overrides, implementations and subtypes without the method', async () => {
    const result = await run(shapes, { name: ' Shape.area ' });
    expect(result.definitions).toEqual([
      { path: 'src/shape.ts', startLine: 4, endLine: 4, declared: true },
    ]);
    expect(brief(result.overrides)).toEqual([['Base', 'src/base.ts', 2, 1, false]]);
    expect(brief(result.implementations)).toEqual([
      ['Circle', 'src/circle.ts', 10, 1, false],
      ['Disc', 'src/disc.ts', 10, 2, false],
    ]);
    expect(result.implementations[1]).toMatchObject({ via: 'Circle', link: 'imported' });
    expect(result.without.map((w) => w.name)).toEqual(['Blob']);
    expect(result).toMatchObject({
      method: 'area',
      depth: 10,
      counts: { overrides: 1, implementations: 2, without: 1 },
      truncated: false,
      inheritanceIndexed: true,
    });
  });

  it('keeps to depth and limit, and says when a list was cut', async () => {
    const shallow = await run(shapes, { name: 'Shape.area', depth: 1 });
    expect(shallow.implementations.map((e) => e.type)).toEqual(['Circle']);
    const cut = await run(shapes, { name: 'Shape.area', limit: 1 });
    expect(cut.implementations).toHaveLength(1);
    expect(cut).toMatchObject({ truncated: true, counts: { implementations: 2 } });
    expect(formatMethodImplementations(cut)).toContain('  ... more, raise limit');
  });

  it('formats the sections and marks declarations', async () => {
    const text = formatMethodImplementations(await run(shapes, { name: 'Circle.area' }));
    expect(text.split('\n')).toEqual([
      'src/circle.ts:1-3  Circle.area (class, typescript), defined at lines 10-12',
      'Overrides (2):',
      '  Shape.area  src/shape.ts:4-4  imported  (declared only)',
      '  Base.area  src/base.ts:2-4  imported  (depth 2 via Shape)',
      'Implementations (1):',
      '  Disc.area  src/disc.ts:10-12  imported',
      'Subtypes without their own area (0):',
      '  (none)',
      expect.stringContaining('matched by name'),
    ]);
  });

  it('answers when only the relatives have the method', async () => {
    const result = await run(shapes, { name: 'Blob.area' });
    expect(result.definitions).toEqual([]);
    expect(result.overrides.map((e) => e.type)).toEqual(['Shape', 'Base']);
    expect(formatMethodImplementations(result)).toContain('area is not written in this type');
  });

  it('lists a method reached twice once', async () => {
    const result = await run(
      {
        files: {
          'a.ts': [{ name: 'Top' }, area('Top', 2)],
          'b.ts': [{ name: 'Sq' }, { name: 'Sq', line: 5 }, area('Sq')],
        },
        inherits: [
          ['b.ts', 'Sq', 'Top'],
          ['b.ts', 'Sq', 'Top'],
        ],
      },
      { name: 'Top.area' },
    );
    expect(brief(result.implementations)).toEqual([['Sq', 'b.ts', 10, 1, false]]);
  });

  it('matches another file only when it imports the type and has no such type', async () => {
    const project: Project = {
      files: {
        'a.ts': [{ name: 'Shape' }, area('Shape')],
        'b.ts': [{ name: 'Circle' }],
        'own.ts': [{ name: 'Circle' }, area('Circle')],
        'loose.ts': [area('Circle')],
      },
      inherits: [['b.ts', 'Circle', 'Shape']],
      imports: { 'own.ts': ['./b.js'] },
    };
    const result = await run(project, { name: 'Shape.area' });
    expect(result.implementations).toEqual([]);
    expect(result.without.map((w) => [w.name, w.path])).toEqual([['Circle', 'b.ts']]);

    const included = await run(
      { ...project, imports: { 'loose.ts': ['./b.js'] } },
      { name: 'Shape.area' },
    );
    expect(brief(included.implementations)).toEqual([['Circle', 'loose.ts', 10, 1, false]]);
  });

  it('reads declarations only from declaring lines', async () => {
    const declared = async (content: string, method = 'area') => {
      const project: Project = { files: { 'a.ts': [{ name: 'S', content }] } };
      const found = await run(project, { name: `S.${method}` }).catch(() => undefined);
      return found?.definitions[0]?.startLine;
    };
    expect(await declared('// area()\n/* area()\n * area()\n# area()\n  area(): n;')).toBe(5);
    expect(await declared('x = this.area();\ny = p->area();\nS::area();')).toBeUndefined();
    expect(await declared('set(area: n): void; // area()\nareas(): n;')).toBeUndefined();
    expect(await declared('class S {\n  def area\n  end')).toBe(2);
    expect(await declared('  def empty?\n', 'empty?')).toBe(1);
    expect(await declared('  $get<T>(): T;', '$get')).toBe(1);
  });

  it('does not take a value that calls the name for a declaration', async () => {
    const declared = async (content: string) => {
      const project: Project = { files: { 'a.ts': [{ name: 'S', content }] } };
      const found = await run(project, { name: 'S.area' }).catch(() => undefined);
      return found?.definitions[0]?.startLine;
    };
    expect(await declared('  size = area(this);')).toBeUndefined();
    expect(await declared('  size: int = area(1)')).toBeUndefined();
    expect(await declared('  size =\n    area(this);')).toBeUndefined();
    expect(await declared('  size = { width: area(1) };')).toBeUndefined();
    expect(await declared('  type = area(1);')).toBeUndefined();
    expect(await declared('  double Size => area(this);')).toBeUndefined();
    expect(await declared('  get size() { return area(this); }')).toBeUndefined();
    // Declarations next to an equals sign that is not an assignment to a member.
    expect(await declared('  size = 1; area(): number;')).toBe(1);
    expect(await declared('  @Size(max = 3) double area();')).toBe(1);
    expect(await declared('  template <typename T = int> T area();')).toBe(1);
    expect(await declared('  @Size(limit = @Limit(max = 3)) double area();')).toBe(1);
    expect(await declared('export type S = { area(): number };')).toBe(1);
    expect(await declared('  // =====\n  area(): number;')).toBe(2);
    expect(await declared('  area = () => 1;')).toBe(1);
  });

  it('reuses given links', async () => {
    const { store, graph } = await setup(shapes);
    const links = await loadFileLinks(store, graph);
    const listed = vi.spyOn(store, 'listIdsByPath');
    await getMethodImplementations(store, graph, { name: 'Shape.area', links });
    expect(listed).not.toHaveBeenCalled();
  });

  it('prints only the head and a note without inheritance data', async () => {
    const result = await run({ files: shapes.files }, { name: 'Circle.area' });
    expect(result.inheritanceIndexed).toBe(false);
    const text = formatMethodImplementations(result);
    expect(text).toContain('no inheritance data');
    expect(text).not.toContain('(none)');
    await expect(run({ files: shapes.files }, { name: 'Blob.area' })).rejects.toThrow(
      'no inheritance data',
    );
  });

  it('rejects bad input and unknown names', async () => {
    await expect(run(shapes, { name: 'Shape.volume' })).rejects.toThrow(
      'Method "volume" was not found in Shape, its supertypes or its subtypes',
    );
    await expect(run(shapes, { name: 'Nothing.area' })).rejects.toThrow(SymbolNotFoundError);
    await expect(run(shapes, { name: 'Shape.area', path: 'src/b.ts' })).rejects.toThrow('src/b.ts');
    await expect(run(shapes, { name: '  ' })).rejects.toThrow(RangeError);
    await expect(run(shapes, { name: 'area' })).rejects.toThrow('name must be "Type.method"');
    await expect(run(shapes, { name: 'Shape.area', depth: 11 })).rejects.toThrow('depth');
    await expect(run(shapes, { name: 'Shape.area', limit: 201 })).rejects.toThrow('limit');
    const twice: Project = { files: { 'a.ts': [{ name: 'A' }], 'b.ts': [{ name: 'A' }] } };
    await expect(run(twice, { name: 'A.area' })).rejects.toThrow(AmbiguousSymbolError);
  });
});

interface Source {
  language: Language;
  /** File name to source. The first file holds `Shape`. */
  files: Record<string, string>;
  /** Method name as the language writes it. */
  method?: string;
  base: [string, number, boolean];
  implementation: [string, number];
}

const sources: Source[] = [
  {
    language: 'typescript',
    files: {
      'shape.ts': 'export interface Shape {\n  // area() of the shape\n  area(): number;\n}\n',
      'circle.ts':
        "import { Shape } from './shape.js';\nexport class Circle implements Shape {\n  cached = this.area();\n  area(): number {\n    return 1;\n  }\n}\n",
    },
    base: ['shape.ts', 3, true],
    implementation: ['circle.ts', 4],
  },
  {
    language: 'python',
    files: {
      'shape.py': 'class Shape:\n    # area() of the shape\n    def area(self):\n        ...\n',
      'circle.py':
        'from shape import Shape\nclass Circle(Shape):\n    def area(self):\n        return 1\n',
    },
    base: ['shape.py', 3, false],
    implementation: ['circle.py', 3],
  },
  {
    language: 'csharp',
    files: {
      'Shape.cs': 'public interface Shape\n{\n    // area() of the shape\n    double area();\n}\n',
      'Circle.cs': 'public class Circle : Shape\n{\n    public double area() { return 1; }\n}\n',
    },
    base: ['Shape.cs', 4, true],
    implementation: ['Circle.cs', 3],
  },
  {
    language: 'java',
    files: {
      'g/Shape.java':
        'package g;\npublic interface Shape {\n  // area() of the shape\n  double area();\n}\n',
      'g/Circle.java':
        'package g;\npublic class Circle implements Shape {\n  public double area() { return 1; }\n}\n',
    },
    base: ['g/Shape.java', 4, true],
    implementation: ['g/Circle.java', 3],
  },
  {
    language: 'rust',
    files: {
      'src/shape.rs':
        'pub trait Shape {\n    // area() of the shape\n    fn area(&self) -> f64;\n}\n',
      'src/circle.rs':
        'use crate::shape::Shape;\npub struct Circle;\nimpl Shape for Circle {\n    fn area(&self) -> f64 { 1.0 }\n}\n',
    },
    base: ['src/shape.rs', 3, true],
    implementation: ['src/circle.rs', 4],
  },
  {
    language: 'kotlin',
    files: {
      'Shape.kt': 'interface Shape {\n    // area() of the shape\n    fun area(): Double\n}\n',
      'Circle.kt': 'class Circle : Shape {\n    override fun area(): Double = 1.0\n}\n',
    },
    base: ['Shape.kt', 2, false],
    implementation: ['Circle.kt', 2],
  },
  {
    language: 'swift',
    files: {
      'Shape.swift': 'protocol Shape {\n    // area() of the shape\n    func area() -> Double\n}\n',
      'Circle.swift': 'class Circle: Shape {\n    func area() -> Double { return 1 }\n}\n',
    },
    base: ['Shape.swift', 3, true],
    implementation: ['Circle.swift', 2],
  },
  {
    language: 'cpp',
    files: {
      'shape.h':
        '#pragma once\nclass Shape {\n public:\n  // area() of the shape\n  virtual double area() const = 0;\n};\n',
      'circle.h':
        '#pragma once\n#include "shape.h"\nclass Circle : public Shape {\n public:\n  double area() const override;\n};\n',
      'circle.cpp': '#include "circle.h"\ndouble Circle::area() const { return 1; }\n',
    },
    base: ['shape.h', 5, true],
    implementation: ['circle.cpp', 2],
  },
];

describe('getMethodImplementations on real source', () => {
  it.each<[Language, Record<string, string>]>([
    [
      'typescript',
      {
        'shape.ts': 'export abstract class Shape {\n  abstract area(): number;\n}\n',
        'broken.ts':
          "import { Shape } from './shape.js';\nimport { area } from './area.js';\nexport class Broken extends Shape {\n  size = area(this);\n}\n",
      },
    ],
    [
      'python',
      {
        'shape.py': 'class Shape:\n    def area(self):\n        ...\n',
        'broken.py':
          'from shape import Shape\nfrom areas import area\nclass Broken(Shape):\n    size = area(1)\n',
      },
    ],
  ])(
    'lists a type whose field only calls the name as without it in %s',
    async (language, files) => {
      const { store, graph } = await indexSources(language, files);
      const result = await getMethodImplementations(store, graph, { name: 'Shape.area' });
      expect(result.implementations).toEqual([]);
      expect(result.without.map((w) => w.name)).toEqual(['Broken']);
    },
  );

  it.each(sources)('links both directions in $language', async (source) => {
    const { store, graph } = await indexSources(source.language, source.files);
    const [basePath, baseLine, declared] = source.base;
    const [path, line] = source.implementation;

    const down = await getMethodImplementations(store, graph, { name: 'Shape.area' });
    expect(down.implementations).toMatchObject([
      { type: 'Circle', path, startLine: line, declared: false },
    ]);
    expect(down.definitions).toMatchObject([{ path: basePath, declared }]);

    const up = await getMethodImplementations(store, graph, { name: 'Circle.area' });
    expect(up.overrides).toMatchObject([{ type: 'Shape', path: basePath, declared }]);
    expect(up.overrides[0]!.startLine).toBe(baseLine);
    expect(up.definitions).toMatchObject([{ path, startLine: line }]);
  });
});
