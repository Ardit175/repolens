import { createHash } from 'node:crypto';
import type { Node } from 'web-tree-sitter';
import { parse, type Grammar } from '../chunker/parser.js';
import type { Language } from '../language.js';
import { extractCEdges } from './c.js';
import { extractCppEdges } from './cpp.js';
import { extractCSharpEdges } from './csharp.js';
import { extractGoEdges } from './go.js';
import { extractInheritance } from './inherit.js';
import { extractJavaEdges } from './java.js';
import { extractKotlinEdges } from './kotlin.js';
import { extractPhpEdges } from './php.js';
import { extractPythonEdges } from './python.js';
import { findRenames } from './renames.js';
import { extractRubyEdges } from './ruby.js';
import { extractRustEdges } from './rust.js';
import { extractScalaEdges } from './scala.js';
import { extractSwiftEdges } from './swift.js';
import { extractTypeScriptEdges } from './typescript.js';
import type { GraphEdge } from './types.js';

export type { EdgeKind, EdgeQuery, GraphEdge, GraphStore } from './types.js';

interface Adapter {
  grammar: Grammar;
  extract: (root: Node, path: string) => GraphEdge[];
}

const ADAPTERS: Partial<Record<Language, Adapter>> = {
  typescript: { grammar: 'typescript', extract: extractTypeScriptEdges },
  tsx: { grammar: 'tsx', extract: extractTypeScriptEdges },
  javascript: { grammar: 'javascript', extract: extractTypeScriptEdges },
  jsx: { grammar: 'javascript', extract: extractTypeScriptEdges },
  csharp: { grammar: 'c_sharp', extract: extractCSharpEdges },
  java: { grammar: 'java', extract: extractJavaEdges },
  python: { grammar: 'python', extract: extractPythonEdges },
  go: { grammar: 'go', extract: extractGoEdges },
  rust: { grammar: 'rust', extract: extractRustEdges },
  ruby: { grammar: 'ruby', extract: extractRubyEdges },
  php: { grammar: 'php', extract: extractPhpEdges },
  kotlin: { grammar: 'kotlin', extract: extractKotlinEdges },
  scala: { grammar: 'scala', extract: extractScalaEdges },
  swift: { grammar: 'swift', extract: extractSwiftEdges },
  c: { grammar: 'c', extract: extractCEdges },
  cpp: { grammar: 'cpp', extract: extractCppEdges },
};

/** Extracts imports, calls and inheritance from a source file. Unsupported languages have no edges. */
export async function extractGraph(
  path: string,
  language: Language | undefined,
  source: string,
): Promise<GraphEdge[]> {
  const adapter = language ? ADAPTERS[language] : undefined;
  if (!language || !adapter) return [];
  const tree = await parse(adapter.grammar, source);
  try {
    // The adapters share one grammar across several languages, so the caller's language wins.
    const references = adapter.extract(tree.rootNode, path);
    const edges = [
      ...references,
      ...extractInheritance(tree.rootNode, path, language, findRenames(references)),
    ];
    // The sort is stable, so the edges of each kind keep their order within a line.
    return edges.map((edge) => ({ ...edge, language })).sort((a, b) => a.line - b.line);
  } finally {
    tree.delete();
  }
}

/** Stable fingerprint of an edge set, used to skip unchanged files when syncing the graph. */
export function edgesHash(edges: GraphEdge[]): string {
  const stable = edges.map((e) => [
    e.path,
    e.language,
    e.kind,
    e.target,
    e.module ?? null,
    e.from ?? null,
    e.fromParent ?? null,
    e.line,
    // Only when present, so files without renamed imports keep the hash of older versions.
    ...(e.alias === undefined ? [] : [e.alias]),
  ]);
  return createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}
