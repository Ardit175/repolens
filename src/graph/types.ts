import type { Language } from '../language.js';

export type EdgeKind = 'import' | 'call' | 'inherit' | 'partial';

/**
 * One reference found in a source file. Targets are matched by name only: repolens does not
 * resolve types or modules, so `target` is the identifier as written at the reference site.
 */
export interface GraphEdge {
  /** POSIX-style path of the file that contains the reference. */
  path: string;
  language: Language;
  kind: EdgeKind;
  /**
   * Imports: the imported name (`readFile`, or `*` for a whole-module import), also when the file
   * gives it another name.
   * Calls: the called function or method name, without the receiver (`foo` for `a.b.foo()`).
   * Inherits: the simple name of the base type (`Base` for `extends ns.Base<T>`), or the original
   * name when the file extends a renamed import (`A` for `import { A as B }` and `extends B`).
   * Partials: the full name of the C# partial type that the declaration is one part of, such as
   * `global::Shop.Order` (`` global::Shop.Order`1 `` for `Order<T>`), equal for all its parts.
   */
  target: string;
  /**
   * Imports: the module specifier as written, for example `./util.js` or `os.path`.
   * Inherits: the specifier of the renamed import that `target` came from, absent otherwise.
   */
  module?: string;
  /** Imports only: the name the file uses instead of `target` (`B` for `import { A as B }`). */
  alias?: string;
  /**
   * Calls: name of the symbol that contains the call, absent for top-level code.
   * Inherits: name of the type that extends or implements `target`, always set.
   * Partials: simple name of the declared type, always set.
   */
  from?: string;
  /** Name of the class or type that contains `from`, when there is one. */
  fromParent?: string;
  /** 1-based line of the reference. */
  line: number;
}

export interface EdgeQuery {
  kind?: EdgeKind;
  /** Exact match on `target`. */
  target?: string;
  /** Exact match on `from`, or on any of several names (an empty list matches nothing). */
  from?: string | readonly string[];
  /** Exact POSIX path of the containing file. */
  path?: string;
  /** Maximum number of edges to return. Defaults to 1000. */
  limit?: number;
}

export interface GraphStore {
  /** Creates the backing collection if needed. */
  ensure(): Promise<void>;
  /** Replaces every edge of `path` with `edges` and records `hash` as the file's edge-set hash. */
  replaceFile(path: string, hash: string, edges: GraphEdge[]): Promise<void>;
  deleteByPath(path: string): Promise<void>;
  /** Maps each path that has graph data to the edge-set hash stored by `replaceFile`. */
  listHashes(): Promise<Map<string, string>>;
  /** Looks edges up by exact field values, ordered by path then line. */
  findEdges(query: EdgeQuery): Promise<GraphEdge[]>;
}
