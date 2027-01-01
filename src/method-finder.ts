import type { Chunk, SymbolKind } from './chunker/types.js';
import type { FileLinks } from './map/links.js';
import { isSymbol, membersOfType } from './members.js';
import type { VectorStore } from './store/types.js';
import type { TypeIndex, TypeRef } from './type-index.js';

/** Where one method is written. `declared` marks a declaration found in the type's own code. */
export interface MethodSite {
  path: string;
  startLine: number;
  endLine: number;
  declared: boolean;
}

/** Finds where a type writes a method; several places for overloads, none when it has no own one. */
export type FindMethod = (type: TypeRef, method: string) => Promise<MethodSite[]>;

const FIND_LIMIT = 10_000;
const METHOD_KINDS: ReadonlySet<SymbolKind> = new Set(['method', 'function']);

export function siteKey(site: MethodSite): string {
  return `${site.path}:${site.startLine}`;
}

/** A line of code without its comment; empty for a line that is only a comment. */
function withoutComment(line: string): string {
  return /^\s*(\/\/|\/\*|\*|#)/.test(line) ? '' : line.split('//')[0]!;
}

/**
 * The line of a type's code that declares `method`, as an offset into the code. Several languages
 * keep interface and abstract declarations inside the type's chunk instead of chunking them.
 */
function declarationLine(
  content: string,
  method: string,
  isDeclaration = declares,
): number | undefined {
  const escaped = method.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  const word = '[\\p{L}\\p{N}_$]';
  const name = new RegExp(`(?<!${word})${escaped}(?!${word})`, 'gu');
  const lines = content.split('\n').map(withoutComment);
  const index = lines.findIndex((code, i) => {
    // The value of a declaration that a formatter moved to its own line.
    if (/=>?\s*$/.test(lines[i - 1] ?? '')) return false;
    return [...code.matchAll(name)].some((match) =>
      isDeclaration(code.slice(0, match.index), code.slice(match.index + method.length)),
    );
  });
  return index === -1 ? undefined : index;
}

/** Tells a declaration from a use by what surrounds the name on its line. */
function declares(before: string, after: string): boolean {
  // `this.area()` is a call, and a name inside parentheses is a parameter or an argument.
  if (/(\.|->|::)$/.test(before)) return false;
  if (before.split('(').length > before.split(')').length) return false;
  if (/\b(def|fun|fn|func)\s+$/.test(before)) return true;
  return !isValue(before) && /^\s*[(<:?!=]/.test(after);
}

/** `declares`, but not for a property: `area(): number` and `area: () => number`, not `area: number`. */
function declaresMethod(before: string, after: string): boolean {
  if (!declares(before, after)) return false;
  return (
    /\b(def|fun|fn|func)\s+$/.test(before) ||
    /^\s*[?!]?\s*(<.*>)?\s*\(/.test(after) ||
    /^\s*[?!]?\s*:\s*(<.*>)?\s*\(.*=>/.test(after)
  );
}

/** Whether `other` is written inside `type`, also when both are on one line. */
function isInside(other: Chunk, type: Chunk): boolean {
  if (other === type || other.startLine < type.startLine || other.endLine > type.endLine) {
    return false;
  }
  const sameLines = other.startLine === type.startLine && other.endLine === type.endLine;
  return !sameLines || other.parent === type.name;
}

/**
 * `declares` for `members` chunks. They hold property bodies, where a call can start a statement,
 * so only a name that follows a type or a modifier declares something there.
 */
function declaresMember(before: string, after: string): boolean {
  // A type or a modifier, also with the `*` or `&` of a C++ pointer or reference.
  const typed = /([\p{L}\p{N}_$>\]?]\s+|[\p{L}\p{N}_$>\]]\s*[*&]+\s*)$/u.test(before);
  return typed && !/\b(await|defer|else|new|throw|try)\s+$/.test(before) && declares(before, after);
}

/** The first line of the file in a `members` chunk that declares `method`. */
function memberDeclarationLine(members: Chunk, method: string): number | undefined {
  const offset = declarationLine(members.content, method, declaresMember);
  return offset === undefined ? undefined : members.startLine + offset;
}

/**
 * The line of the file where `type` declares `method` without a chunk of its own, as interfaces do.
 * `chunks` are the symbols and `members` chunks of the file. The lines of symbols inside the type
 * are not searched: a call in one of its methods or a method of a nested type is not a declaration
 * of this type.
 */
export function declaredMethodLine(
  type: Chunk,
  method: string,
  chunks: Chunk[],
): number | undefined {
  const inner = chunks.filter((chunk) => isSymbol(chunk) && isInside(chunk, type));
  const own = type.content.split('\n').map((code, i) => {
    const line = type.startLine + i;
    return inner.some((c) => c.startLine <= line && c.endLine >= line) ? '' : code;
  });
  const offset = declarationLine(own.join('\n'), method, declaresMethod);
  if (offset !== undefined) return type.startLine + offset;
  for (const members of membersOfType(type, chunks)) {
    const line = memberDeclarationLine(members, method);
    if (line !== undefined) return line;
  }
  return undefined;
}

/** Drops `(...)` and `<...>` groups from the inside out, so nested ones go too. */
function withoutGroups(code: string): string {
  let current = code;
  let previous: string;
  do {
    previous = current;
    current = previous.replace(/\([^()]*\)|<[^<>]*>/g, '');
  } while (current !== previous);
  return current;
}

/** Whether what follows `before` is a value: `size = area(1)` and `return area(1)` use the name. */
function isValue(before: string): boolean {
  // `=` inside an annotation or a default type argument assigns nothing on this level.
  const statement = withoutGroups(before.slice(before.lastIndexOf(';') + 1));
  // The members of `type Shape = { area(): number }` are declarations.
  if (/^\s*(export\s+)?(declare\s+)?type\s+[\p{L}_$]/u.test(statement)) return false;
  return /=|\breturn\b/.test(statement);
}

/** Files that import `path` directly. */
function importersOf(links: FileLinks, path: string): Set<string> {
  return new Set(links.resolved.filter(({ to }) => to === path).map(({ from }) => from));
}

/** The methods of each type are read once, so asking for many methods of a type stays cheap. */
export function createMethodFinder(
  store: VectorStore,
  types: TypeIndex,
  getLinks: () => Promise<FileLinks>,
): FindMethod {
  const cache = new Map<string, Promise<Chunk[]>>();
  const childrenOf = (typeName: string): Promise<Chunk[]> => {
    const known = cache.get(typeName) ?? store.findChunks({ parent: typeName, limit: FIND_LIMIT });
    cache.set(typeName, known);
    return known;
  };

  /**
   * C++ defines `C::area` in a file that includes the header. An importer with its own type of
   * that name is left out, since its methods belong to that other type.
   */
  const fromImporters = async (type: TypeRef, methods: Chunk[]): Promise<Chunk[]> => {
    if (methods.length === 0) return [];
    const importers = importersOf(await getLinks(), type.path);
    for (const chunk of (await types(type.name)).chunks) importers.delete(chunk.path);
    return methods.filter((chunk) => importers.has(chunk.path));
  };

  return async (type, method) => {
    const named = await types(type.name);
    const parts = named.partsOf(type);
    const files = new Set([type.path, ...parts.map((part) => part.path)]);
    const methods = (await childrenOf(type.name)).filter(
      (chunk) => chunk.name === method && METHOD_KINDS.has(chunk.kind),
    );
    let found = methods.filter((chunk) => files.has(chunk.path));
    if (found.length === 0) found = await fromImporters(type, methods);
    if (found.length > 0) {
      return found.map(({ path, startLine, endLine }) => ({
        path,
        startLine,
        endLine,
        declared: false,
      }));
    }
    const site = (path: string, line: number) => ({
      path,
      startLine: line,
      endLine: line,
      declared: true,
    });
    const inParts = parts.flatMap(({ path, startLine, content }) => {
      const offset = declarationLine(content, method);
      return offset === undefined ? [] : [site(path, startLine + offset)];
    });
    const inMembers = named.membersOf(type).flatMap((members) => {
      const line = memberDeclarationLine(members, method);
      return line === undefined ? [] : [site(members.path, line)];
    });
    return [...inParts, ...inMembers];
  };
}
