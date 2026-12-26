import { describe, expect, it } from 'vitest';
import type { Language } from '../language.js';
import { edgesHash, extractGraph } from './index.js';

/** Inherit edges as "[parent.]from>target@line". */
async function inherits(path: string, language: Language, lines: string[]): Promise<string[]> {
  const edges = await extractGraph(path, language, lines.join('\n'));
  return edges
    .filter((e) => e.kind === 'inherit')
    .map((e) => `${e.fromParent ? e.fromParent + '.' : ''}${e.from}>${e.target}@${e.line}`);
}

interface Case {
  title: string;
  language: Language;
  path: string;
  source: string[];
  expected: string[];
}

const CASES: Case[] = [
  {
    title: 'TypeScript classes and interfaces',
    language: 'typescript',
    path: 'a.ts',
    source: [
      'export default abstract class A<T> extends ns.B<T> implements C, n.D<X> {}',
      'interface I extends J, k.K<Y> {}',
      'const Z = class extends B {};',
      'export class Outer {',
      '  static make() { class Inner extends Base {} }',
      '}',
      'class M extends mixin(Base) {}',
      'export default class extends Anonymous {}',
      'let late; late = class extends Unnamed {};',
    ],
    expected: ['A>B@1', 'A>C@1', 'A>D@1', 'I>J@2', 'I>K@2', 'Z>B@3', 'Outer.Inner>Base@5'],
  },
  {
    title: 'TSX',
    language: 'tsx',
    path: 'a.tsx',
    source: ['export class View extends React.Component<Props> { render() { return <div />; } }'],
    expected: ['View>Component@1'],
  },
  {
    title: 'JavaScript',
    language: 'javascript',
    path: 'a.js',
    source: [
      'const A = class Own extends B {};',
      'class C extends ns.D {}',
      'class E extends mixin(G) {}',
    ],
    expected: ['A>B@1', 'C>D@2'],
  },
  {
    title: 'JSX',
    language: 'jsx',
    path: 'a.jsx',
    source: ['class V extends Component {}'],
    expected: ['V>Component@1'],
  },
  {
    title: 'Python',
    language: 'python',
    path: 'a.py',
    source: [
      'class A(Base, mod.Other, Generic[T], object, metaclass=Meta, make(x), *rest):',
      '    class N(P):',
      '        pass',
    ],
    expected: ['A>Base@1', 'A>Other@1', 'A>Generic@1', 'A.N>P@2'],
  },
  {
    title: 'C#',
    language: 'csharp',
    path: 'a.cs',
    source: [
      'class A<T> : Base<T>, N.IFoo, global::N.M.IGen<int> where T : Limit {}',
      'record R(int X) : B(X), I;',
      'struct S : IS {}',
      'record struct RS : IR;',
      'interface J : K { class Nested : Q {} }',
      'enum E : byte { X }',
    ],
    expected: [
      'A>Base@1',
      'A>IFoo@1',
      'A>IGen@1',
      'R>B@2',
      'R>I@2',
      'S>IS@3',
      'RS>IR@4',
      'J>K@5',
      'J.Nested>Q@5',
    ],
  },
  {
    title: 'Java',
    language: 'java',
    path: 'A.java',
    source: [
      'class A<T> extends b.B<T> implements C, d.D<E> {',
      '  static class In extends Base {}',
      '  void f() { new Object() {}; }',
      '}',
      'interface I extends J, K<L> {}',
      'record R(int x) implements M {}',
      'enum E implements N { X }',
    ],
    expected: ['A>B@1', 'A>C@1', 'A>D@1', 'A.In>Base@2', 'I>J@5', 'I>K@5', 'R>M@6', 'E>N@7'],
  },
  {
    title: 'Kotlin',
    language: 'kotlin',
    path: 'a.kt',
    source: [
      'class A<T>(x: Int) : Base<T>(x), Iface, p.Iface2 by x, () -> Unit {',
      '    companion object : Factory() {}',
      '}',
      'object O : G',
      'interface I : J',
      'enum class E : K { X }',
      'val anonymous = object : H {}',
    ],
    expected: [
      'A>Base@1',
      'A>Iface@1',
      'A>Iface2@1',
      'A.Companion>Factory@2',
      'O>G@4',
      'I>J@5',
      'E>K@6',
    ],
  },
  {
    title: 'Scala',
    language: 'scala',
    path: 'a.scala',
    source: [
      'class A[T] extends p.B[T](x, ")") with C with d.D[E]',
      'trait U extends V',
      'object O extends W(1)(2)',
      '  with X {',
      '  class In extends Y(a) with Z {}',
      '}',
      'case class Cc(a: Int) extends Q',
    ],
    expected: [
      'A>B@1',
      'A>C@1',
      'A>D@1',
      'U>V@2',
      'O>W@3',
      'O>X@4',
      'O.In>Y@5',
      'O.In>Z@5',
      'Cc>Q@7',
    ],
  },
  {
    title: 'Swift',
    language: 'swift',
    path: 'a.swift',
    source: [
      'class A<T>: ns.B<T>, C {}',
      'struct S: P { enum K: Int, Codable { case a } }',
      'enum E: String { case a }',
      'actor Ac: Q {}',
      'protocol Pr: R {}',
      'extension Foo.Bar: Proto {}',
      'extension Array: P2 where Element: Equatable {}',
    ],
    expected: [
      'A>B@1',
      'A>C@1',
      'S>P@2',
      'S.K>Codable@2',
      'Ac>Q@4',
      'Pr>R@5',
      'Foo.Bar>Proto@6',
      'Array>P2@7',
    ],
  },
  {
    title: 'PHP',
    language: 'php',
    path: 'a.php',
    source: [
      '<?php',
      'class A extends \\N\\B implements C, N\\D {',
      '  use T1, N\\T2 { x as y; }',
      '}',
      'interface I extends J, K {}',
      'trait Tr { use U; }',
      "enum E: string implements L { case a = 'x'; }",
      '$o = new class extends Z {};',
    ],
    expected: ['A>B@2', 'A>C@2', 'A>D@2', 'A>T1@3', 'A>T2@3', 'I>J@5', 'I>K@5', 'Tr>U@6', 'E>L@7'],
  },
  {
    title: 'Ruby',
    language: 'ruby',
    path: 'a.rb',
    source: [
      'class A < M::B',
      '  include C, D::E',
      '  prepend F',
      '  extend self',
      '  extend G',
      '  include helper()',
      '  self.include(Explicit)',
      '  def x; include InMethod; end',
      'end',
      'module Mo',
      '  include H',
      '  class In < J; end',
      'end',
      'class X < Struct.new(:a)',
      'end',
    ],
    expected: ['A>B@1', 'A>C@2', 'A>E@2', 'A>F@3', 'A>G@5', 'Mo>H@11', 'Mo.In>J@12'],
  },
  {
    title: 'Rust',
    language: 'rust',
    path: 'a.rs',
    source: [
      'impl<T> fmt::Display for Wrapper<T> {}',
      'impl From<u8> for m::S {}',
      'impl Inherent {}',
      "trait A: B + c::C<D> + 'a + ?Sized {}",
      'impl !Send for X {}',
      'impl Tr for (u8, u8) {}',
    ],
    expected: ['Wrapper>Display@1', 'S>From@2', 'A>B@4', 'A>C@4'],
  },
  {
    title: 'C++',
    language: 'cpp',
    path: 'a.cpp',
    source: [
      'class D : public B, private ns::C<T>, virtual protected ::E {};',
      'struct S : G { struct In : H {}; };',
      'template <class T> class U : public V<T> {};',
      'enum class En : int { a };',
      'struct { int a; } anonymous;',
    ],
    expected: ['D>B@1', 'D>C@1', 'D>E@1', 'S>G@2', 'S.In>H@2', 'U>V@3'],
  },
];

describe('inheritance edges', () => {
  it.each(CASES)('records base types: $title', async ({ path, language, source, expected }) => {
    expect(await inherits(path, language, source)).toEqual(expected);
  });

  it.each([
    ['c', 'a.c', 'struct A { struct B b; };'],
    ['go', 'a.go', 'package p\ntype A struct { B }'],
  ] as const)('has none for %s, which has no inheritance', async (language, path, source) => {
    expect(await inherits(path, language, [source])).toEqual([]);
  });

  it.each(CASES)('survives syntax errors: $title', async ({ path, language }) => {
    const broken = ['class extends {', 'impl for {', 'class A : (', 'trait : + {'];
    await expect(extractGraph(path, language, broken.join('\n'))).resolves.toBeDefined();
  });

  it('sits beside call and import edges, ordered by line', async () => {
    const src = [
      `import { Base } from './base.js';`,
      'export class A extends Base {',
      '  run() { this.go(); }',
      '}',
    ].join('\n');
    expect(await extractGraph('a.ts', 'typescript', src)).toEqual([
      {
        path: 'a.ts',
        language: 'typescript',
        kind: 'import',
        target: 'Base',
        module: './base.js',
        line: 1,
      },
      {
        path: 'a.ts',
        language: 'typescript',
        kind: 'inherit',
        target: 'Base',
        from: 'A',
        line: 2,
      },
      {
        path: 'a.ts',
        language: 'typescript',
        kind: 'call',
        target: 'go',
        from: 'run',
        fromParent: 'A',
        line: 3,
      },
    ]);
  });

  it('changes the edge hash when a base type changes', async () => {
    const hash = async (baseName: string) =>
      edgesHash(await extractGraph('a.ts', 'typescript', `class A extends ${baseName} {}`));
    expect(await hash('B')).not.toBe(await hash('C'));
  });
});
