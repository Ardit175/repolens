import type { Node } from 'web-tree-sitter';
import type { Language } from '../language.js';
import { extractCSymbols } from './c.js';
import { extractCppSymbols } from './cpp.js';
import { makeChunk } from './chunk.js';
import { extractCSharpSymbols } from './csharp.js';
import { fallbackChunks } from './fallback.js';
import { extractGoSymbols } from './go.js';
import { extractJavaSymbols } from './java.js';
import { extractKotlinSymbols } from './kotlin.js';
import { parse, type Grammar } from './parser.js';
import { extractPhpSymbols } from './php.js';
import { extractPythonSymbols } from './python.js';
import { extractRubySymbols } from './ruby.js';
import { extractRustSymbols } from './rust.js';
import { extractScalaSymbols } from './scala.js';
import { extractSwiftSymbols } from './swift.js';
import type { Chunk, RawSymbol } from './types.js';
import { extractTypeScriptSymbols } from './typescript.js';

export type { Chunk, SymbolKind } from './types.js';

interface Adapter {
  grammar: Grammar;
  extract: (root: Node) => RawSymbol[];
}

const ADAPTERS: Partial<Record<Language, Adapter>> = {
  typescript: { grammar: 'typescript', extract: extractTypeScriptSymbols },
  tsx: { grammar: 'tsx', extract: extractTypeScriptSymbols },
  javascript: { grammar: 'javascript', extract: extractTypeScriptSymbols },
  jsx: { grammar: 'javascript', extract: extractTypeScriptSymbols },
  csharp: { grammar: 'c_sharp', extract: extractCSharpSymbols },
  java: { grammar: 'java', extract: extractJavaSymbols },
  go: { grammar: 'go', extract: extractGoSymbols },
  python: { grammar: 'python', extract: extractPythonSymbols },
  rust: { grammar: 'rust', extract: extractRustSymbols },
  ruby: { grammar: 'ruby', extract: extractRubySymbols },
  php: { grammar: 'php', extract: extractPhpSymbols },
  kotlin: { grammar: 'kotlin', extract: extractKotlinSymbols },
  scala: { grammar: 'scala', extract: extractScalaSymbols },
  swift: { grammar: 'swift', extract: extractSwiftSymbols },
  c: { grammar: 'c', extract: extractCSymbols },
  cpp: { grammar: 'cpp', extract: extractCppSymbols },
};

/** Numbers the symbols that share their exact lines, so each one keeps an id of its own. */
function numberSharedLines(chunks: Chunk[]): Chunk[] {
  const counts = new Map<string, number>();
  return chunks.map((chunk) => {
    const lines = `${chunk.startLine}-${chunk.endLine}`;
    const ordinal = counts.get(lines) ?? 0;
    counts.set(lines, ordinal + 1);
    return ordinal === 0 ? chunk : { ...chunk, ordinal };
  });
}

/**
 * Splits a source file into symbol-level chunks. Files in languages without an adapter,
 * and files where no symbol is found, fall back to fixed windows of lines.
 */
export async function chunkFile(
  filePath: string,
  language: Language | undefined,
  source: string,
): Promise<Chunk[]> {
  const adapter = language ? ADAPTERS[language] : undefined;
  if (!adapter) return fallbackChunks(filePath, language, source);

  const tree = await parse(adapter.grammar, source);
  try {
    const lines = source.split(/\r?\n/);
    const chunks = adapter.extract(tree.rootNode).map((symbol) =>
      makeChunk({
        filePath,
        language,
        name: symbol.name,
        kind: symbol.kind,
        parent: symbol.parent,
        startRow: symbol.startRow,
        endRow: symbol.endRow,
        content: lines.slice(symbol.startRow, symbol.endRow + 1).join('\n'),
      }),
    );
    return chunks.length > 0
      ? numberSharedLines(chunks)
      : fallbackChunks(filePath, language, source);
  } finally {
    tree.delete();
  }
}
