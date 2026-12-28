import { describe, expect, it } from 'vitest';
import type { Language } from '../language.js';
import { edgesHash, extractGraph } from './index.js';

/** Inherit edges as "from>target module", with `-` for a base that was not renamed. */
async function bases(path: string, language: Language, lines: string[]): Promise<string[]> {
  const edges = await extractGraph(path, language, lines.join('\n'));
  return edges
    .filter((e) => e.kind === 'inherit')
    .map((e) => `${e.from}>${e.target} ${e.module ?? '-'}`);
}

interface Case {
  language: Language;
  path: string;
  source: string[];
  expected: string[];
}

const CASES: Case[] = [
  {
    language: 'typescript',
    path: 'a.ts',
    source: [
      `import { Shape as Base, type Named as HasName, Plain } from './shape.js';`,
      `class A extends Base<number> implements HasName, Plain {}`,
      `class B extends ns.Base {}`,
      `interface C extends HasName {}`,
    ],
    expected: [
      'A>Shape ./shape.js',
      'A>Named ./shape.js',
      'A>Plain -',
      'B>Base -',
      'C>Named ./shape.js',
    ],
  },
  {
    language: 'python',
    path: 'a.py',
    source: [
      `import base as Mod`,
      `from .shape import (Shape as Base, Plain)`,
      `class A(Base, Plain): pass`,
      `class B(Mod.Base): pass`,
    ],
    expected: ['A>Shape .shape', 'A>Plain -', 'B>Base -'],
  },
  {
    language: 'kotlin',
    path: 'a.kt',
    source: [`import geo.Shape as Base`, `class A : Base(1)`, `class B : other.Base()`],
    expected: ['A>Shape geo.Shape', 'B>Base -'],
  },
  {
    language: 'scala',
    path: 'a.scala',
    source: [
      `import geo.{Shape => Base, Hidden => _}`,
      `class A(x: Int) extends Base(x) with Plain`,
      `class B extends other.Base`,
    ],
    expected: ['A>Shape geo', 'A>Plain -', 'B>Base -'],
  },
  {
    language: 'rust',
    path: 'a.rs',
    source: [
      `use crate::shape::{self as geometry, Shape as Base, Plain as _};`,
      `impl Base for A {}`,
      `impl other::Base for B {}`,
    ],
    expected: ['A>Shape crate::shape::Shape', 'B>Base -'],
  },
  {
    language: 'php',
    path: 'a.php',
    source: [
      `<?php`,
      `use Geo\\Shape as Base;`,
      `use Geo\\{Named as HasName};`,
      `class A extends Base implements HasName {}`,
      `class B extends \\Base {}`,
    ],
    expected: ['A>Shape Geo\\Shape', 'A>Named Geo\\Named', 'B>Base -'],
  },
  {
    language: 'csharp',
    path: 'a.cs',
    source: [
      `using Base = Geo.Shape<int>;`,
      `using G = Geo;`,
      `using Pair = (int, int);`,
      `class A : Base {}`,
      `class B : G.Base {}`,
    ],
    expected: ['A>Shape Geo.Shape<int>', 'B>Base -'],
  },
];

describe('renamed imports', () => {
  it.each(CASES)('records the original base name in $language', async (c) => {
    expect(await bases(c.path, c.language, c.source)).toEqual(c.expected);
  });

  it('leaves default imports alone, since the original name is not in the file', async () => {
    expect(
      await bases('a.ts', 'typescript', [
        `import { default as Base } from './shape.js';`,
        `class A extends Base {}`,
      ]),
    ).toEqual(['A>Base -']);
  });

  it('uses the nearest import above when a name is bound twice', async () => {
    expect(
      await bases('a.rs', 'rust', [
        `mod a { use crate::x::First as Base;`,
        `  impl Base for A {} }`,
        `mod b { use crate::x::Second as Base;`,
        `  impl Base for B {} }`,
      ]),
    ).toEqual(['A>First crate::x::First', 'B>Second crate::x::Second']);
  });

  it('finds an import written below the type', async () => {
    expect(
      await bases('a.ts', 'typescript', [
        `class A extends Base {}`,
        `import { Shape as Base } from './shape.js';`,
      ]),
    ).toEqual(['A>Shape ./shape.js']);
  });

  it('changes the edge hash when only the alias changes', async () => {
    const hash = async (alias: string) =>
      edgesHash(
        await extractGraph('a.ts', 'typescript', `import { A as ${alias} } from './a.js';`),
      );
    expect(await hash('B')).not.toBe(await hash('C'));
  });
});
