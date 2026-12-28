import type { Node } from 'web-tree-sitter';
import type { Language } from '../language.js';
import { EdgeCollector } from './collector.js';
import type { FindRename } from './renames.js';
import type { GraphEdge } from './types.js';

/** One base type named by a declaration: its simple name and the node that gives its line. */
interface Base {
  target: string;
  at: Node;
}

/** How to read one kind of type declaration. */
interface Declaration {
  /** The name the chunker gives this type, absent for anonymous types. */
  name: (node: Node) => string | undefined;
  bases: (node: Node) => Base[];
}

/** Declarations of one language, by node type. */
type Table = Record<string, Declaration>;

function named(node: Node | null | undefined): Node[] {
  return (node?.namedChildren ?? []).filter((child): child is Node => child !== null);
}

function childrenOfType(node: Node | null | undefined, ...types: string[]): Node[] {
  return named(node).filter((child) => types.includes(child.type));
}

function base(at: Node | null | undefined): Base[] {
  return at ? [{ target: at.text, at }] : [];
}

const fieldName = (node: Node): string | undefined => node.childForFieldName('name')?.text;

const childName =
  (type: string) =>
  (node: Node): string | undefined =>
    childrenOfType(node, type)[0]?.text;

// TypeScript, TSX, JavaScript, JSX

/** A class expression assigned to a variable is known by the variable's name. */
function scriptClassName(node: Node): string | undefined {
  const parent = node.parent;
  if (parent?.type === 'variable_declarator') return fieldName(parent);
  return fieldName(node);
}

/** The base named by a type or by the expression after `extends`. Calls such as mixins give none. */
function scriptBase(node: Node): Base[] {
  switch (node.type) {
    case 'identifier':
    case 'type_identifier':
      return base(node);
    case 'member_expression':
      return base(node.childForFieldName('property'));
    case 'nested_type_identifier':
    case 'generic_type':
      return scriptBase(node.childForFieldName('name') ?? node);
    default:
      return [];
  }
}

/** The TypeScript grammar wraps bases in clauses, the JavaScript one puts them in the heritage. */
function scriptClassBases(node: Node): Base[] {
  return childrenOfType(node, 'class_heritage')
    .flatMap(named)
    .flatMap((part) => {
      if (part.type === 'extends_clause') {
        const value = part.childForFieldName('value');
        return value ? scriptBase(value) : [];
      }
      if (part.type === 'implements_clause') return named(part).flatMap(scriptBase);
      return scriptBase(part);
    });
}

const scriptClass: Declaration = { name: scriptClassName, bases: scriptClassBases };

const SCRIPT: Table = {
  class_declaration: scriptClass,
  abstract_class_declaration: scriptClass,
  class: scriptClass,
  interface_declaration: {
    name: fieldName,
    bases: (node) => childrenOfType(node, 'extends_type_clause').flatMap(named).flatMap(scriptBase),
  },
};

// Python

function pythonBase(node: Node): Base[] {
  switch (node.type) {
    case 'identifier':
      return node.text === 'object' ? [] : base(node);
    case 'attribute':
      return base(node.childForFieldName('attribute'));
    case 'subscript': {
      const value = node.childForFieldName('value');
      return value ? pythonBase(value) : [];
    }
    default:
      return [];
  }
}

const PYTHON: Table = {
  class_definition: {
    name: fieldName,
    bases: (node) => named(node.childForFieldName('superclasses')).flatMap(pythonBase),
  },
};

// C#

function csharpBase(node: Node): Base[] {
  switch (node.type) {
    case 'identifier':
      return base(node);
    case 'qualified_name':
    case 'alias_qualified_name': {
      const last = named(node).at(-1);
      return last ? csharpBase(last) : [];
    }
    case 'generic_name':
    case 'primary_constructor_base_type': {
      const first = named(node)[0];
      return first ? csharpBase(first) : [];
    }
    default:
      return [];
  }
}

const csharpType: Declaration = {
  name: fieldName,
  bases: (node) => childrenOfType(node, 'base_list').flatMap(named).flatMap(csharpBase),
};

// `enum_declaration` is left out: the type after its colon is the underlying type, not a base.
const CSHARP: Table = {
  class_declaration: csharpType,
  struct_declaration: csharpType,
  record_declaration: csharpType,
  record_struct_declaration: csharpType,
  interface_declaration: csharpType,
};

// Java

function javaBase(node: Node): Base[] {
  switch (node.type) {
    case 'type_identifier':
      return base(node);
    case 'generic_type': {
      const first = named(node)[0];
      return first ? javaBase(first) : [];
    }
    case 'scoped_type_identifier':
    case 'annotated_type': {
      const last = named(node).at(-1);
      return last ? javaBase(last) : [];
    }
    default:
      return [];
  }
}

const javaType: Declaration = {
  name: fieldName,
  bases: (node) =>
    childrenOfType(node, 'superclass', 'super_interfaces', 'extends_interfaces')
      .flatMap(named)
      .flatMap((part) => (part.type === 'type_list' ? named(part) : [part]))
      .flatMap(javaBase),
};

const JAVA: Table = {
  class_declaration: javaType,
  interface_declaration: javaType,
  record_declaration: javaType,
  enum_declaration: javaType,
};

// Kotlin

/** A delegation specifier is `Iface`, `Base(args)` or `Iface by value`. */
function kotlinBase(specifier: Node): Base[] {
  let type = named(specifier)[0];
  if (type?.type === 'constructor_invocation' || type?.type === 'explicit_delegation') {
    type = named(type)[0];
  }
  return base(childrenOfType(type, 'type_identifier').at(-1));
}

function kotlinBases(node: Node): Base[] {
  return childrenOfType(node, 'delegation_specifier').flatMap(kotlinBase);
}

const kotlinType: Declaration = { name: childName('type_identifier'), bases: kotlinBases };

const KOTLIN: Table = {
  class_declaration: kotlinType,
  object_declaration: kotlinType,
  companion_object: {
    name: (node) => childName('type_identifier')(node) ?? 'Companion',
    bases: kotlinBases,
  },
};

// Scala

const SCALA_GAP = /(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/y;
const SCALA_NAME = /(?:[\p{L}_$][\p{L}\p{N}_$]*\s*\.\s*)*([\p{L}_$][\p{L}\p{N}_$]*)/uy;
const SCALA_NEXT = /with\b|,/y;

function matchAt(pattern: RegExp, text: string, index: number): RegExpExecArray | null {
  pattern.lastIndex = index;
  return pattern.exec(text);
}

function skipGap(text: string, index: number): number {
  return index + (matchAt(SCALA_GAP, text, index)?.[0].length ?? 0);
}

/** Index after the `[...]` or `(...)` groups starting at `index`, ignoring brackets in strings. */
function skipGroups(text: string, index: number): number {
  let i = skipGap(text, index);
  while (text[i] === '(' || text[i] === '[') {
    let depth = 0;
    do {
      const char = text[i];
      if (char === '(' || char === '[') depth += 1;
      else if (char === ')' || char === ']') depth -= 1;
      else if (char === '"') {
        i += 1;
        while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
      }
      i += 1;
    } while (depth > 0 && i < text.length);
    i = skipGap(text, i);
  }
  return i;
}

/**
 * The Scala grammar cannot parse `extends A(x) with B`: everything after the arguments lands in
 * error nodes that also flatten type arguments. The clause is therefore read from the source text,
 * starting at the `extends` keyword the grammar does find.
 */
function scalaBases(node: Node): Base[] {
  const clause = [node, ...childrenOfType(node, 'ERROR')]
    .flatMap((parent) => childrenOfType(parent, 'extends_clause'))
    .at(0);
  if (!clause) return [];
  const root = clause.tree.rootNode;
  const text = root.text;
  const bases: Base[] = [];
  let index = clause.startIndex - root.startIndex + 'extends'.length;
  for (;;) {
    const start = skipGap(text, index);
    const match = matchAt(SCALA_NAME, text, start);
    const target = match?.[1];
    if (!match || !target) return bases;
    const end = start + match[0].length;
    const at = root.descendantForIndex(root.startIndex + end - target.length);
    if (at) bases.push({ target, at });
    index = skipGroups(text, end);
    const next = matchAt(SCALA_NEXT, text, index);
    if (!next) return bases;
    index += next[0].length;
  }
}

const scalaType: Declaration = { name: childName('identifier'), bases: scalaBases };

const SCALA: Table = {
  class_definition: scalaType,
  trait_definition: scalaType,
  object_definition: scalaType,
  package_object: scalaType,
};

// Swift

/** Raw value types an enum can declare, which look exactly like protocols in the syntax. */
const SWIFT_RAW_TYPES = new Set([
  'String',
  'Character',
  'Int',
  'Int8',
  'Int16',
  'Int32',
  'Int64',
  'UInt',
  'UInt8',
  'UInt16',
  'UInt32',
  'UInt64',
  'Double',
  'Float',
]);

/** The declared name, or for an extension the name of the extended type. */
function swiftName(node: Node): string | undefined {
  const direct = childrenOfType(node, 'type_identifier')[0];
  if (direct) return direct.text;
  const extended = childrenOfType(node, 'user_type')[0];
  const parts = childrenOfType(extended, 'type_identifier');
  return parts.length > 0 ? parts.map((part) => part.text).join('.') : undefined;
}

function swiftBases(node: Node): Base[] {
  const bases = childrenOfType(node, 'inheritance_specifier')
    .flatMap((specifier) => childrenOfType(specifier, 'user_type'))
    .flatMap((type) => base(childrenOfType(type, 'type_identifier').at(-1)));
  const isEnum = node.children.some((child) => child?.type === 'enum');
  return isEnum ? bases.filter((b) => !SWIFT_RAW_TYPES.has(b.target)) : bases;
}

const swiftType: Declaration = { name: swiftName, bases: swiftBases };

const SWIFT: Table = {
  class_declaration: swiftType,
  protocol_declaration: swiftType,
};

// PHP

/** `\N\Base` and `Base` both give `Base`. */
function phpBase(node: Node): Base[] {
  if (node.type === 'name') return base(node);
  if (node.type === 'qualified_name') return base(childrenOfType(node, 'name').at(-1));
  return [];
}

/** Bases from the `extends` and `implements` clauses, and the traits used in the body. */
function phpBases(node: Node): Base[] {
  const clauses = childrenOfType(node, 'base_clause', 'class_interface_clause');
  const uses = childrenOfType(node.childForFieldName('body'), 'use_declaration');
  return [...clauses, ...uses].flatMap(named).flatMap(phpBase);
}

const phpType: Declaration = { name: fieldName, bases: phpBases };

const PHP: Table = {
  class_declaration: phpType,
  interface_declaration: phpType,
  trait_declaration: phpType,
  enum_declaration: phpType,
};

// Ruby

const RUBY_MIXINS = new Set(['include', 'prepend', 'extend']);

/** A constant or the last segment of `A::B`. Anything computed, `self` included, gives none. */
function rubyBase(node: Node): Base[] {
  if (node.type === 'constant') return base(node);
  if (node.type === 'scope_resolution') return base(node.childForFieldName('name'));
  return [];
}

/** Modules mixed in by bare `include`, `prepend` and `extend` calls directly in the body. */
function rubyMixins(node: Node): Base[] {
  return childrenOfType(node.childForFieldName('body'), 'call')
    .filter(
      (call) =>
        !call.childForFieldName('receiver') &&
        RUBY_MIXINS.has(call.childForFieldName('method')?.text ?? ''),
    )
    .flatMap((call) => named(call.childForFieldName('arguments')))
    .flatMap(rubyBase);
}

/** Name of a class or module: the last segment of `A::B`. */
function rubyName(node: Node): string | undefined {
  const name = node.childForFieldName('name');
  return name ? rubyBase(name)[0]?.target : undefined;
}

const RUBY: Table = {
  class: {
    name: rubyName,
    bases: (node) => [
      ...named(node.childForFieldName('superclass')).flatMap(rubyBase),
      ...rubyMixins(node),
    ],
  },
  module: { name: rubyName, bases: rubyMixins },
};

// Rust

/** The simple name of a type or trait path, without generic arguments. */
function rustBase(node: Node): Base[] {
  switch (node.type) {
    case 'type_identifier':
      return base(node);
    case 'scoped_type_identifier':
      return base(node.childForFieldName('name'));
    case 'generic_type':
    case 'higher_ranked_trait_bound': {
      const type = node.childForFieldName('type');
      return type ? rustBase(type) : [];
    }
    case 'function_type': {
      const trait = node.childForFieldName('trait');
      return trait ? rustBase(trait) : [];
    }
    default:
      return [];
  }
}

/** `impl !Send for X` states that X does not implement the trait. */
function isNegativeImpl(impl: Node): boolean {
  return impl.children.some((child) => child?.text === '!');
}

const RUST: Table = {
  impl_item: {
    name: (node) => {
      const type = node.childForFieldName('type');
      return type ? rustBase(type)[0]?.target : undefined;
    },
    bases: (node) => {
      const trait = node.childForFieldName('trait');
      return trait && !isNegativeImpl(node) ? rustBase(trait) : [];
    },
  },
  trait_item: {
    name: fieldName,
    // Lifetimes and `?Sized` fall through `rustBase` to nothing.
    bases: (node) => named(node.childForFieldName('bounds')).flatMap(rustBase),
  },
  struct_item: { name: fieldName, bases: () => [] },
  enum_item: { name: fieldName, bases: () => [] },
};

// C++

function cppBase(node: Node): Base[] {
  switch (node.type) {
    case 'type_identifier':
      return base(node);
    case 'template_type':
    case 'qualified_identifier': {
      const name = node.childForFieldName('name');
      return name ? cppBase(name) : [];
    }
    case 'dependent_name':
      return named(node).flatMap(cppBase);
    default:
      return [];
  }
}

const cppType: Declaration = {
  name: fieldName,
  bases: (node) => childrenOfType(node, 'base_class_clause').flatMap(named).flatMap(cppBase),
};

const CPP: Table = {
  class_specifier: cppType,
  struct_specifier: cppType,
};

// C and Go have no inheritance, so they have no table.
const TABLES: Partial<Record<Language, Table>> = {
  typescript: SCRIPT,
  tsx: SCRIPT,
  javascript: SCRIPT,
  jsx: SCRIPT,
  python: PYTHON,
  csharp: CSHARP,
  java: JAVA,
  kotlin: KOTLIN,
  scala: SCALA,
  swift: SWIFT,
  php: PHP,
  ruby: RUBY,
  rust: RUST,
  cpp: CPP,
};

/** Whether a name is the tail of a path such as `ns.Base`, `a::Base` or `\N\Base`. */
function isQualified(at: Node): boolean {
  const before = at.tree.rootNode.text.slice(0, at.startIndex - at.tree.rootNode.startIndex);
  return /(?:(?:\.|::)\s*|\\)$/.test(before);
}

/** The original name and module of a base written under the alias of a renamed import. */
function originalBase({ target, at }: Base, findRename: FindRename) {
  const renamed = findRename(target, at.startPosition.row + 1);
  if (renamed?.module === undefined || isQualified(at)) return { target };
  return { target: renamed.target, module: renamed.module };
}

interface Context {
  table: Table;
  findRename: FindRename;
  collector: EdgeCollector;
}

function visit(node: Node, enclosing: string | undefined, context: Context): void {
  const { table, findRename, collector } = context;
  const declaration = table[node.type];
  const name = declaration?.name(node);
  if (declaration && name) {
    for (const found of declaration.bases(node)) {
      const { target, ...origin } = originalBase(found, findRename);
      const scope = { from: name, ...(enclosing && { fromParent: enclosing }) };
      collector.addInherit(target, found.at, { ...scope, ...origin });
    }
  }
  for (const child of named(node)) visit(child, name ?? enclosing, context);
}

/**
 * Finds the types each type in a file extends, implements or mixes in. A base written under the
 * alias of a renamed import is recorded under its original name.
 */
export function extractInheritance(
  root: Node,
  path: string,
  language: Language,
  findRename: FindRename,
): GraphEdge[] {
  const table = TABLES[language];
  if (!table) return [];
  const collector = new EdgeCollector(path, language);
  visit(root, undefined, { table, findRename, collector });
  return collector.result();
}
