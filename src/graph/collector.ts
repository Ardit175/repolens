import type { Node } from 'web-tree-sitter';
import { detectLanguage, type Language } from '../language.js';
import type { EdgeKind, GraphEdge } from './types.js';

/** The chunk-level symbol that contains a node. Both fields are absent for top-level code. */
export interface Scope {
  from?: string;
  fromParent?: string;
}

/** Gathers edges for one file, then deduplicates them and orders them by line. */
export class EdgeCollector {
  private readonly edges: GraphEdge[] = [];
  private readonly seen = new Set<string>();
  private readonly language: Language;

  /** `fallback` is used when the path's extension does not identify the language. */
  constructor(
    private readonly path: string,
    fallback: Language,
  ) {
    this.language = detectLanguage(path) ?? fallback;
  }

  /** `alias` is the name the file gives `target`, when it renames it. */
  addImport(target: string, module: string, at: Node, alias?: string): void {
    this.add('import', target, at, { module, ...(alias !== target && { alias }) });
  }

  addCall(target: string, at: Node, scope: Scope): void {
    this.add('call', target, at, scope);
  }

  /** `scope.from` is the type that extends or implements `target`. */
  addInherit(target: string, at: Node, scope: Scope & { from: string; module?: string }): void {
    this.add('inherit', target, at, scope);
  }

  /** `target` is the full name shared by all parts of a type, `scope.from` its simple name. */
  addPartial(target: string, at: Node, scope: Scope & { from: string }): void {
    this.add('partial', target, at, scope);
  }

  private add(
    kind: EdgeKind,
    target: string,
    at: Node,
    extra: { module?: string; alias?: string | undefined } & Scope,
  ): void {
    const edge: GraphEdge = {
      path: this.path,
      language: this.language,
      kind,
      target,
      ...(extra.module !== undefined && { module: extra.module }),
      ...(extra.alias !== undefined && { alias: extra.alias }),
      ...(extra.from !== undefined && { from: extra.from }),
      ...(extra.fromParent !== undefined && { fromParent: extra.fromParent }),
      line: at.startPosition.row + 1,
    };
    const { from, fromParent, line, module, alias } = edge;
    const key = [kind, target, from, fromParent, line, module, alias].join('\0');
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.edges.push(edge);
  }

  result(): GraphEdge[] {
    // Array.prototype.sort is stable, so edges on one line keep their source order.
    return [...this.edges].sort((a, b) => a.line - b.line);
  }
}
