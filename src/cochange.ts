import { isTestFile } from './affected-tests.js';
import { normalisePath, toDirectoryPrefix } from './deps.js';
import type { CommitFiles } from './git.js';
import type { GraphStore } from './graph/types.js';
import { detectLanguage, type Language } from './language.js';
import { compare, loadFileLinks, type FileLinks } from './map/links.js';
import type { VectorStore } from './store/types.js';

export interface CoChangePair {
  /** The two files, a < b by compare. */
  a: string;
  b: string;
  languageA: Language | 'unknown';
  languageB: Language | 'unknown';
  /** Considered commits that changed both. */
  together: number;
  /** Considered commits that changed each file. */
  commitsA: number;
  commitsB: number;
  /** together / (commitsA + commitsB - together), rounded to 2 decimals (Jaccard). */
  coupling: number;
  /** Committer date of the newest commit that changed both. */
  lastTogether: string;
  /** True when one file imports the other. Only set with `includeLinked`. */
  linked?: boolean;
}

export interface CoChangePairs {
  /** Ranked by together, then coupling, then paths, cut to the limit. */
  pairs: CoChangePair[];
  /** Pairs that passed every filter, before the cut. */
  total: number;
  /** True when `total` is larger than `pairs.length`. */
  truncated: boolean;
  /** Commits in the input. */
  commitsRead: number;
  /** Commits with more than MAX_FILES_PER_COMMIT considered files, which are not counted at all. */
  largeCommitsSkipped: number;
  /** Pairs above the thresholds that are left out because one file imports the other. */
  linkedSkipped: number;
  /** The history window the commits were read for, as it was given to git. */
  since?: string;
  minTogether: number;
  minCoupling: number;
  /** True when test files were counted and reported. */
  testsCounted: boolean;
  /** True when pairs with an import link were kept (`includeLinked`). */
  linkedIncluded: boolean;
  /** True when a path prefix or a language filter was given. */
  filtered: boolean;
}

export interface CoChangePairsInput {
  /** Commits newest first, as read by `commitFiles` for the same root the index was built from. */
  commits: CommitFiles[];
  /** The `since` the commits were read with. Only used to say so in the result. */
  since?: string;
  /** Only report pairs where at least one file is under this directory. */
  pathPrefix?: string;
  /** Only report pairs where at least one file has this language, e.g. `typescript`. */
  language?: string;
  /** Count test files too. Left out of every commit by default. */
  includeTests?: boolean;
  /** Keep pairs where one file imports the other and mark them `linked`. Left out by default. */
  includeLinked?: boolean;
  /** Fewest commits a pair must share, clamped to an integer of at least 2. Default 3. */
  minTogether?: number;
  /** Lowest coupling a pair may have, clamped to 0..1. Default 0.5. */
  minCoupling?: number;
  /** How many pairs to report, clamped to 1..MAX_COCHANGE_LIMIT. */
  limit?: number;
  /** Reuse links that were already loaded instead of reading the index again. */
  links?: FileLinks;
}

export const DEFAULT_COCHANGE_LIMIT = 20;
export const MAX_COCHANGE_LIMIT = 100;
export const DEFAULT_MIN_TOGETHER = 3;
export const DEFAULT_MIN_COUPLING = 0.5;
/** A commit that changes more indexed files than this (a mass rename, a format run) says little. */
export const MAX_FILES_PER_COMMIT = 50;

const NOTE = 'Renames are not followed';

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || Number.isNaN(limit)) return DEFAULT_COCHANGE_LIMIT;
  return Math.min(Math.max(Math.floor(limit), 1), MAX_COCHANGE_LIMIT);
}

function clampMinTogether(value: number | undefined): number {
  if (value === undefined || Number.isNaN(value)) return DEFAULT_MIN_TOGETHER;
  return Math.max(Math.floor(value), 2);
}

function clampMinCoupling(value: number | undefined): number {
  if (value === undefined || Number.isNaN(value)) return DEFAULT_MIN_COUPLING;
  return Math.min(Math.max(value, 0), 1);
}

/** Unambiguous: a path never contains a NUL. */
const pairKey = (a: string, b: string) => `${a}\0${b}`;

interface PairCount {
  a: string;
  b: string;
  together: number;
  lastTogether: string;
}

/**
 * Pairs of indexed files that git often changed in the same commit, as candidates for coupling
 * that the code does not show. Only commits in `input.commits` count. Commits that change more
 * than MAX_FILES_PER_COMMIT considered files are ignored entirely, so counts stay consistent.
 * By default test files are not counted and pairs where one file imports the other are left out.
 */
export async function getCoChangePairs(
  store: VectorStore,
  graph: GraphStore,
  input: CoChangePairsInput,
): Promise<CoChangePairs> {
  const includeTests = input.includeTests === true;
  const includeLinked = input.includeLinked === true;
  const minTogether = clampMinTogether(input.minTogether);
  const minCoupling = clampMinCoupling(input.minCoupling);
  const limit = clampLimit(input.limit);
  const prefix = input.pathPrefix === undefined ? '' : toDirectoryPrefix(input.pathPrefix);
  const links = input.links ?? (await loadFileLinks(store, graph));

  const commitCounts = new Map<string, number>();
  const pairCounts = new Map<string, PairCount>();
  let largeCommitsSkipped = 0;
  for (const commit of input.commits) {
    const files = [
      ...new Set(
        commit.files
          .map(normalisePath)
          .filter((file) => links.indexed.has(file) && (includeTests || !isTestFile(file))),
      ),
    ].sort(compare);
    if (files.length > MAX_FILES_PER_COMMIT) {
      largeCommitsSkipped++;
      continue;
    }
    for (const file of files) commitCounts.set(file, (commitCounts.get(file) ?? 0) + 1);
    for (let i = 0; i < files.length; i++) {
      for (let j = i + 1; j < files.length; j++) {
        const a = files[i]!;
        const b = files[j]!;
        const key = pairKey(a, b);
        const count = pairCounts.get(key);
        // Commits are newest first, so the first commit that adds a pair is its latest.
        if (count === undefined)
          pairCounts.set(key, { a, b, together: 1, lastTogether: commit.date });
        else count.together++;
      }
    }
  }

  const linkedPairs = new Set<string>();
  for (const { from, to } of links.resolved) {
    linkedPairs.add(from < to ? pairKey(from, to) : pairKey(to, from));
  }

  let linkedSkipped = 0;
  const pairs: CoChangePair[] = [];
  for (const [key, count] of pairCounts) {
    if (count.together < minTogether) continue;
    const commitsA = commitCounts.get(count.a)!;
    const commitsB = commitCounts.get(count.b)!;
    const coupling =
      Math.round((count.together / (commitsA + commitsB - count.together)) * 100) / 100;
    if (coupling < minCoupling) continue;
    const linked = linkedPairs.has(key);
    if (linked && !includeLinked) {
      linkedSkipped++;
      continue;
    }
    const languageA = detectLanguage(count.a) ?? 'unknown';
    const languageB = detectLanguage(count.b) ?? 'unknown';
    if (!count.a.startsWith(prefix) && !count.b.startsWith(prefix)) continue;
    if (
      input.language !== undefined &&
      languageA !== input.language &&
      languageB !== input.language
    ) {
      continue;
    }
    pairs.push({
      a: count.a,
      b: count.b,
      languageA,
      languageB,
      together: count.together,
      commitsA,
      commitsB,
      coupling,
      lastTogether: count.lastTogether,
      ...(linked ? { linked } : {}),
    });
  }
  pairs.sort(
    (x, y) =>
      y.together - x.together || y.coupling - x.coupling || compare(x.a, y.a) || compare(x.b, y.b),
  );

  const reported = pairs.slice(0, limit);
  return {
    pairs: reported,
    total: pairs.length,
    truncated: pairs.length > reported.length,
    commitsRead: input.commits.length,
    largeCommitsSkipped,
    linkedSkipped,
    ...(input.since === undefined ? {} : { since: input.since }),
    minTogether,
    minCoupling,
    testsCounted: includeTests,
    linkedIncluded: includeLinked,
    filtered: input.pathPrefix !== undefined || input.language !== undefined,
  };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** Renders the co-change pairs as text for the terminal and for MCP clients. */
export function formatCoChangePairs(result: CoChangePairs): string {
  const window = result.since === undefined ? '' : ` since ${result.since}`;
  const parts = [];
  if (result.largeCommitsSkipped > 0) {
    const verb = result.largeCommitsSkipped === 1 ? 'has' : 'have';
    parts.push(
      `${plural(result.largeCommitsSkipped, 'commit')} with more than ${MAX_FILES_PER_COMMIT} indexed files ${verb} been skipped.`,
    );
  }
  if (result.linkedSkipped > 0) {
    parts.push(`${plural(result.linkedSkipped, 'pair')} with an import link left out.`);
  }
  parts.push(`${NOTE}${result.testsCounted ? '.' : '; test files are not counted.'}`);
  const note = parts.join(' ');
  const criteria = `changed together in at least ${plural(result.minTogether, 'commit')} with coupling >= ${result.minCoupling}`;
  if (result.pairs.length === 0) {
    const scope = result.filtered ? ' that match the filters' : '';
    return [`No indexed files${scope} ${criteria}${window}.`, note].join('\n');
  }
  const unlinked = result.linkedIncluded ? '' : ', no import link between them';
  const lines = [
    `Co-change pairs${window} (${result.pairs.length} of ${plural(result.total, 'pair')} ${criteria}${unlinked}):`,
  ];
  for (const p of result.pairs) {
    const linked = p.linked === true ? ' [imports]' : '';
    lines.push(
      `  ${p.a} <-> ${p.b}: ${plural(p.together, 'commit')} together (a ${p.commitsA}, b ${p.commitsB}), coupling ${p.coupling}, last ${p.lastTogether.slice(0, 10)}${linked}`,
    );
  }
  lines.push(note);
  return lines.join('\n');
}
