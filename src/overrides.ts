import type { Chunk } from './chunker/types.js';
import { qualify } from './symbols.js';
import { MAX_HIERARCHY_DEPTH, type HierarchyLink, type SubtypeFinder } from './hierarchy.js';
import { detectLanguage, type Language } from './language.js';
import type { FileLinks } from './map/links.js';
import { createMethodFinder, siteKey, type MethodSite } from './method-finder.js';
import type { VectorStore } from './store/types.js';

/** The method that is asked about, by the place it is written in. */
export type MethodRef = Pick<Chunk, 'path' | 'name' | 'parent' | 'kind'>;

/** A method of a subtype that implements or overrides the one asked about. */
export interface Override extends MethodSite {
  /** Qualified name, `Circle.area`. */
  name: string;
  /** Inheritance steps between the two types, 1 for a direct subtype. */
  depth: number;
  link: HierarchyLink;
}

export type FindOverrides = (method: MethodRef) => Promise<Override[]>;

/** A subtype writes its own constructor, it does not override the one of its base type. */
const CONSTRUCTORS: Partial<Record<Language, string>> = {
  typescript: 'constructor',
  tsx: 'constructor',
  javascript: 'constructor',
  jsx: 'constructor',
  python: '__init__',
  php: '__construct',
  ruby: 'initialize',
  swift: 'init',
};

function isConstructor(method: MethodRef): boolean {
  const language = detectLanguage(method.path);
  return language !== undefined && CONSTRUCTORS[language] === method.name;
}

/**
 * Answers which methods in other files override a changed method, at any inheritance depth: when
 * `Round` between `Shape` and `Circle` has no `area`, `Circle.area` still overrides `Shape.area`.
 * The lookup is lazy, so a method whose type has no subtypes costs no more than finding that out.
 */
export function createOverrideFinder(
  store: VectorStore,
  finder: SubtypeFinder,
  links: FileLinks,
): FindOverrides {
  const findMethod = createMethodFinder(store, finder.types, () => Promise.resolve(links));
  return async (method) => {
    if (method.kind !== 'method' || method.parent === undefined || isConstructor(method)) return [];
    // A C++ or Rust method can sit in another file than its type, but that file imports the type.
    const owner = await finder.resolve(method.parent, method.path);
    if (owner.link !== 'same-file' && owner.link !== 'imported') return [];
    const found = new Map<string, Override>();
    for (const type of owner.definitions) {
      for (const entry of await finder.subtypes(type, MAX_HIERARCHY_DEPTH)) {
        const { path, startLine, depth, link } = entry;
        if (path === undefined || startLine === undefined) continue;
        for (const site of await findMethod({ ...entry, path, startLine }, method.name)) {
          if (site.path === method.path || found.has(siteKey(site))) continue;
          found.set(siteKey(site), {
            ...site,
            name: `${qualify(entry)}.${method.name}`,
            depth,
            link,
          });
        }
      }
    }
    return [...found.values()];
  };
}
