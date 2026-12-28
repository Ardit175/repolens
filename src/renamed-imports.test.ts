import { describe, expect, it } from 'vitest';
import { getTypeHierarchy } from './hierarchy.js';
import { getChangeImpact } from './impact.js';
import { getMethodImplementations } from './implementations.js';
import type { Language } from './language.js';
import { indexSources } from './testing.js';

interface Source {
  language: Language;
  /** The first file defines `Shape`, the second a `Circle` that extends it under another name. */
  files: [[string, string], [string, string]];
  link: 'imported' | 'name-only';
}

const sources: Source[] = [
  {
    language: 'typescript',
    files: [
      ['shape.ts', 'export interface Shape {\n  area(): number;\n}\n'],
      [
        'circle.ts',
        "import { Shape as Base } from './shape.js';\nexport class Circle implements Base {\n  area(): number {\n    return 1;\n  }\n}\n",
      ],
    ],
    link: 'imported',
  },
  {
    language: 'python',
    files: [
      ['shape.py', 'class Shape:\n    def area(self):\n        ...\n'],
      [
        'circle.py',
        'from shape import Shape as Base\nclass Circle(Base):\n    def area(self):\n        return 1\n',
      ],
    ],
    link: 'imported',
  },
  {
    language: 'kotlin',
    files: [
      ['geo/Shape.kt', 'package geo\ninterface Shape {\n    fun area(): Double\n}\n'],
      [
        'app/Circle.kt',
        'package app\nimport geo.Shape as Base\nclass Circle : Base {\n    override fun area(): Double = 1.0\n}\n',
      ],
    ],
    link: 'imported',
  },
  {
    language: 'scala',
    files: [
      ['geo/Shape.scala', 'package geo\ntrait Shape {\n  def area: Double\n}\n'],
      [
        'app/Circle.scala',
        'package app\nimport geo.{Shape => Base}\nclass Circle extends Base {\n  def area: Double = 1.0\n}\n',
      ],
    ],
    // `import geo.{...}` names a package, which is not tied to a file.
    link: 'name-only',
  },
  {
    language: 'rust',
    files: [
      ['src/shape.rs', 'pub trait Shape {\n    fn area(&self) -> f64;\n}\n'],
      [
        'src/circle.rs',
        'use crate::shape::Shape as Base;\npub struct Circle;\nimpl Base for Circle {\n    fn area(&self) -> f64 { 1.0 }\n}\n',
      ],
    ],
    link: 'imported',
  },
  {
    language: 'php',
    files: [
      ['Geo/Shape.php', '<?php\nnamespace Geo;\ninterface Shape {\n  public function area();\n}\n'],
      [
        'App/Circle.php',
        '<?php\nnamespace App;\nuse Geo\\Shape as Base;\nclass Circle implements Base {\n  public function area() { return 1; }\n}\n',
      ],
    ],
    link: 'imported',
  },
  {
    language: 'csharp',
    files: [
      ['Shape.cs', 'namespace Geo;\npublic interface Shape\n{\n    double area();\n}\n'],
      [
        'Circle.cs',
        'using Base = Geo.Shape;\npublic class Circle : Base\n{\n    public double area() { return 1; }\n}\n',
      ],
    ],
    // C# namespaces are not tied to files.
    link: 'name-only',
  },
];

describe('types extended under a renamed import', () => {
  it.each(sources)('are related in every tool in $language', async ({ language, files, link }) => {
    const { store, graph } = await indexSources(language, Object.fromEntries(files));
    const [[shapePath], [circlePath]] = files;

    const up = await getTypeHierarchy(store, graph, { name: 'Circle' });
    expect(up.supertypes).toMatchObject([{ name: 'Shape', path: shapePath, link }]);
    const down = await getTypeHierarchy(store, graph, { name: 'Shape' });
    expect(down.subtypes).toMatchObject([{ name: 'Circle', path: circlePath, link }]);

    const methods = await getMethodImplementations(store, graph, { name: 'Shape.area' });
    expect(methods.implementations).toMatchObject([{ type: 'Circle', path: circlePath }]);

    const impact = await getChangeImpact(store, graph, { path: shapePath, symbol: 'Shape' });
    expect(impact.files).toMatchObject([
      { path: circlePath, subtypes: [{ symbol: 'Shape', name: 'Circle', link }] },
    ]);
  });

  const clash = {
    'one.ts': 'export class Shape {}\n',
    'two.ts': 'export class Shape {}\n',
    'barrel.ts': "export { Shape } from './two.js';\n",
  };

  async function supertypes(code: string, name: string) {
    const { store, graph } = await indexSources('typescript', { ...clash, 'use.ts': code });
    const { supertypes: found } = await getTypeHierarchy(store, graph, { name, path: 'use.ts' });
    return found.map((e) => [e.name, e.path ?? '-', e.link]);
  }

  it('follow only the renamed import when another import has a type with that name', async () => {
    const code =
      "import { Shape } from './one.js';\nimport { Shape as Other } from './barrel.js';\nclass A extends Shape {}\nclass B extends Other {}\n";
    // The unrenamed base may come from either import; the nearest file wins.
    expect(await supertypes(code, 'A')).toEqual([['Shape', 'one.ts', 'imported']]);
    expect(await supertypes(code, 'B')).toEqual([['Shape', 'two.ts', 'imported']]);
  });

  it('never mean the type of the same file that has the original name', async () => {
    const code =
      "import { Shape as Base } from './one.js';\nexport class Shape extends Base {}\nexport class Circle extends Base {}\n";
    expect(await supertypes(code, 'Shape')).toEqual([['Shape', 'one.ts', 'imported']]);
    expect(await supertypes(code, 'Circle')).toEqual([['Shape', 'one.ts', 'imported']]);
  });

  it('show a library type under its original name', async () => {
    const code = "import { EventEmitter as Bus } from 'node:events';\nclass A extends Bus {}\n";
    expect(await supertypes(code, 'A')).toEqual([['EventEmitter', '-', 'external']]);
  });
});
