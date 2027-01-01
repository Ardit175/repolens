import type { Node } from 'web-tree-sitter';
import { laterMembers, type RowSpan } from './members.js';
import type { RawSymbol } from './types.js';

/** Start row of a node, extended upwards over `#` comments that sit directly above it. */
function startRowWithComments(node: Node): number {
  let row = node.startPosition.row;
  let prev = node.previousSibling;
  while (prev && prev.type === 'comment' && prev.endPosition.row >= row - 1) {
    row = prev.startPosition.row;
    prev = prev.previousSibling;
  }
  return row;
}

/** Returns the definition inside a node, unwrapping `@decorator` lines. */
function definitionOf(node: Node): Node | undefined {
  if (node.type === 'decorated_definition')
    return node.childForFieldName('definition') ?? undefined;
  return node;
}

/** The methods of a class, and the rows of its other statements. */
function classMembers(cls: Node, className: string): { methods: RawSymbol[]; others: RowSpan[] } {
  const methods: RawSymbol[] = [];
  const others: RowSpan[] = [];
  for (const member of cls.childForFieldName('body')?.namedChildren ?? []) {
    if (!member || member.type === 'comment' || member.type === 'pass_statement') continue;
    const def = definitionOf(member);
    if (def?.type !== 'function_definition') {
      others.push({ startRow: startRowWithComments(member), endRow: member.endPosition.row });
      continue;
    }
    const name = def.childForFieldName('name')?.text;
    if (!name) continue;
    methods.push({
      name,
      kind: 'method',
      parent: className,
      // `member` is the decorated_definition when decorators are present, so they are included.
      startRow: startRowWithComments(member),
      endRow: member.endPosition.row,
    });
  }
  return { methods, others };
}

/** Finds top-level functions and classes (with their direct methods), decorators included. */
export function extractPythonSymbols(root: Node): RawSymbol[] {
  const symbols: RawSymbol[] = [];
  for (const node of root.namedChildren) {
    if (!node) continue;
    const def = definitionOf(node);
    if (!def) continue;
    const name = def.childForFieldName('name')?.text;
    if (!name) continue;
    const startRow = startRowWithComments(node);
    const endRow = node.endPosition.row;
    if (def.type === 'function_definition') {
      symbols.push({ name, kind: 'function', startRow, endRow });
    } else if (def.type === 'class_definition') {
      const { methods, others } = classMembers(def, name);
      // The class chunk stops where the first method starts, so methods are not embedded twice.
      // What the class declares after that point goes into `members` chunks.
      const firstMethod = methods[0];
      const classEnd = firstMethod ? Math.max(startRow, firstMethod.startRow - 1) : endRow;
      const type: RawSymbol = { name, kind: 'class', startRow, endRow: classEnd };
      symbols.push(type, ...methods, ...laterMembers(type, methods, others));
    }
  }
  return symbols;
}
