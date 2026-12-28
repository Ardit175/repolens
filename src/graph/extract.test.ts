import { describe, expect, it } from 'vitest';
import { edgesHash, extractGraph } from './index.js';

/** Compact view of edges: "import target [as alias] module@line", "kind target [parent.]from@line". */
async function edges(path: string, language: Parameters<typeof extractGraph>[1], src: string) {
  const all = await extractGraph(path, language, src);
  return all.map((e) => {
    const where = e.from ? `${e.fromParent ? e.fromParent + '.' : ''}${e.from}` : '-';
    return e.kind === 'import'
      ? `import ${e.target}${e.alias ? ` as ${e.alias}` : ''} ${e.module}@${e.line}`
      : `${e.kind} ${e.target} ${where}@${e.line}`;
  });
}

describe('TypeScript edges', () => {
  it('extracts every import form', async () => {
    const src = [
      `import def from './a.js';`,
      `import { a, b as c } from './b.js';`,
      `import * as ns from './c.js';`,
      `import './side.js';`,
      `import type { T } from './t.js';`,
      `export { x, y as z } from './d.js';`,
      `export * from './e.js';`,
      `const fs = require('node:fs');`,
      `const local = 1;`,
    ].join('\n');
    expect(await edges('a.ts', 'typescript', src)).toEqual([
      'import def ./a.js@1',
      'import a ./b.js@2',
      'import b as c ./b.js@2',
      'import * ./c.js@3',
      'import * ./side.js@4',
      'import T ./t.js@5',
      'import x ./d.js@6',
      'import y ./d.js@6',
      'import * ./e.js@7',
      'import * node:fs@8',
    ]);
  });

  it('attributes calls to the enclosing chunk-level symbol', async () => {
    const src = [
      `top();`, // 1
      `export function outer() {`, // 2
      `  foo();`, // 3
      `  const inner = () => bar();`, // 4 nested: stays in outer
      `  a.b.baz(new Widget(), new ns.Gadget());`, // 5
      `}`,
      `export const arrow = () => { qux(); };`, // 7
      `const notFn = make();`, // 8
      `class Svc extends Base {`, // 9
      `  field = init();`, // 10
      `  run() { this.go(); }`, // 11
      `  static make() { return new Svc(); }`, // 12
      `}`,
    ].join('\n');
    expect(await edges('a.ts', 'typescript', src)).toEqual([
      'call top -@1',
      'call foo outer@3',
      'call bar outer@4',
      'call baz outer@5',
      'call Widget outer@5',
      'call Gadget outer@5',
      'call qux arrow@7',
      'call make -@8',
      'inherit Base Svc@9',
      'call init Svc@10',
      'call go Svc.run@11',
      'call Svc Svc.make@12',
    ]);
  });

  it('deduplicates identical edges and sets the language from the caller', async () => {
    const result = await extractGraph('a.jsx', 'jsx', `function f() { g(); g(); }`);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ language: 'jsx', path: 'a.jsx', target: 'g', line: 1 });
  });

  it('handles tsx and javascript grammars and ignores dynamic callees', async () => {
    expect(await edges('a.tsx', 'tsx', `const A = () => <div>{f()}</div>;`)).toEqual([
      'call f A@1',
    ]);
    expect(await edges('a.js', 'javascript', `(() => 1)(); x[0]();`)).toEqual([]);
  });

  it('does not throw on broken syntax', async () => {
    const result = await extractGraph('a.ts', 'typescript', `import { from\nfunction (( { foo(`);
    expect(Array.isArray(result)).toBe(true);
  });
});

describe('Python edges', () => {
  it('extracts every import form', async () => {
    const src = [
      `import a.b`,
      `import c as x, d`,
      `from m import a, b as c`,
      `from . import sibling`,
      `from ..pkg.mod import thing`,
      `from n import *`,
    ].join('\n');
    expect(await edges('a.py', 'python', src)).toEqual([
      'import * a.b@1',
      'import * c@2',
      'import * d@2',
      'import a m@3',
      'import b as c m@3',
      'import sibling .@4',
      'import thing ..pkg.mod@5',
      'import * n@6',
    ]);
  });

  it('attributes calls to defs, methods and classes', async () => {
    const src = [
      `top()`, // 1
      `def f():`, // 2
      `    foo()`, // 3
      `    def inner():`, // 4
      `        bar()`, // 5
      `    obj.attr.baz()`, // 6
      `@deco(1)`, // 7
      `class K:`, // 8
      `    x = make()`, // 9
      `    @staticmethod`, // 10
      `    def m(self):`, // 11
      `        self.go()`, // 12
      `        import os`, // 13
    ].join('\n');
    expect(await edges('a.py', 'python', src)).toEqual([
      'call top -@1',
      'call foo f@3',
      'call bar f@5',
      'call baz f@6',
      'call deco K@7',
      'call make K@9',
      'call go K.m@12',
      'import * os@13',
    ]);
  });

  it('keeps decorator calls on decorated functions inside the function', async () => {
    expect(await edges('a.py', 'python', `@wrap(1)\ndef f():\n    pass\n`)).toEqual([
      'call wrap f@1',
    ]);
  });

  it('does not throw on broken syntax', async () => {
    const result = await extractGraph('a.py', 'python', `def (:\n  from import\n  foo(`);
    expect(Array.isArray(result)).toBe(true);
  });
});

describe('C# edges', () => {
  it('extracts using directives', async () => {
    const src = [
      `using System;`,
      `using System.Collections.Generic;`,
      `using static System.Math;`,
      `using IO = System.IO;`,
    ].join('\n');
    expect(await edges('a.cs', 'csharp', src)).toEqual([
      'import * System@1',
      'import * System.Collections.Generic@2',
      'import * System.Math@3',
      'import IO System.IO@4',
    ]);
  });

  it('attributes calls to methods, constructors and types', async () => {
    const src = [
      `namespace N {`, // 1
      `  public class Svc {`, // 2
      `    private Repo r = new Repo();`, // 3
      `    public Svc() { Init(); }`, // 4
      `    public void Run() {`, // 5
      `      Foo();`, // 6
      `      a.Bar();`, // 7
      `      a.Baz<int>(1);`, // 8
      `      var x = new Ns.Widget<T>();`, // 9
      `      a?.Opt();`, // 10
      `    }`,
      `    class Nested { void Go() { Deep(); } }`, // 12
      `  }`,
      `}`,
    ].join('\n');
    expect(await edges('a.cs', 'csharp', src)).toEqual([
      'call Repo Svc@3',
      'call Init Svc.Svc@4',
      'call Foo Svc.Run@6',
      'call Bar Svc.Run@7',
      'call Baz Svc.Run@8',
      'call Widget Svc.Run@9',
      'call Opt Svc.Run@10',
      'call Deep Nested.Go@12',
    ]);
  });

  it('handles file-scoped namespaces, interfaces and top-level statements', async () => {
    const src = `namespace N;\ninterface I { int P { get; } }\nclass C { void M() { X(); } }\n`;
    expect(await edges('a.cs', 'csharp', src)).toEqual(['call X C.M@3']);
    expect(await edges('b.cs', 'csharp', `Console.WriteLine(1);`)).toEqual(['call WriteLine -@1']);
  });

  it('does not throw on broken syntax', async () => {
    const result = await extractGraph('a.cs', 'csharp', `using ;\nclass { void ( { Foo(`);
    expect(Array.isArray(result)).toBe(true);
  });
});

describe('Java edges', () => {
  it('extracts plain, wildcard and static imports', async () => {
    const src = [
      `package p;`,
      `import a.b.C;`,
      `import a.b.*;`,
      `import static a.b.C.m;`,
      `import static a.b.C.*;`,
      `import Single;`,
    ].join('\n');
    expect(await extractGraph('A.java', 'java', src)).toEqual([
      { path: 'A.java', language: 'java', kind: 'import', target: 'C', module: 'a.b.C', line: 2 },
      { path: 'A.java', language: 'java', kind: 'import', target: '*', module: 'a.b', line: 3 },
      { path: 'A.java', language: 'java', kind: 'import', target: 'm', module: 'a.b.C.m', line: 4 },
      { path: 'A.java', language: 'java', kind: 'import', target: '*', module: 'a.b.C', line: 5 },
      {
        path: 'A.java',
        language: 'java',
        kind: 'import',
        target: 'Single',
        module: 'Single',
        line: 6,
      },
    ]);
  });

  it('records the exact fields of a call edge', async () => {
    const src = `class K { void run() { a.b.foo(); } }`;
    expect(await extractGraph('K.java', 'java', src)).toEqual([
      {
        path: 'K.java',
        language: 'java',
        kind: 'call',
        target: 'foo',
        from: 'run',
        fromParent: 'K',
        line: 1,
      },
    ]);
  });

  it('attributes calls to methods, constructors, field initialisers and nested types', async () => {
    const src = [
      `package p;`, // 1
      `public class Svc<T> extends Base {`, // 2
      `  private Repo r = make();`, // 3
      `  public Svc() { init(); }`, // 4
      `  public void run() {`, // 5
      `    foo();`, // 6
      `    a.bar();`, // 7
      `    a.foo().baz();`, // 8
      `    var x = new Widget<T>();`, // 9
      `    var y = new a.b.Gadget();`, // 10
      `  }`,
      `  class Nested { void go() { deep(); } }`, // 12
      `}`,
    ].join('\n');
    expect(await edges('Svc.java', 'java', src)).toEqual([
      'inherit Base Svc@2',
      'call make Svc@3',
      'call init Svc.Svc@4',
      'call foo Svc.run@6',
      'call bar Svc.run@7',
      'call baz Svc.run@8',
      'call foo Svc.run@8',
      'call Widget Svc.run@9',
      'call Gadget Svc.run@10',
      'call deep Nested.go@12',
    ]);
  });

  it('handles enums, records, interfaces and annotation types', async () => {
    const src = [
      `enum E { A, B; void f() { g(); } }`, // 1
      `record R(int a) { void z() { y(); } }`, // 2
      `interface I { default void d() { x(); } }`, // 3
      `@interface Ann { int v() default 1; }`, // 4
    ].join('\n');
    expect(await edges('T.java', 'java', src)).toEqual([
      'call g E.f@1',
      'call y R.z@2',
      'call x I.d@3',
    ]);
  });

  it('gives no edges for a file with only a package line', async () => {
    expect(await extractGraph('p.java', 'java', 'package p;\n')).toEqual([]);
  });

  it('does not throw on broken syntax', async () => {
    const result = await extractGraph('A.java', 'java', `import ;\nclass { void ( { foo(`);
    expect(Array.isArray(result)).toBe(true);
  });
});

describe('extractGraph', () => {
  it('returns no edges for unsupported or unknown languages', async () => {
    expect(await extractGraph('a.sh', 'shell', 'foo')).toEqual([]);
    expect(await extractGraph('a.txt', undefined, 'foo()')).toEqual([]);
  });
});

describe('edgesHash', () => {
  it('is stable for equal edges and sensitive to every field', async () => {
    const src = `import { a } from './x.js';\nfunction f() { a(); }`;
    const first = await extractGraph('a.ts', 'typescript', src);
    const second = await extractGraph('a.ts', 'typescript', src);
    const hash = edgesHash(first);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(edgesHash(second)).toBe(hash);
    expect(edgesHash([])).not.toBe(hash);

    const base = first[1]!;
    for (const change of [
      { target: 'z' },
      { line: base.line + 1 },
      { from: 'g' },
      { fromParent: 'K' },
      { path: 'b.ts' },
      { kind: 'import' as const },
    ]) {
      expect(edgesHash([first[0]!, { ...base, ...change }])).not.toBe(hash);
    }
    expect(edgesHash([first[0]!, { ...base, module: 'm' }])).not.toBe(hash);
  });
});

describe('Go edges', () => {
  it('extracts single, grouped, aliased, dot and blank imports', async () => {
    const src = [
      `package main`, // 1
      `import "fmt"`, // 2
      `import (`, // 3
      `  "net/http"`, // 4
      `  str "strings"`, // 5
      `  . "math"`, // 6
      `  _ "embed"`, // 7
      `)`,
    ].join('\n');
    expect(await edges('a.go', 'go', src)).toEqual([
      'import fmt fmt@2',
      'import http net/http@4',
      'import str strings@5',
      'import * math@6',
      'import * embed@7',
    ]);
  });

  it('attributes calls to functions and to methods with their receiver type', async () => {
    const src = [
      `package main`, // 1
      `func run() {`, // 2
      `  foo()`, // 3
      `  http.Get("x")`, // 4
      `  s.Close()`, // 5
      `  c := Circle{}`, // 6
      `}`,
      `func (c *Circle) Area() float64 { return helper() }`, // 8
      `func (b Box[T]) Get() T { return b.load() }`, // 9
      `func (*Plain) Name() string { return name() }`, // 10
    ].join('\n');
    expect(await edges('a.go', 'go', src)).toEqual([
      'call foo run@3',
      'call Get run@4',
      'call Close run@5',
      'call helper Circle.Area@8',
      'call load Box.Get@9',
      'call name Plain.Name@10',
    ]);
  });

  it('handles goroutines, defer, func literals and package-level initialisers', async () => {
    const src = [
      `package main`, // 1
      `var cfg = load()`, // 2
      `func main() {`, // 3
      `  go serve()`, // 4
      `  defer s.Close()`, // 5
      `  func() { inner() }()`, // 6
      `}`,
    ].join('\n');
    expect(await edges('a.go', 'go', src)).toEqual([
      'call load -@2',
      'call serve main@4',
      'call Close main@5',
      'call inner main@6',
    ]);
  });

  it('does not throw on broken syntax', async () => {
    const result = await extractGraph('a.go', 'go', `package\nimport (\nfunc ( { foo(`);
    expect(Array.isArray(result)).toBe(true);
  });
});

describe('Rust edges', () => {
  it('extracts plain, aliased, grouped, self and glob imports', async () => {
    const src = [
      `use std::collections::HashMap;`, // 1
      `use std::io::Result as IoResult;`, // 2
      `use std::fmt::{self, Display, Write as W};`, // 3
      `use crate::util::*;`, // 4
      `use serde;`, // 5
    ].join('\n');
    expect(await edges('a.rs', 'rust', src)).toEqual([
      'import HashMap std::collections::HashMap@1',
      'import Result as IoResult std::io::Result@2',
      'import fmt std::fmt@3',
      'import Display std::fmt::Display@3',
      'import Write as W std::fmt::Write@3',
      'import * crate::util@4',
      'import serde serde@5',
    ]);
  });

  it('attributes calls to functions and to impl methods with the implemented type', async () => {
    const src = [
      `fn run() {`, // 1
      `  foo();`, // 2
      `  Circle::new(1.0);`, // 3
      `  s.close();`, // 4
      `  parse::<u8>("1");`, // 5
      `  println!("x");`, // 6
      `}`,
      `impl Circle {`, // 8
      `  fn area(&self) -> f64 { helper() }`, // 9
      `}`,
      `impl<T> Shape for Wrapper<T> {`, // 11
      `  fn show(&self) { self.load() }`, // 12
      `}`,
    ].join('\n');
    expect(await edges('a.rs', 'rust', src)).toEqual([
      'call foo run@2',
      'call new run@3',
      'call close run@4',
      'call parse run@5',
      'call helper Circle.area@9',
      'inherit Shape Wrapper@11',
      'call load Wrapper.show@12',
    ]);
  });

  it('handles inline modules, statics and broken syntax', async () => {
    const src = [
      `static CFG: Lazy<Cfg> = Lazy::new(load);`, // 1
      `mod inner {`, // 2
      `  fn go() { deep(); }`, // 3
      `}`,
    ].join('\n');
    expect(await edges('a.rs', 'rust', src)).toEqual(['call new -@1', 'call deep go@3']);
    const broken = await extractGraph('a.rs', 'rust', `use a::{;\nfn ( { foo(`);
    expect(Array.isArray(broken)).toBe(true);
  });
});

describe('Ruby edges', () => {
  it('extracts require and require_relative with the string argument as target', async () => {
    const src = [
      `require 'json'`, // 1
      `require_relative "util/helpers"`, // 2
      `require some_path`, // 3
    ].join('\n');
    expect(await edges('a.rb', 'ruby', src)).toEqual([
      'import json json@1',
      'import util/helpers util/helpers@2',
    ]);
  });

  it('attributes calls to methods with the enclosing class and skips noise', async () => {
    const src = [
      `class Circle`, // 1
      `  attr_accessor :radius`, // 2
      `  def area`, // 3
      `    helper(radius)`, // 4
      `    puts "x"`, // 5
      `    Geometry.square(1)`, // 6
      `  end`, // 7
      `  def self.unit`, // 8
      `    new(1)`, // 9
      `  end`, // 10
      `  class Label`, // 11
      `    def text; render(1); end`, // 12
      `  end`, // 13
      `end`, // 14
      `def run`, // 15
      `  shapes.map { |s| s.area }`, // 16
      `end`, // 17
      `setup(1)`, // 18
    ].join('\n');
    expect(await edges('a.rb', 'ruby', src)).toEqual([
      'call helper Circle.area@4',
      'call square Circle.area@6',
      'call render Label.text@12',
      'call map run@16',
      'call area run@16',
      'call setup -@18',
    ]);
  });

  it('handles scoped modules and broken syntax', async () => {
    const src = [`module A::B`, `  def f; g(1); end`, `end`].join('\n');
    expect(await edges('a.rb', 'ruby', src)).toEqual(['call g B.f@2']);
    const broken = await extractGraph('a.rb', 'ruby', `require 'x\ndef ( foo(`);
    expect(Array.isArray(broken)).toBe(true);
  });
});

describe('PHP edges', () => {
  it('extracts use (with aliases and groups) and include/require with string targets', async () => {
    const src = [
      `<?php`, // 1
      `use Util\\Helpers;`, // 2
      `use Util\\Format as Fmt;`, // 3
      `use Lib\\{Box, Tag as T};`, // 4
      `require_once 'util/helpers.php';`, // 5
      `include "a.php";`, // 6
      `require $path;`, // 7
    ].join('\n');
    expect(await edges('a.php', 'php', src)).toEqual([
      'import Helpers Util\\Helpers@2',
      'import Format as Fmt Util\\Format@3',
      'import Box Lib\\Box@4',
      'import Tag as T Lib\\Tag@4',
      'import util/helpers.php util/helpers.php@5',
      'import a.php a.php@6',
    ]);
  });

  it('attributes calls to methods with the enclosing type and skips noise', async () => {
    const src = [
      `<?php`, // 1
      `namespace App;`, // 2
      `class Circle {`, // 3
      `  public function area() {`, // 4
      `    helper($this->r);`, // 5
      `    count([]);`, // 6
      `    $this->scale(2);`, // 7
      `    Geometry::square(1);`, // 8
      `    return new \\Lib\\Box();`, // 9
      `  }`, // 10
      `}`, // 11
      `function run($s) {`, // 12
      `  $s?->area();`, // 13
      `}`, // 14
      `setup(1);`, // 15
    ].join('\n');
    expect(await edges('a.php', 'php', src)).toEqual([
      'call helper Circle.area@5',
      'call scale Circle.area@7',
      'call square Circle.area@8',
      'call Box Circle.area@9',
      'call area run@13',
      'call setup -@15',
    ]);
  });

  it('handles braced namespaces and broken syntax', async () => {
    const src = `<?php\nnamespace A {\n  function f() { g(); }\n}\n`;
    expect(await edges('a.php', 'php', src)).toEqual(['call g f@3']);
    const broken = await extractGraph('a.php', 'php', `<?php use X\nfunction ( foo(`);
    expect(Array.isArray(broken)).toBe(true);
  });
});

describe('Kotlin edges', () => {
  it('extracts imports with aliases and wildcards', async () => {
    const src = [
      `package a`, // 1
      `import util.Helpers`, // 2
      `import util.Format as Fmt`, // 3
      `import lib.*`, // 4
    ].join('\n');
    expect(await edges('a.kt', 'kotlin', src)).toEqual([
      'import Helpers util.Helpers@2',
      'import Format as Fmt util.Format@3',
      'import * lib@4',
    ]);
  });

  it('attributes calls to functions and methods and skips noise', async () => {
    const src = [
      `class Circle {`, // 1
      `  fun area() {`, // 2
      `    helper(r)`, // 3
      `    println(listOf(1) to 2)`, // 4
      `    this.scale(2)`, // 5
      `    Geometry.square(1)`, // 6
      `    Box(1).open()`, // 7
      `  }`, // 8
      `  companion object {`, // 9
      `    fun make() = Circle()`, // 10
      `  }`, // 11
      `}`, // 12
      `fun run(s: Shape) {`, // 13
      `  s.area()`, // 14
      `  require(true)`, // 15
      `}`, // 16
      `setup(1)`, // 17
    ].join('\n');
    expect(await edges('a.kt', 'kotlin', src)).toEqual([
      'call helper Circle.area@3',
      'call scale Circle.area@5',
      'call square Circle.area@6',
      'call open Circle.area@7',
      'call Box Circle.area@7',
      'call Circle Companion.make@10',
      'call area run@14',
      'call setup -@17',
    ]);
  });

  it('handles broken syntax', async () => {
    const broken = await extractGraph('a.kt', 'kotlin', `import x.\nfun ( foo(`);
    expect(Array.isArray(broken)).toBe(true);
  });
});

describe('Swift edges', () => {
  it('extracts every import form', async () => {
    const src = [
      `import Foundation`, // 1
      `import struct Foo.Bar`, // 2
      `import Foo.Baz`, // 3
    ].join('\n');
    expect(await edges('a.swift', 'swift', src)).toEqual([
      'import Foundation Foundation@1',
      'import Bar Foo.Bar@2',
      'import Baz Foo.Baz@3',
    ]);
  });

  it('attributes calls to functions, methods and initializers and skips noise', async () => {
    const src = [
      `struct Circle {`, // 1
      `  init(r: Double) {`, // 2
      `    setup(r)`, // 3
      `  }`, // 4
      `  func area() -> Double {`, // 5
      `    helper(r)`, // 6
      `    print(max(1, 2))`, // 7
      `    self.scale(2)`, // 8
      `    Geometry.square(1)`, // 9
      `    let d = Double(r)`, // 10
      `    return Box(side: 1).open()`, // 11
      `  }`, // 12
      `}`, // 13
      `func run(s: Shape) {`, // 14
      `  s.area()`, // 15
      `  fatalError("no")`, // 16
      `}`, // 17
      `setup(1)`, // 18
    ].join('\n');
    expect(await edges('a.swift', 'swift', src)).toEqual([
      'call setup Circle.init@3',
      'call helper Circle.area@6',
      'call scale Circle.area@8',
      'call square Circle.area@9',
      'call open Circle.area@11',
      'call Box Circle.area@11',
      'call area run@15',
      'call setup -@18',
    ]);
  });

  it('scopes extension members to the extended type', async () => {
    const src = [
      `extension Shape: Drawable {`, // 1
      `  func draw() { render() }`, // 2
      `}`, // 3
      `extension Net.Client {`, // 4
      `  func send() { post() }`, // 5
      `}`, // 6
      `protocol P { func f() }`, // 7
      `enum E { case a; func g() { h() } }`, // 8
      `actor A { func i() { j() } }`, // 9
    ].join('\n');
    expect(await edges('a.swift', 'swift', src)).toEqual([
      'inherit Drawable Shape@1',
      'call render Shape.draw@2',
      'call post Client.send@5',
      'call h E.g@8',
      'call j A.i@9',
    ]);
  });

  it('handles broken syntax', async () => {
    const broken = await extractGraph('a.swift', 'swift', `import\nfunc ( foo(`);
    expect(Array.isArray(broken)).toBe(true);
  });
});

describe('Scala edges', () => {
  it('extracts every import form', async () => {
    const src = [
      `import scala.collection.mutable`, // 1
      `import scala.util.{Try, Success => Ok}`, // 2
      `import java.util._`, // 3
      `import a.b.{C, _}`, // 4
    ].join('\n');
    expect(await edges('a.scala', 'scala', src)).toEqual([
      'import mutable scala.collection.mutable@1',
      'import Try scala.util@2',
      'import Success as Ok scala.util@2',
      'import * java.util@3',
      'import C a.b@4',
      'import * a.b@4',
    ]);
  });

  it('attributes calls to methods, functions, traits and constructors and skips noise', async () => {
    const src = [
      `class Circle(r: Double) {`, // 1
      `  def area: Double = {`, // 2
      `    helper(r)`, // 3
      `    println(List(1))`, // 4
      `    this.scale(2)`, // 5
      `    Geometry.square[Int](1)`, // 6
      `    new Box(1)`, // 7
      `    new Lid`, // 8
      `    r`, // 9
      `  }`, // 10
      `}`, // 11
      `object Main {`, // 12
      `  val x = setup(1)`, // 13
      `  def run(s: Shape) = s.area()`, // 14
      `}`, // 15
      `trait T { def f = g() }`, // 16
      `def top() = setup(1)`, // 17
    ].join('\n');
    expect(await edges('a.scala', 'scala', src)).toEqual([
      'call helper Circle.area@3',
      'call scale Circle.area@5',
      'call square Circle.area@6',
      'call Box Circle.area@7',
      'call Lid Circle.area@8',
      'call setup -@13',
      'call area Main.run@14',
      'call g T@16',
      'call setup top@17',
    ]);
  });

  it('finds calls inside package blocks', async () => {
    const src = ['package p {', '  object O { def f() = g() }', '}'].join('\n');
    expect(await edges('a.scala', 'scala', src)).toEqual(['call g O.f@2']);
  });

  it('handles broken syntax', async () => {
    const broken = await extractGraph('a.scala', 'scala', `import\ndef ( foo(`);
    expect(Array.isArray(broken)).toBe(true);
  });
});

describe('C edges', () => {
  it('extracts quoted and angle includes with the path as written', async () => {
    const src = [
      `#include <stdio.h>`, // 1
      `#include "shapes.h"`, // 2
      `#include "util/list.h"`, // 3
    ].join('\n');
    expect(await edges('a.c', 'c', src)).toEqual([
      'import stdio.h stdio.h@1',
      'import shapes.h shapes.h@2',
      'import util/list.h util/list.h@3',
    ]);
  });

  it('attributes calls to functions and skips libc noise', async () => {
    const src = [
      `int area(int r) {`, // 1
      `  printf("x");`, // 2
      `  char *p = malloc(4);`, // 3
      `  free(p);`, // 4
      `  return square(r);`, // 5
      `}`, // 6
      `int *make(void) {`, // 7
      `  ops->run(1);`, // 8
      `  (*cb)(2);`, // 9
      `  return 0;`, // 10
      `}`, // 11
      `static int g = init();`, // 12
    ].join('\n');
    expect(await edges('a.c', 'c', src)).toEqual([
      'call square area@5',
      'call run make@8',
      'call init -@12',
    ]);
  });

  it('visits functions inside #ifdef blocks', async () => {
    const src = [`#ifdef X`, `void f(void) { g(); }`, `#else`, `void h(void) { i(); }`, `#endif`];
    expect(await edges('a.c', 'c', src.join('\n'))).toEqual(['call g f@2', 'call i h@4']);
  });

  it('reads the fixture', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(
      new URL('../../test/fixtures/c-basic/shapes.c', import.meta.url),
      'utf8',
    );
    expect(await edges('shapes.c', 'c', src)).toEqual([
      'import stdio.h stdio.h@1',
      'import shapes.h shapes.h@2',
      'call square circle_area@24',
      'call circle_area extra@29',
      'call circle_area main@35',
      'call extra main@35',
    ]);
  });

  it('handles broken syntax', async () => {
    const broken = await extractGraph('a.c', 'c', `#include\nint ( foo(`);
    expect(Array.isArray(broken)).toBe(true);
  });
});

describe('C++ edges', () => {
  it('extracts quoted and angle includes with the path as written', async () => {
    const src = [`#include <vector>`, `#include "util/list.hpp"`].join('\n');
    expect(await edges('a.cpp', 'cpp', src)).toEqual([
      'import vector vector@1',
      'import util/list.hpp util/list.hpp@2',
    ]);
  });

  it('records plain, member, qualified and new calls and skips noise', async () => {
    const src = [
      `void run() {`, // 1
      `  f();`, // 2
      `  a.g();`, // 3
      `  b->h();`, // 4
      `  ns::k();`, // 5
      `  auto p = new Widget(1);`, // 6
      `  std::move(x);`, // 7
      `  auto u = std::make_unique<Widget>();`, // 8
      `  printf("x");`, // 9
      `  tmpl<int>(1);`, // 10
      `  o.m<int>();`, // 11
      `  (*fp)();`, // 12
      `}`, // 13
      `int v = init();`, // 14
    ].join('\n');
    expect(await edges('a.cpp', 'cpp', src)).toEqual([
      'call f run@2',
      'call g run@3',
      'call h run@4',
      'call k run@5',
      'call Widget run@6',
      'call tmpl run@10',
      'call m run@11',
      'call init -@14',
    ]);
  });

  it('attributes calls to methods with their class as parent', async () => {
    const src = [
      `namespace n {`, // 1
      `class A {`, // 2
      ` public:`, // 3
      `  void f() { g(); }`, // 4
      `  struct In { void i() { j(); } };`, // 5
      `};`, // 6
      `}`, // 7
      `void A::m() { k(); }`, // 8
      `template <class T> void Box<T>::put() { l(); }`, // 9
      `extern "C" { void c_api() { z(); } }`, // 10
      `struct S { int v; } s = make();`, // 11
      `int* ptr() { return q(); }`, // 12
    ].join('\n');
    expect(await edges('a.cpp', 'cpp', src)).toEqual([
      'call g A.f@4',
      'call j In.i@5',
      'call k A.m@8',
      'call l Box.put@9',
      'call z c_api@10',
      'call make -@11',
      'call q ptr@12',
    ]);
  });

  it('visits functions inside #ifdef blocks', async () => {
    const src = [`#ifdef X`, `void f() { g(); }`, `#endif`].join('\n');
    expect(await edges('a.cpp', 'cpp', src)).toEqual(['call g f@2']);
  });

  it('reads the fixture', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(
      new URL('../../test/fixtures/cpp-basic/shapes.cpp', import.meta.url),
      'utf8',
    );
    expect(await edges('shapes.cpp', 'cpp', src)).toEqual([
      'import memory memory@1',
      'import shapes.hpp shapes.hpp@2',
      'inherit Shape Circle@16',
      'call square Circle.area@21',
      'call scale Circle.grow@36',
      'call Circle main@49',
      'call area main@50',
      'call make main@51',
    ]);
  });

  it('handles broken syntax', async () => {
    const broken = await extractGraph('a.cpp', 'cpp', `#include\nint ( foo(`);
    expect(Array.isArray(broken)).toBe(true);
  });
});
