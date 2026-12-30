import type { Node } from 'web-tree-sitter';
import { EdgeCollector, type Scope } from './collector.js';
import type { GraphEdge } from './types.js';

const CLASS_LIKE = new Set([
  'class_declaration',
  'struct_declaration',
  'record_declaration',
  'record_struct_declaration',
]);
const OTHER_TYPES = new Set(['interface_declaration', 'enum_declaration']);
const NAMESPACES = new Set(['namespace_declaration', 'file_scoped_namespace_declaration']);
const METHODS = new Set(['method_declaration', 'constructor_declaration']);

/** The simple name of a callee or type: `Foo` in `Foo`, `a.Foo`, `a.Foo<T>` and `N.Foo`. */
function simpleName(node: Node | null): Node | undefined {
  switch (node?.type) {
    case 'identifier':
      return node;
    case 'generic_name':
      return node.namedChildren.find((n) => n?.type === 'identifier') ?? undefined;
    case 'member_access_expression':
    case 'member_binding_expression':
      return simpleName(node.childForFieldName('name'));
    // `N.Foo` has no name field and `a?.Foo` wraps the call target: the name comes last.
    case 'qualified_name':
    case 'alias_qualified_name':
    case 'conditional_access_expression':
      return simpleName(node.namedChildren[node.namedChildren.length - 1] ?? null);
    default:
      return undefined;
  }
}

function addUsing(node: Node, c: EdgeCollector): void {
  // The namespace is the last named child; for `using A = X.Y;` the alias comes before it.
  const target = node.namedChildren[node.namedChildren.length - 1];
  if (!target) return;
  const equals = node.namedChildren.find((n) => n?.type === 'name_equals');
  const name = equals && simpleName(target);
  if (name) c.addImport(name.text, target.text, node, equals.namedChildren[0]?.text);
  else c.addImport('*', target.text, node);
}

/** Records usings and calls in a subtree. */
function visit(node: Node, scope: Scope, c: EdgeCollector): void {
  if (node.type === 'using_directive') return addUsing(node, c);
  if (node.type === 'invocation_expression' || node.type === 'object_creation_expression') {
    const field = node.type === 'invocation_expression' ? 'function' : 'type';
    const name = simpleName(node.childForFieldName(field));
    if (name) c.addCall(name.text, name, scope);
  }
  for (const child of node.namedChildren) if (child) visit(child, scope, c);
}

function visitType(decl: Node, c: EdgeCollector, parent?: string): void {
  const name = decl.childForFieldName('name')?.text;
  const own: Scope = parent ? { from: name, fromParent: parent } : { from: name };
  if (!name || !CLASS_LIKE.has(decl.type)) return visit(decl, own, c);
  const body = decl.childForFieldName('body');
  for (const child of decl.namedChildren) {
    if (!child) continue;
    if (child.id !== body?.id) visit(child, own, c);
    else visitMembers(child, name, own, c);
  }
}

function visitMembers(body: Node, typeName: string, own: Scope, c: EdgeCollector): void {
  for (const member of body.namedChildren) {
    if (!member) continue;
    if (CLASS_LIKE.has(member.type) || OTHER_TYPES.has(member.type)) {
      visitType(member, c, typeName);
      continue;
    }
    const methodName = METHODS.has(member.type)
      ? member.childForFieldName('name')?.text
      : undefined;
    visit(member, methodName ? { from: methodName, fromParent: typeName } : own, c);
  }
}

function collect(container: Node, c: EdgeCollector): void {
  for (const node of container.namedChildren) {
    if (!node) continue;
    if (CLASS_LIKE.has(node.type) || OTHER_TYPES.has(node.type)) visitType(node, c);
    else if (NAMESPACES.has(node.type)) {
      // Visit the namespace's own children (e.g. its name) at top level, then its body.
      collect(node.childForFieldName('body') ?? node, c);
    } else visit(node, {}, c);
  }
}

/** A type's name with its number of type parameters: `Order` and `Order<T>` are different types. */
function nameWithArity(decl: Node, name: string): string {
  const parameters = decl.childForFieldName('type_parameters');
  const arity = parameters?.namedChildren.filter((n) => n?.type === 'type_parameter').length ?? 0;
  return arity === 0 ? name : `${name}\`${arity}`;
}

/**
 * Records every `partial` type under its full name. Parts sit in files that do not import each
 * other, and only the namespace tells them from another type with the same simple name.
 */
function collectPartials(container: Node, prefix: string, c: EdgeCollector, parent?: string): void {
  for (const node of container.namedChildren) {
    const nameNode = node?.childForFieldName('name');
    if (!node || !nameNode) continue;
    const name = nameNode.text.replace(/\s+/g, '');
    const body = node.childForFieldName('body');
    if (NAMESPACES.has(node.type)) {
      collectPartials(body ?? node, `${prefix}${name}.`, c);
    } else if (CLASS_LIKE.has(node.type) || OTHER_TYPES.has(node.type)) {
      const fullName = prefix + nameWithArity(node, name);
      if (node.namedChildren.some((n) => n?.type === 'modifier' && n.text === 'partial')) {
        const scope = parent === undefined ? { from: name } : { from: name, fromParent: parent };
        c.addPartial(fullName, nameNode, scope);
      }
      if (body) collectPartials(body, `${fullName}.`, c, name);
    }
  }
}

/** Finds usings, calls and partial types in a C# file, inside namespaces or not. */
export function extractCSharpEdges(root: Node, path: string): GraphEdge[] {
  const collector = new EdgeCollector(path, 'csharp');
  collect(root, collector);
  collectPartials(root, 'global::', collector);
  return collector.result();
}
