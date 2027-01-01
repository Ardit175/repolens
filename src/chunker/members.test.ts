import { describe, expect, it } from 'vitest';
import type { Language } from '../language.js';
import { chunkFile, type Chunk } from './index.js';
import { laterMembers } from './members.js';
import type { RawSymbol } from './types.js';

const row = (startRow: number, endRow = startRow) => ({ startRow, endRow });

describe('laterMembers', () => {
  const type: RawSymbol = { name: 'A', kind: 'class', startRow: 0, endRow: 1 };
  const method = (startRow: number, endRow = startRow): RawSymbol => ({
    name: 'm',
    kind: 'method',
    parent: 'A',
    startRow,
    endRow,
  });
  const ranges = (symbols: RawSymbol[]) => symbols.map((s) => [s.startRow, s.endRow]);

  it('merges neighbours that have no symbol between them', () => {
    const found = laterMembers(type, [method(2)], [row(3), row(5, 6)]);
    expect(found).toEqual([{ name: 'A', kind: 'members', startRow: 3, endRow: 6 }]);
  });

  it('splits the members around a method', () => {
    const found = laterMembers(type, [method(2), method(4, 5)], [row(3), row(6)]);
    expect(ranges(found)).toEqual([
      [3, 3],
      [6, 6],
    ]);
  });

  it('trims the rows that a member shares with a symbol', () => {
    const found = laterMembers(type, [method(2, 3), method(7, 8)], [row(3, 7)]);
    expect(ranges(found)).toEqual([[4, 6]]);
  });

  it('returns nothing when the type and its symbols cover every row', () => {
    expect(laterMembers(type, [method(2, 4)], [row(1), row(3), row(4)])).toEqual([]);
  });

  it('passes the parent of the type on', () => {
    const nested: RawSymbol = { ...type, parent: 'Outer' };
    expect(laterMembers(nested, [method(2)], [row(3)])[0]).toMatchObject({
      name: 'A',
      parent: 'Outer',
    });
  });
});

const describeChunk = (c: Chunk) =>
  `${c.kind}:${c.parent ? c.parent + '.' : ''}${c.name}@${c.startLine}-${c.endLine}`;

/**
 * Chunks a file and checks that no line is in two chunks and that each of the given member lines
 * (1-based) is in exactly one.
 */
async function chunks(language: Language, lines: string[], memberLines: number[]) {
  const found = await chunkFile('file', language, lines.join('\n'));
  const count = new Array<number>(lines.length + 1).fill(0);
  for (const chunk of found) {
    for (let line = chunk.startLine; line <= chunk.endLine; line++) count[line]!++;
  }
  expect(count.flatMap((n, line) => (n > 1 ? [line] : []))).toEqual([]);
  expect(memberLines.filter((line) => count[line] !== 1)).toEqual([]);
  return found.map(describeChunk);
}

interface Case {
  title: string;
  language: Language;
  source: string[];
  memberLines: number[];
  expected: string[];
}

const CASES: Case[] = [
  {
    title: 'C# properties and fields below the constructor',
    language: 'csharp',
    source: [
      'class User {',
      '  private int id;',
      '',
      '  public User() {}',
      '',
      '  // The display name.',
      '  public string Name { get; set; }',
      '  private int age;',
      '',
      '  void Save() {}',
      '#region extra',
      '  public int Extra;',
      '#endregion',
      '}',
    ],
    memberLines: [2, 6, 7, 8, 12],
    expected: [
      'class:User@1-3',
      'method:User.User@4-4',
      'method:User.Save@10-10',
      'members:User@6-8',
      'members:User@12-12',
    ],
  },
  {
    title: 'Java fields and initializers between methods',
    language: 'java',
    source: [
      'public class User {',
      '  private int id;',
      '  void save() {}',
      '  /** Cached. */',
      '  private String name;',
      '  static { init(); }',
      '  void load() {}',
      '  // nothing else',
      '}',
    ],
    memberLines: [2, 4, 5, 6],
    expected: [
      'class:User@1-2',
      'method:User.save@3-3',
      'method:User.load@7-7',
      'members:User@4-6',
    ],
  },
  {
    title: 'TypeScript fields, signatures and static blocks',
    language: 'typescript',
    source: [
      'class User {',
      '  id = 1;',
      '  save() {}',
      '  // the name',
      '  name = "";',
      '  find(id: number): User;',
      '  find(id: any) {}',
      '  static {',
      '    boot();',
      '  }',
      '}',
    ],
    memberLines: [2, 4, 5, 6, 8, 9, 10],
    expected: [
      'class:User@1-2',
      'method:User.save@3-3',
      'method:User.find@7-7',
      'members:User@4-6',
      'members:User@8-10',
    ],
  },
  {
    title: 'JavaScript class fields',
    language: 'javascript',
    source: ['class User {', '  save() {}', '  name = "";', '}'],
    memberLines: [3],
    expected: ['class:User@1-1', 'method:User.save@2-2', 'members:User@3-3'],
  },
  {
    title: 'Python class attributes, nested classes and conditional definitions',
    language: 'python',
    source: [
      'class User:',
      '    table = "users"',
      '',
      '    def save(self):',
      '        pass',
      '',
      '    # Default page size.',
      '    size = 20',
      '    class Meta:',
      '        order = 1',
      '    if DEBUG:',
      '        def dump(self): pass',
      '    pass',
    ],
    memberLines: [2, 7, 8, 9, 10, 11, 12],
    expected: ['class:User@1-3', 'method:User.save@4-5', 'members:User@7-12'],
  },
  {
    title: 'C++ pure virtuals and fields, also inside #if blocks',
    language: 'cpp',
    source: [
      'class Shape {',
      'public:',
      '  int id() { return 1; }',
      '  // The area.',
      '  virtual double area() const = 0;',
      'private:',
      '  int x_;',
      '#ifdef DEBUG',
      '  int hits_;',
      '  void dump() {}',
      '#define LIMIT 3',
      '#else',
      '  int misses_;',
      '#endif',
      '  friend class Canvas;',
      'protected:',
      '};',
    ],
    memberLines: [4, 5, 7, 9, 11, 13, 15],
    expected: [
      'class:Shape@1-2',
      'method:Shape.id@3-3',
      'method:Shape.dump@10-10',
      'members:Shape@4-9',
      'members:Shape@11-15',
    ],
  },
  {
    title: 'PHP properties, constants, trait uses and enum cases',
    language: 'php',
    source: [
      '<?php',
      'class User {',
      '  use HasName;',
      '  public function save() {}',
      '  // The table.',
      "  protected $table = 'users';",
      '  const LIMIT = 10;',
      '}',
      'enum Color {',
      '  case Red;',
      '  public function label() {}',
      '  case Blue;',
      '}',
    ],
    memberLines: [3, 5, 6, 7, 10, 12],
    expected: [
      'class:User@2-3',
      'method:User.save@4-4',
      'members:User@5-7',
      'class:Color@9-10',
      'method:Color.label@11-11',
      'members:Color@12-12',
    ],
  },
  {
    title: 'Ruby constants and calls, but not a bare private',
    language: 'ruby',
    source: [
      'module Billing',
      '  class User',
      '    include Comparable',
      '    def save; end',
      '    # Readers.',
      '    attr_reader :name',
      '    LIMIT = 10',
      '    private',
      '    def load; end',
      '    protected',
      '  end',
      'end',
    ],
    memberLines: [3, 5, 6, 7],
    expected: [
      'class:Billing@1-1',
      'class:Billing.User@2-3',
      'method:User.save@4-4',
      'method:User.load@9-9',
      'members:Billing.User@5-7',
    ],
  },
  {
    title: 'Kotlin properties, accessors, initializers and constructors',
    language: 'kotlin',
    source: [
      'class User {',
      '  val id = 1',
      '  fun save() {}',
      '  // The name.',
      '  var name: String = ""',
      '    get() = field',
      '  init { check() }',
      '  constructor(id: Int) : this()',
      '}',
      'enum class Color {',
      '  RED, BLUE;',
      '  fun label() = name',
      '  val dark = false',
      '}',
    ],
    memberLines: [2, 4, 5, 6, 7, 8, 11, 13],
    expected: [
      'class:User@1-2',
      'method:User.save@3-3',
      'members:User@4-8',
      'enum:Color@10-11',
      'method:Color.label@12-12',
      'members:Color@13-13',
    ],
  },
  {
    title: 'Scala values and type aliases',
    language: 'scala',
    source: [
      'object Users {',
      '  val limit = 10',
      '  def save() = 1',
      '  // Cached.',
      '  var count = 0',
      '  type Id = Int',
      '}',
    ],
    memberLines: [2, 4, 5, 6],
    expected: ['class:Users@1-2', 'method:Users.save@3-3', 'members:Users@4-6'],
  },
  {
    title: 'Swift properties, subscripts and enum cases',
    language: 'swift',
    source: [
      'class User {',
      '  let id = 1',
      '  func save() {}',
      '  // The name.',
      '  var name = ""',
      '  subscript(i: Int) -> Int { i }',
      '}',
      'enum Color {',
      '  case red',
      '  func label() {}',
      '  case blue',
      '}',
    ],
    memberLines: [2, 4, 5, 6, 9, 11],
    expected: [
      'class:User@1-2',
      'method:User.save@3-3',
      'members:User@4-6',
      'enum:Color@8-9',
      'method:Color.label@10-10',
      'members:Color@11-11',
    ],
  },
];

describe('members chunks', () => {
  it.each(CASES)('keeps $title', async ({ language, source, memberLines, expected }) => {
    expect(await chunks(language, source, memberLines)).toEqual(expected);
  });

  it.each<[Language, string[]]>([
    ['csharp', ['class A {', '  void M() {}', '  // end', '}']],
    ['java', ['class A {', '  void m() {}', '  // end', '}']],
    ['typescript', ['class A {', '  m() {}', '  // end', '  ;', '}']],
    ['python', ['class A:', '    def m(self): pass', '    # end', '    pass']],
    ['cpp', ['class A {', '  void m() {}', 'private:', '#ifdef X', '#endif', '// end', '};']],
    ['php', ['<?php', 'class A {', '  function m() {}', '  // end', '}']],
    ['ruby', ['class A', '  def m; end', '  private', '  # end', 'end']],
    ['kotlin', ['class A {', '  fun m() {}', '  // end', '}']],
    ['scala', ['class A {', '  def m() = 1', '  // end', '}']],
    ['swift', ['class A {', '  func m() {}', '  // end', '}']],
  ])('makes no members chunk from noise alone in %s', async (language, source) => {
    const found = await chunks(language, source, []);
    expect(found.filter((c) => c.startsWith('members:'))).toEqual([]);
  });
});

describe('nested types in interfaces', () => {
  it.each<[Language, string]>([
    ['csharp', 'string Key = "k";'],
    ['java', 'String KEY = "k";'],
  ])('become chunks of their own in %s', async (language, constant) => {
    const source = [
      'interface Shape {',
      '  double area();',
      '  class Unit {',
      '    void reset() {}',
      '  }',
      `  ${constant}`,
      '  default String describe() { return ""; }',
      '}',
    ];
    expect(await chunks(language, source, [2, 6, 7])).toEqual([
      'interface:Shape@1-2',
      'class:Shape.Unit@3-3',
      'method:Unit.reset@4-4',
      'members:Shape@6-7',
    ]);
  });

  it('treats a Java annotation type like an interface', async () => {
    const source = ['@interface Column {', '  String name();', '  enum Mode { A }', '}'];
    expect(await chunks('java', source, [2])).toEqual([
      'interface:Column@1-2',
      'enum:Column.Mode@3-3',
    ]);
  });
});

describe('TypeScript method decorators', () => {
  const method = async (...member: string[]) => {
    const source = ['class Users {', '  id = 1;', ...member, '}'];
    const lines = member.map((_, i) => i + 3);
    return chunks('typescript', source, [2, ...lines]);
  };

  it.each([
    ['one decorator', ["  @Get('/a')", '  find() {}']],
    ['several decorators', ['  @Auth()', '', "  @Get('/a')", '  find() {}']],
    ['a comment between', ["  @Get('/a')", '  // Finds one.', '  find() {}']],
    ['a comment above', ['  // Finds one.', "  @Get('/a')", '  find() {}']],
    [
      'comments between and above',
      ['  /** Doc. */', '  @Auth()', '  // why', '  @Log()', '  f() {}'],
    ],
    ['the same line', ["  @Get('/a') find() {}"]],
  ])('are part of the method chunk with %s', async (_title, member) => {
    const found = await method(...member);
    expect(found).toHaveLength(2);
    expect(found[0]).toBe('class:Users@1-2');
    expect(found[1]).toMatch(new RegExp(`@3-${member.length + 2}$`));
  });
});
