import { isTestFile } from './affected-tests.js';
import { normalisePath, toDirectoryPrefix } from './deps.js';
import type { FileChurn } from './git.js';
import type { GraphStore } from './graph/types.js';
import { importerCounts } from './hubs.js';
import { detectLanguage, type Language } from './language.js';
import { compare, loadFileLinks, type FileLinks } from './map/links.js';
import type { VectorStore } from './store/types.js';

export interface ChangeHotspot {
  path: string;
  language: Language | 'unknown';
  commits: number;
  /** added + deleted */
  linesChanged: number;
  lastChanged: string;
  /** Distinct indexed files that import this file directly (importerCounts). */
  importers: number;
  /** commits × (importers + 1): frequent changes to files many others depend on rank first. */
  score: number;
}

export interface ChangeHotspots {
  /** Ranked by score, then commits, then lines changed, then path, cut to the limit. */
  files: ChangeHotspot[];
  /** Indexed files changed at least once after the filters, before the cut. */
  total: number;
  /** True when `total` is larger than `files.length`. */
  truncated: boolean;
  /** Changed paths from git that are not in the index (deleted, ignored, or not indexed). */
  unindexed: number;
  /** The history window the churn was read for, as it was given to git. */
  since?: string;
  /** True when imports from test files were counted and test files were reported. */
  testsCounted: boolean;
  /** True when a path prefix or a language filter was given. */
  filtered: boolean;
}

export interface ChangeHotspotsInput {
  /** Churn per file, as read by `fileChurn` for the same root the index was built from. */
  churn: FileChurn[];
  /** The `since` the churn was read with. Only used to say so in the result. */
  since?: string;
  /** Only report files under this directory. Importers are still counted everywhere. */
  pathPrefix?: string;
  /** Only report files of this language, e.g. `typescript`. */
  language?: string;
  /** Count imports from test files and report test files. Left out by default. */
  includeTests?: boolean;
  /** How many files to report, clamped to 1..MAX_HOTSPOT_LIMIT. */
  limit?: number;
  /** Reuse links that were already loaded instead of reading the index again. */
  links?: FileLinks;
}

export const DEFAULT_HOTSPOT_LIMIT = 20;
export const MAX_HOTSPOT_LIMIT = 100;

const HOTSPOTS_NOTE =
  'Importers resolve by path only, so files used through packages have lower counts than they should';

function clampLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_HOTSPOT_LIMIT;
  return Math.min(Math.max(Math.floor(limit), 1), MAX_HOTSPOT_LIMIT);
}

/**
 * The indexed files that changed most in git history, weighted by how many files import them, as
 * a guide to where bugs and merge conflicts are most likely. Paths in `churn` that are not in the
 * index are only counted. Test files are neither reported nor counted as importers unless asked for.
 */
export async function getChangeHotspots(
  store: VectorStore,
  graph: GraphStore,
  input: ChangeHotspotsInput,
): Promise<ChangeHotspots> {
  const includeTests = input.includeTests === true;
  const prefix = input.pathPrefix === undefined ? '' : toDirectoryPrefix(input.pathPrefix);
  const limit = clampLimit(input.limit);
  const indexed = new Set((await store.listIdsByPath()).keys());
  const links = input.links ?? (await loadFileLinks(store, graph));
  const importers = importerCounts(links, includeTests);

  let unindexed = 0;
  const hotspots: ChangeHotspot[] = [];
  for (const churn of input.churn) {
    const file = normalisePath(churn.path);
    if (!indexed.has(file)) {
      unindexed++;
      continue;
    }
    if (!includeTests && isTestFile(file)) continue;
    if (!file.startsWith(prefix)) continue;
    const language = detectLanguage(file) ?? 'unknown';
    if (input.language !== undefined && language !== input.language) continue;
    const fileImporters = importers.get(file) ?? 0;
    hotspots.push({
      path: file,
      language,
      commits: churn.commits,
      linesChanged: churn.added + churn.deleted,
      lastChanged: churn.lastChanged,
      importers: fileImporters,
      score: churn.commits * (fileImporters + 1),
    });
  }
  hotspots.sort(
    (a, b) =>
      b.score - a.score ||
      b.commits - a.commits ||
      b.linesChanged - a.linesChanged ||
      compare(a.path, b.path),
  );

  const files = hotspots.slice(0, limit);
  return {
    files,
    total: hotspots.length,
    truncated: hotspots.length > files.length,
    unindexed,
    ...(input.since === undefined ? {} : { since: input.since }),
    testsCounted: includeTests,
    filtered: input.pathPrefix !== undefined || input.language !== undefined,
  };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** Renders the change hotspots as text for the terminal and for MCP clients. */
export function formatChangeHotspots(result: ChangeHotspots): string {
  const window = result.since === undefined ? '' : ` since ${result.since}`;
  const parts = [];
  if (result.unindexed > 0) {
    const verb = result.unindexed === 1 ? 'is' : 'are';
    parts.push(`${plural(result.unindexed, 'changed path')} ${verb} not in the index.`);
  }
  const tail = result.testsCounted ? '.' : '; test files are not counted.';
  parts.push(`${HOTSPOTS_NOTE}${tail}`);
  const note = parts.join(' ');
  if (result.files.length === 0) {
    const scope = result.filtered ? ' that matches the filters' : '';
    return [`No indexed file${scope} was changed in git history${window}.`, note].join('\n');
  }
  const lines = [
    `Change hotspots${window} (${result.files.length} of ${plural(result.total, 'changed file')}, ranked by commits × (importers + 1)):`,
  ];
  for (const f of result.files) {
    lines.push(
      `  ${f.path} (${f.language}): ${plural(f.commits, 'commit')}, ${plural(f.linesChanged, 'line')}, ${plural(f.importers, 'importer')}, score ${f.score}, last ${f.lastChanged.slice(0, 10)}`,
    );
  }
  lines.push(note);
  return lines.join('\n');
}
