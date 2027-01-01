import type { Node } from 'web-tree-sitter';
import { laterMembers, type RowSpan } from './members.js';
import type { RawSymbol, SymbolKind } from './types.js';

const DECLARATIONS: Record<string, SymbolKind> = {
  function_declaration: 'function',
  generator_function_declaration: 'function',
  class_declaration: 'class',
  abstract_class_declaration: 'class',
  interface_declaration: 'interface',
  type_alias_declaration: 'type',
  enum_declaration: 'enum',
};

const FUNCTION_VALUES = new Set(['arrow_function', 'function_expression', 'function']);

/** Start row of a node, extended upwards over comments that sit directly above it. */
function startRowWithComments(node: Node): number {
  let row = node.startPosition.row;
  let prev = node.previousSibling;
  while (prev && prev.type === 'comment' && prev.endPosition.row >= row - 1) {
    row = prev.startPosition.row;
    prev = prev.previousSibling;
  }
  return row;
}

function nameOf(node: Node): string | undefined {
  return node.childForFieldName('name')?.text;
}

/**
 * Start row of a method, with its comments and decorators. In TypeScript a decorator is a sibling
 * before the method, not a part of it.
 */
function methodStartRow(method: Node): number {
  let first = method;
  let prev = method.previousNamedSibling;
  while (prev && (prev.type === 'decorator' || prev.type === 'comment')) {
    if (prev.type === 'decorator') first = prev;
    prev = prev.previousNamedSibling;
  }
  return startRowWithComments(first);
}

/** The methods of a class, and the rows of its other members. */
function classMembers(cls: Node, className: string): { methods: RawSymbol[]; others: RowSpan[] } {
  const methods: RawSymbol[] = [];
  const others: RowSpan[] = [];
  for (const member of cls.childForFieldName('body')?.namedChildren ?? []) {
    if (!member || member.type === 'comment' || member.type === 'decorator') continue;
    const endRow = member.endPosition.row;
    if (member.type !== 'method_definition' && member.type !== 'abstract_method_signature') {
      others.push({ startRow: startRowWithComments(member), endRow });
      continue;
    }
    const name = nameOf(member);
    if (!name) continue;
    methods.push({
      name,
      kind: 'method',
      parent: className,
      startRow: methodStartRow(member),
      endRow,
    });
  }
  return { methods, others };
}

function symbolsOfDeclaration(decl: Node, outer: Node): RawSymbol[] {
  const startRow = startRowWithComments(outer);
  const endRow = outer.endPosition.row;
  const kind = DECLARATIONS[decl.type];
  if (kind) {
    const name = nameOf(decl);
    if (!name) return [];
    if (kind !== 'class') return [{ name, kind, startRow, endRow }];
    const { methods, others } = classMembers(decl, name);
    // The class chunk stops where the first method starts, so methods are not embedded twice.
    // What the class declares after that point goes into `members` chunks.
    const firstMethod = methods[0];
    const classEnd = firstMethod ? Math.max(startRow, firstMethod.startRow - 1) : endRow;
    const type = { name, kind, startRow, endRow: classEnd };
    return [type, ...methods, ...laterMembers(type, methods, others)];
  }
  if (decl.type === 'lexical_declaration' || decl.type === 'variable_declaration') {
    const out: RawSymbol[] = [];
    for (const declarator of decl.namedChildren) {
      if (declarator?.type !== 'variable_declarator') continue;
      const value = declarator.childForFieldName('value');
      const name = nameOf(declarator);
      if (!value || !name || !FUNCTION_VALUES.has(value.type)) continue;
      out.push({ name, kind: 'function', startRow, endRow });
    }
    return out;
  }
  return [];
}

/** Finds top-level functions, classes (with their methods), interfaces, types and enums. */
export function extractTypeScriptSymbols(root: Node): RawSymbol[] {
  const symbols: RawSymbol[] = [];
  for (const node of root.namedChildren) {
    if (!node) continue;
    if (node.type === 'export_statement') {
      const decl = node.childForFieldName('declaration');
      if (decl) symbols.push(...symbolsOfDeclaration(decl, node));
    } else {
      symbols.push(...symbolsOfDeclaration(node, node));
    }
  }
  return symbols;
}
