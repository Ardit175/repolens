import { describe, expect, it } from 'vitest';
import { formatChangeImpact, getChangeImpact, UnknownSymbolError } from './impact.js';
import type { Language } from './language.js';
import { indexSources } from './testing.js';

const SHAPE = `/** area() is documented here. */
export interface Shape {
  size: number;
  name(): string;
  area(scale: number): number;
  label: (text: string) => string;
}
`;

const SHAPES = {
  'src/shape.ts': SHAPE,
  'src/circle.ts': `import type { Shape } from './shape.js';
export class Circle implements Shape {
  size = 1;
  area(scale: number): number {
    return scale;
  }
}
`,
  'src/sum.ts': `import type { Shape } from './shape.js';
export function sum(shape: Shape): number {
  return shape.area(2);
}
`,
};

const impactOf = async (
  language: Language,
  files: Record<string, string>,
  path: string,
  symbol: string,
) => {
  const { store, graph } = await indexSources(language, files);
  return getChangeImpact(store, graph, { path, symbol });
};

describe('change impact of an interface method', () => {
  it('names the implementations and the callers', async () => {
    const impact = await impactOf('typescript', SHAPES, 'src/shape.ts', 'Shape.area');
    expect(impact.symbols).toEqual([
      {
        name: 'area',
        parent: 'Shape',
        kind: 'method',
        startLine: 5,
        endLine: 5,
        callSites: 1,
        subtypes: 0,
        overrides: 1,
      },
    ]);
    const text = formatChangeImpact(impact);
    expect(text).toContain('Shape.area (method) lines 5-5  1 call site, 1 override');
    expect(text).toContain('line 4  Circle.area overrides or implements Shape.area  (imported)');
    expect(text).toContain('line 3  Shape.area  in sum');
  });

  it('accepts the bare method name and a function-typed member', async () => {
    const bare = await impactOf('typescript', SHAPES, 'src/shape.ts', 'area');
    expect(bare.symbols).toMatchObject([{ parent: 'Shape', startLine: 5, overrides: 1 }]);
    const label = await impactOf('typescript', SHAPES, 'src/shape.ts', 'Shape.label');
    expect(label.symbols).toMatchObject([{ name: 'label', startLine: 6 }]);
  });

  it.each(['Shape.size', 'Shape.missing', 'Other.area', 'scale'])(
    'still reports %s as unknown',
    async (symbol) => {
      await expect(impactOf('typescript', SHAPES, 'src/shape.ts', symbol)).rejects.toThrow(
        UnknownSymbolError,
      );
    },
  );

  it.each<[Language, string, string, string, string]>([
    [
      'csharp',
      'IShape.cs',
      'interface IShape\n{\n    double Area();\n}\n',
      'class Disc : IShape\n{\n    public double Area() { return 1; }\n}\n',
      'IShape.Area',
    ],
    [
      'java',
      'Shape.java',
      'interface Shape {\n  // The surface.\n  double area();\n}\n',
      'class Disc implements Shape {\n  public double area() { return 1; }\n}\n',
      'Shape.area',
    ],
    [
      'rust',
      'shape.rs',
      'trait Shape {\n    type Unit;\n    fn area(&self) -> f64;\n}\n',
      'struct Disc;\nimpl Shape for Disc {\n    fn area(&self) -> f64 { 1.0 }\n}\n',
      'Shape.area',
    ],
    [
      'swift',
      'Shape.swift',
      'protocol Shape {\n  var id: Int { get }\n  func area() -> Double\n}\n',
      'class Disc: Shape {\n  func area() -> Double { return 1 }\n}\n',
      'Shape.area',
    ],
  ])('works in %s', async (language, path, base, disc, symbol) => {
    const other = `disc${path.slice(path.lastIndexOf('.'))}`;
    const impact = await impactOf(language, { [path]: base, [other]: disc }, path, symbol);
    expect(impact.symbols).toMatchObject([{ kind: 'method', startLine: 3, overrides: 1 }]);
    expect(impact.files.flatMap((f) => f.overrides.map((o) => o.name))).toEqual([
      `Disc.${symbol.split('.')[1]}`,
    ]);
  });

  it('does not take a member of a nested type or a call for a declaration', async () => {
    const files = {
      'Outer.java': `class Outer {
  int size = 1;
  interface Inner {
    void run();
  }
}
class Runner {
  int size = 1;
  void go() {
    helper(1);
  }
}
`,
    };
    const nested = await impactOf('java', files, 'Outer.java', 'run');
    expect(nested.symbols).toMatchObject([{ parent: 'Inner', startLine: 4 }]);
    await expect(impactOf('java', files, 'Outer.java', 'Outer.run')).rejects.toThrow(
      UnknownSymbolError,
    );
    await expect(impactOf('java', files, 'Outer.java', 'helper')).rejects.toThrow(
      UnknownSymbolError,
    );
  });

  it('finds the method when the interface and its class are on one line', async () => {
    const files = {
      'a.ts': 'interface S { run(): void } class A { go() { run(); } }\n',
      'b.ts': "import type { S } from './a.js';\nclass B implements S { run() {} }\n",
    };
    const impact = await impactOf('typescript', files, 'a.ts', 'S.run');
    expect(impact.symbols).toMatchObject([{ parent: 'S', startLine: 1, overrides: 1 }]);
    await expect(impactOf('typescript', files, 'a.ts', 'A.run')).rejects.toThrow(
      UnknownSymbolError,
    );
  });
});
