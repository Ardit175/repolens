#!/usr/bin/env node
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command, CommanderError, InvalidArgumentError } from 'commander';
import {
  DEFAULT_TESTS_DEPTH,
  formatAffectedTests,
  getAffectedTests,
  MAX_CHANGED_FILES,
  MAX_TESTS_DEPTH,
} from './affected-tests.js';
import { DEFAULT_TASK_FILES, formatTaskContext, getTaskContext, MAX_TASK_FILES } from './task.js';
import { DEFAULT_BRIEF_LIMIT, formatFileBrief, getFileBrief, MAX_BRIEF_LIMIT } from './brief.js';
import {
  DEFAULT_CALL_PATH_DEPTH,
  DEFAULT_CALL_PATH_LIMIT,
  formatCallPaths,
  getCallPaths,
  MAX_CALL_PATH_DEPTH,
  MAX_CALL_PATH_LIMIT,
} from './callpath.js';
import {
  DEFAULT_HIERARCHY_DEPTH,
  DEFAULT_HIERARCHY_LIMIT,
  formatTypeHierarchy,
  getTypeHierarchy,
  MAX_HIERARCHY_DEPTH,
  MAX_HIERARCHY_LIMIT,
  type HierarchyDirection,
} from './hierarchy.js';
import {
  DEFAULT_IMPLEMENTATIONS_DEPTH,
  DEFAULT_IMPLEMENTATIONS_LIMIT,
  formatMethodImplementations,
  getMethodImplementations,
  MAX_IMPLEMENTATIONS_LIMIT,
} from './implementations.js';
import {
  DEFAULT_CONTEXT_LIMIT,
  formatSymbolContext,
  getSymbolContext,
  MAX_CONTEXT_LIMIT,
} from './context.js';
import { formatBenchmark, parseQueries, runBenchmark } from './bench/bench.js';
import {
  DEFAULT_DEPS_DEPTH,
  formatFileDependencies,
  getFileDependencies,
  MAX_DEPS_DEPTH,
  type DependencyDirection,
} from './deps.js';
import type { SymbolKind } from './chunker/types.js';
import { createEmbeddingProvider, type EmbeddingProvider } from './embeddings/index.js';
import { formatImportCycles, getImportCycles } from './cycles.js';
import { formatDoctor, runDoctor } from './doctor.js';
import {
  DEFAULT_IMPACT_DEPTH,
  formatChangeImpact,
  getChangeImpact,
  MAX_IMPACT_DEPTH,
} from './impact.js';
import {
  authorCommits,
  changedFiles,
  commitFiles,
  baseFileReader,
  diffHunks,
  fileChurn,
  type ChurnOptions,
  type FileChurn,
  type FileDiff,
} from './git.js';
import { formatChangedSymbols, getChangedSymbols, workingTreeReader } from './changes.js';
import {
  DEFAULT_REVIEW_LIMIT,
  formatReviewSummary,
  getReviewSummary,
  MAX_REVIEW_LIMIT,
} from './review.js';
import {
  DEFAULT_UNTESTED_LIMIT,
  formatUntestedChanges,
  getUntestedChanges,
  MAX_UNTESTED_LIMIT,
} from './untested.js';
import { formatFileExperts, getFileExperts, MAX_EXPERTS_LIMIT } from './experts.js';
import {
  DEFAULT_MIN_COUPLING,
  DEFAULT_MIN_TOGETHER,
  formatCoChangePairs,
  getCoChangePairs,
  MAX_COCHANGE_LIMIT,
} from './cochange.js';
import { indexRepository, type IndexStats } from './indexer.js';
import { detectLanguage, hasKnownExtension } from './language.js';
import { buildMapData } from './map/build.js';
import { renderMapHtml } from './map/html.js';
import {
  DEFAULT_HTTP_HOST,
  DEFAULT_HTTP_PORT,
  serveHttp,
  type HttpServeOptions,
  type HttpServerHandle,
} from './mcp/http.js';
import { describeTools, formatToolReport } from './mcp/describe.js';
import { serveStdio } from './mcp/server.js';
import { resolveProjects, type Project } from './projects.js';
import {
  dropIndex,
  listIndexes,
  qdrantConnection,
  resolveIndexName,
  validateIndexName,
  type IndexInfo,
} from './indexes.js';
import { loadProjectConfig, defaultIndexName, type ProjectConfig } from './config.js';
import { formatInitResult, initProject } from './init.js';
import { createRuntime, type Runtime } from './runtime.js';
import { formatIndexStatus, getIndexStatus, type WatchState } from './status.js';
import { InMemoryVectorStore } from './store/index.js';
import { formatHits, searchIndex, type SearchMode } from './search.js';
import {
  formatSymbolOutline,
  getSymbolOutline,
  OUTLINE_KINDS,
  type SymbolOutlineInput,
} from './outline.js';
import {
  formatBoundaryViolations,
  getBoundaryViolations,
  NO_BOUNDARY_RULES_MESSAGE,
} from './boundaries.js';
import { formatHubFiles, getHubFiles, MAX_HUB_LIMIT } from './hubs.js';
import { formatChangeHotspots, getChangeHotspots, MAX_HOTSPOT_LIMIT } from './hotspots.js';
import { findDuplicateCode, formatDuplicateCode, MAX_DUPLICATE_GROUPS } from './duplicates.js';
import { findSimilarCode, formatSimilarCode, MAX_SIMILAR_LIMIT } from './similar.js';
import { formatUnimportedFiles, getUnimportedFiles } from './orphans.js';
import { resolveTools, type ToolName } from './toolsets.js';
import { formatUnusedSymbols, getUnusedSymbols } from './unused.js';
import { loadIgnoreFilter, walkFiles } from './walker.js';
import { watchRepository, type WatchOptions, type Watcher } from './watch.js';

export interface Io {
  out: (s: string) => void;
  err: (s: string) => void;
}

const defaultIo: Io = {
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
};

export interface Deps {
  createRuntime: (index?: string, embeddings?: EmbeddingProvider) => Runtime;
  /** Directory that commands without a path argument start their repolens.json lookup from. */
  cwd: () => string;
  listIndexes: () => Promise<IndexInfo[]>;
  changedFiles: (root: string, ref?: string) => Promise<string[]>;
  diffHunks: (root: string, ref?: string) => Promise<FileDiff[]>;
  baseFileReader: (root: string, ref?: string) => (file: string) => Promise<string | undefined>;
  fileChurn: (root: string, options?: ChurnOptions) => Promise<FileChurn[]>;
  dropIndex: (name: string) => Promise<{ chunks: boolean; graph: boolean }>;
  createEmbeddings: () => EmbeddingProvider;
  serve: (runtime: Runtime, version: string) => Promise<void>;
  serveHttp: (
    runtimes: readonly Runtime[],
    version: string,
    options: HttpServeOptions,
  ) => Promise<Pick<HttpServerHandle, 'url' | 'endpoints'>>;
  watch: (options: WatchOptions) => Watcher;
  exit: (code: number) => void;
}

export const defaultDeps: Deps = {
  cwd: () => process.cwd(),
  createRuntime: (index, embeddings) =>
    createRuntime(process.env, {
      ...(index === undefined ? {} : { index }),
      ...(embeddings === undefined ? {} : { embeddings }),
    }),
  listIndexes: () => listIndexes(qdrantConnection()),
  changedFiles,
  diffHunks,
  baseFileReader,
  fileChurn,
  dropIndex: (name) => dropIndex(qdrantConnection(), name),
  createEmbeddings: () => createEmbeddingProvider(),
  serve: serveStdio,
  serveHttp,
  watch: watchRepository,
  exit: (code) => process.exit(code),
};

const SHEBANG_PROBE_BYTES = 256;

function readVersion(): string {
  const pkgUrl = new URL('../package.json', import.meta.url);
  const pkg = JSON.parse(readFileSync(pkgUrl, 'utf8')) as { version: string };
  return pkg.version;
}

function parsePositiveInt(value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) {
    throw new InvalidArgumentError('must be a positive integer.');
  }
  return Number(value);
}

function parsePort(value: string): number {
  const port = parsePositiveInt(value);
  if (port > 65535) throw new InvalidArgumentError('must be a port between 1 and 65535.');
  return port;
}

/** Reads a comma-separated list of tool and group names, e.g. `core,call_graph`. */
function parseTools(value: string): ToolName[] {
  const entries = value.split(',').map((entry) => entry.trim());
  try {
    return resolveTools(entries.filter((entry) => entry !== ''));
  } catch (error) {
    throw new InvalidArgumentError(error instanceof Error ? error.message : String(error));
  }
}

const INDEX_OPTION_HELP = 'index name (default: REPOLENS_INDEX, repolens.json or "repolens")';

/** Adds `--index <name>` to a command that talks to the vector store. */
function withIndexOption(command: Command, help = INDEX_OPTION_HELP): Command {
  return command.option('--index <name>', help);
}

function parseSearchMode(value: string): SearchMode {
  if (value !== 'hybrid' && value !== 'semantic') {
    throw new InvalidArgumentError('must be "hybrid" or "semantic".');
  }
  return value;
}

function parseDirection(value: string): DependencyDirection {
  if (value !== 'imports' && value !== 'importers' && value !== 'both') {
    throw new InvalidArgumentError('must be "imports", "importers" or "both".');
  }
  return value;
}

function parseHierarchyDirection(value: string): HierarchyDirection {
  if (value !== 'supertypes' && value !== 'subtypes' && value !== 'both') {
    throw new InvalidArgumentError('must be "supertypes", "subtypes" or "both".');
  }
  return value;
}

function parseDepsDepth(value: string): number {
  const depth = parsePositiveInt(value);
  if (depth > MAX_DEPS_DEPTH) {
    throw new InvalidArgumentError(`must be at most ${MAX_DEPS_DEPTH}.`);
  }
  return depth;
}

function parseLimitUpTo(max: number): (value: string) => number {
  return (value) => {
    const limit = parsePositiveInt(value);
    if (limit > max) throw new InvalidArgumentError(`must be at most ${max}.`);
    return limit;
  };
}

const parseHubLimit = parseLimitUpTo(MAX_HUB_LIMIT);
const parseHotspotLimit = parseLimitUpTo(MAX_HOTSPOT_LIMIT);
const parseCoChangeLimit = parseLimitUpTo(MAX_COCHANGE_LIMIT);
const parseExpertsLimit = parseLimitUpTo(MAX_EXPERTS_LIMIT);
const parseReviewLimit = parseLimitUpTo(MAX_REVIEW_LIMIT);
const parseUntestedLimit = parseLimitUpTo(MAX_UNTESTED_LIMIT);
const parseContextLimit = parseLimitUpTo(MAX_CONTEXT_LIMIT);
const parseCallPathDepth = parseLimitUpTo(MAX_CALL_PATH_DEPTH);
const parseCallPathLimit = parseLimitUpTo(MAX_CALL_PATH_LIMIT);
const parseHierarchyDepth = parseLimitUpTo(MAX_HIERARCHY_DEPTH);
const parseHierarchyLimit = parseLimitUpTo(MAX_HIERARCHY_LIMIT);
const parseImplementationsLimit = parseLimitUpTo(MAX_IMPLEMENTATIONS_LIMIT);
const parseBriefLimit = parseLimitUpTo(MAX_BRIEF_LIMIT);
const parseTaskFiles = parseLimitUpTo(MAX_TASK_FILES);

function parseMinTogether(value: string): number {
  const count = parsePositiveInt(value);
  if (count < 2) throw new InvalidArgumentError('must be at least 2.');
  return count;
}

function parseSimilarLimit(value: string): number {
  const limit = parsePositiveInt(value);
  if (limit > MAX_SIMILAR_LIMIT) {
    throw new InvalidArgumentError(`must be at most ${MAX_SIMILAR_LIMIT}.`);
  }
  return limit;
}

function parseDuplicateLimit(value: string): number {
  const limit = parsePositiveInt(value);
  if (limit > MAX_DUPLICATE_GROUPS) {
    throw new InvalidArgumentError(`must be at most ${MAX_DUPLICATE_GROUPS}.`);
  }
  return limit;
}

function parseMinScore(value: string): number {
  const score = Number(value);
  if (value.trim() === '' || !Number.isFinite(score) || score < 0 || score > 1) {
    throw new InvalidArgumentError('must be a number from 0 to 1.');
  }
  return score;
}

function parseImpactDepth(value: string): number {
  const depth = parsePositiveInt(value);
  if (depth > MAX_IMPACT_DEPTH) {
    throw new InvalidArgumentError(`must be at most ${MAX_IMPACT_DEPTH}.`);
  }
  return depth;
}

function parseTestsDepth(value: string): number {
  const depth = parsePositiveInt(value);
  if (depth > MAX_TESTS_DEPTH) {
    throw new InvalidArgumentError(`must be at most ${MAX_TESTS_DEPTH}.`);
  }
  return depth;
}

/** Reads only the start of a file and returns its first line. */
function readFirstLine(absolutePath: string): string {
  const fd = openSync(absolutePath, 'r');
  try {
    const buffer = Buffer.alloc(SHEBANG_PROBE_BYTES);
    const bytes = readSync(fd, buffer, 0, SHEBANG_PROBE_BYTES, 0);
    return buffer.toString('utf8', 0, bytes).split(/\r?\n/, 1)[0] ?? '';
  } finally {
    closeSync(fd);
  }
}

function formatSummary(total: number, counts: Map<string, number>, unrecognised: number): string {
  const rows = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const nameWidth = Math.max('Language'.length, ...rows.map(([name]) => name.length));
  const countWidth = Math.max('Files'.length, ...rows.map(([, n]) => String(n).length));
  const lines = [`Indexed ${total} file${total === 1 ? '' : 's'}`, ''];
  if (rows.length > 0) {
    lines.push(`${'Language'.padEnd(nameWidth)}  ${'Files'.padStart(countWidth)}`);
    for (const [name, n] of rows) {
      lines.push(`${name.padEnd(nameWidth)}  ${String(n).padStart(countWidth)}`);
    }
    lines.push('');
  }
  lines.push(`Unrecognised: ${unrecognised}`);
  return lines.join('\n') + '\n';
}

async function runDryRun(root: string, maxFileSize: number | undefined, io: Io): Promise<void> {
  const files = await walkFiles(root, maxFileSize === undefined ? {} : { maxFileSize });
  const counts = new Map<string, number>();
  let unrecognised = 0;
  for (const file of files) {
    let language = detectLanguage(file.path);
    if (language === undefined && !hasKnownExtension(file.path)) {
      try {
        language = detectLanguage(file.path, readFirstLine(file.absolutePath));
      } catch {
        language = undefined;
      }
    }
    if (language === undefined) unrecognised++;
    else counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  io.out(formatSummary(files.length, counts, unrecognised));
}

function formatIndexStats(stats: IndexStats, index: string): string {
  const lines = [
    `Index: ${index}`,
    `Scanned ${stats.filesScanned} file${stats.filesScanned === 1 ? '' : 's'}`,
    `Changed: ${stats.filesChanged} (${stats.chunksEmbedded} chunks embedded)`,
    `Unchanged: ${stats.filesUnchanged}`,
    `Removed: ${stats.filesRemoved}`,
    `Graph files updated: ${stats.graphFilesUpdated}`,
  ];
  if (stats.filesSkipped > 0) lines.push(`Skipped (unreadable or binary): ${stats.filesSkipped}`);
  return lines.join('\n') + '\n';
}

function formatIndexes(indexes: IndexInfo[]): string {
  if (indexes.length === 0) return 'No indexes yet. Run `repolens index <path>` to create one.\n';
  const header = ['name', 'chunks', 'files', 'dims'];
  const rows = indexes.map((i) => [i.name, i.chunks, i.graphFiles, i.dimensions].map(String));
  const widths = header.map((h, col) => Math.max(h.length, ...rows.map((r) => r[col]!.length)));
  const format = (cells: string[]) =>
    cells
      .map((cell, col) => (col === 0 ? cell.padEnd(widths[col]!) : cell.padStart(widths[col]!)))
      .join('  ')
      .trimEnd();
  return [format(header), ...rows.map(format)].join('\n') + '\n';
}

function assertDirectory(target: string): void {
  let isDirectory: boolean;
  try {
    isDirectory = statSync(target).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) throw new Error(`${target} is not a directory`);
}

function formatReindexed(stats: IndexStats, paths: string[]): string {
  const shown = paths.slice(0, 3).join(', ');
  const more = paths.length > 3 ? `, +${paths.length - 3} more` : '';
  const detail = paths.length > 0 ? ` (${shown}${more})` : '';
  return `Re-indexed: ${stats.filesChanged} changed, ${stats.filesRemoved} removed, ${stats.chunksEmbedded} chunks embedded${detail}\n`;
}

interface ServeOptions {
  watch?: string;
  root?: string;
  index?: string;
  /** True when --http is given without a port. */
  http?: number | true;
  host?: string;
  project?: string[];
  tools?: ToolName[];
}

interface InitCommandOptions {
  index?: string;
  mcp?: boolean;
  /** True when --http is given without a port. */
  http?: number | true;
  force?: boolean;
}

/** Collects a repeatable option into a list. */
function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

/** Rejects flag combinations of `serve` that would otherwise be ignored silently. */
function checkServeOptions(options: ServeOptions): void {
  if (options.host !== undefined && options.http === undefined) {
    throw new Error('--host needs --http.');
  }
  if (options.project === undefined) return;
  if (options.http === undefined) throw new Error('--project needs --http.');
  for (const name of ['watch', 'root', 'index'] as const) {
    if (options[name] !== undefined) {
      throw new Error(
        `--project cannot be combined with --${name}: each project is watched and gets its index from its own repolens.json.`,
      );
    }
  }
}

interface WatchSession {
  target: string;
  runtime: Runtime;
  index: string;
  maxFileSize?: number;
  debounceMs?: number;
  /** Where progress and errors go. `serve` needs this to be stderr. */
  log: (s: string) => void;
  logError: (s: string) => void;
}

/**
 * Runs one index pass, then keeps the index fresh with a watcher until it is closed.
 * Resolves once the watcher is started; the fs watcher keeps the process alive.
 */
async function indexAndWatch(session: WatchSession, deps: Deps): Promise<Watcher> {
  const { target, runtime, log, logError } = session;
  const watchState: WatchState = { root: target, passes: 0 };
  runtime.watch = watchState;
  const recordPass = () => {
    watchState.passes++;
    watchState.lastPassAt = new Date();
    delete watchState.lastError;
    delete watchState.lastErrorAt;
  };
  const indexOnce = () =>
    indexRepository({
      root: target,
      store: runtime.store,
      graph: runtime.graph,
      embeddings: runtime.embeddings,
      ...(session.maxFileSize === undefined ? {} : { maxFileSize: session.maxFileSize }),
    });
  log(formatIndexStats(await indexOnce(), session.index));
  recordPass();
  log(`Watching ${target} for changes (Ctrl+C to stop)\n`);

  let isIgnored = await loadIgnoreFilter(target);
  // Reloading after each pass lets .gitignore edits take effect for later events.
  const reindex = async () => {
    const stats = await indexOnce();
    isIgnored = await loadIgnoreFilter(target);
    return stats;
  };
  const describeError = (error: unknown) =>
    error instanceof Error ? error.message : String(error);
  return deps.watch({
    root: target,
    reindex,
    isIgnored: (relativePath) => isIgnored(relativePath),
    ...(session.debounceMs === undefined ? {} : { debounceMs: session.debounceMs }),
    onIndexed: (stats, paths) => {
      recordPass();
      if (stats.filesChanged + stats.filesRemoved + stats.graphFilesUpdated > 0) {
        log(formatReindexed(stats, paths));
      }
    },
    onError: (error) => {
      watchState.lastError = describeError(error);
      watchState.lastErrorAt = new Date();
      logError(`error: ${describeError(error)}\n`);
    },
    onFatal: (error) => {
      logError(`error: file watcher stopped: ${describeError(error)}\n`);
      deps.exit(1);
    },
  });
}

async function closeAll(watchers: readonly Watcher[]): Promise<void> {
  await Promise.allSettled(watchers.map((watcher) => watcher.close()));
}

/** Ctrl+C closes every watcher, then exits. */
function closeOnInterrupt(watchers: readonly Watcher[], deps: Deps): void {
  process.once('SIGINT', () => {
    void closeAll(watchers).finally(() => deps.exit(0));
  });
}

/** Splits `class,function` into kinds and rejects names that are not symbol kinds. */
function parseOutlineKinds(value: string): SymbolKind[] {
  const names = value
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  const known: readonly string[] = OUTLINE_KINDS;
  const unknown = names.filter((name) => !known.includes(name));
  if (names.length === 0 || unknown.length > 0) {
    throw new Error(
      `Unknown kind ${unknown.length > 0 ? `"${unknown.join('", "')}"` : '(none given)'}; use ${OUTLINE_KINDS.join(', ')}.`,
    );
  }
  return names as SymbolKind[];
}

function fail(io: Io, error: unknown): void {
  io.err(`error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}

/** Hands the repolens.json keys the tools read to the runtime; --tools wins over the file. */
function applyServeConfig(runtime: Runtime, options: ServeOptions, config: ProjectConfig): void {
  if (config.boundaries !== undefined) runtime.boundaries = config.boundaries;
  const tools = options.tools ?? config.tools;
  if (tools !== undefined) runtime.tools = tools;
}

/** Prepares the one index of a plain `serve`, watching it when asked. Watchers are added to `watchers`. */
async function startSingle(
  options: ServeOptions,
  config: ProjectConfig,
  watchers: Watcher[],
  io: Io,
  deps: Deps,
): Promise<Runtime> {
  const runtime = deps.createRuntime(options.index);
  const root = options.root ?? options.watch;
  if (root !== undefined) {
    assertDirectory(root);
    runtime.root = root;
  }
  applyServeConfig(runtime, options, config);
  if (options.watch !== undefined) {
    assertDirectory(options.watch);
    watchers.push(await watchForServe(options.watch, runtime, config, io, deps));
  }
  return runtime;
}

/** Indexes and watches every project of `serve --project`, one after the other, with one shared model. */
async function startProjects(
  projects: readonly Project[],
  options: ServeOptions,
  watchers: Watcher[],
  io: Io,
  deps: Deps,
): Promise<Runtime[]> {
  const runtimes: Runtime[] = [];
  for (const { root, index, config } of projects) {
    const runtime = deps.createRuntime(index, runtimes[0]?.embeddings);
    runtime.root = root;
    applyServeConfig(runtime, options, config);
    watchers.push(await watchForServe(root, runtime, config, io, deps));
    runtimes.push(runtime);
  }
  return runtimes;
}

/** indexAndWatch for `serve`: stdout may carry the MCP protocol, so all output goes to stderr. */
function watchForServe(
  target: string,
  runtime: Runtime,
  config: ProjectConfig,
  io: Io,
  deps: Deps,
): Promise<Watcher> {
  return indexAndWatch(
    {
      target,
      index: runtime.index,
      runtime,
      log: io.err,
      logError: io.err,
      ...(config.maxFileSize === undefined ? {} : { maxFileSize: config.maxFileSize }),
    },
    deps,
  );
}

/** Commands that never read repolens.json: init writes it, indexes and drop name indexes themselves. */
const COMMANDS_WITHOUT_CONFIG: readonly string[] = ['init', 'indexes', 'drop'];

/** Where the repolens.json lookup starts: the directory a command works on, else the current one. */
function configStartDir(command: Command, deps: Deps): string {
  const name = command.name();
  const target =
    name === 'index' || name === 'watch'
      ? (command.processedArgs[0] as string | undefined)
      : name === 'serve'
        ? (command.opts<{ watch?: string }>().watch as string | undefined)
        : undefined;
  return target === undefined ? deps.cwd() : path.resolve(deps.cwd(), target);
}

function declaresOption(command: Command, long: string): boolean {
  return command.options.some((option) => option.long === long);
}

/**
 * Fills --index and --max-file-size from repolens.json when the user did not give them.
 * Precedence for the index: flag, REPOLENS_INDEX (when non-empty), repolens.json, "repolens".
 * Precedence for the size: flag, repolens.json, built-in default.
 * Returns the loaded config (undefined without a repolens.json) for commands that read other keys.
 */
function applyProjectConfig(command: Command, deps: Deps, io: Io): ProjectConfig | undefined {
  if (COMMANDS_WITHOUT_CONFIG.includes(command.name())) return undefined;
  // `serve --project` reads the repolens.json of every project instead of the current directory's.
  if (command.name() === 'serve' && command.opts<ServeOptions>().project) return undefined;
  let loaded;
  try {
    loaded = loadProjectConfig(configStartDir(command, deps));
  } catch (error) {
    fail(io, error);
    // The message is printed; main() treats a CommanderError as "already reported".
    throw new CommanderError(1, 'repolens.invalidConfig', String(error));
  }
  if (loaded === undefined) return undefined;
  const { index, maxFileSize } = loaded.config;
  const given = (name: string): boolean => {
    const source = command.getOptionValueSource(name);
    return source !== undefined && source !== 'default';
  };
  if (
    index !== undefined &&
    declaresOption(command, '--index') &&
    !given('index') &&
    !process.env.REPOLENS_INDEX
  ) {
    command.setOptionValueWithSource('index', index, 'config');
  }
  if (
    maxFileSize !== undefined &&
    declaresOption(command, '--max-file-size') &&
    !given('maxFileSize')
  ) {
    command.setOptionValueWithSource('maxFileSize', maxFileSize, 'config');
  }
  return loaded.config;
}

export function buildProgram(io: Io = defaultIo, deps: Deps = defaultDeps): Command {
  const program = new Command('repolens');
  program
    .description('Index a codebase and serve it to LLMs.')
    .version(readVersion())
    .configureOutput({
      writeOut: io.out,
      writeErr: io.err,
    })
    .exitOverride((error) => {
      // Help and version exit with code 0; anything else is a usage error.
      if (error.exitCode !== 0) process.exitCode = 1;
      throw error;
    });

  /** The repolens.json that applied to the running command, for keys such as `boundaries`. */
  let projectConfig: ProjectConfig | undefined;
  program.hook('preAction', (_program, actionCommand) => {
    projectConfig = applyProjectConfig(actionCommand, deps, io);
  });

  withIndexOption(
    program
      .command('index')
      .description('Embed a directory into the vector store, re-embedding only changed files')
      .argument('<path>', 'directory to index')
      .option('--max-file-size <bytes>', 'skip files larger than this many bytes', parsePositiveInt)
      .option('--dry-run', 'only walk the directory and summarise files by language'),
  ).action(
    async (target: string, options: { maxFileSize?: number; dryRun?: boolean; index?: string }) => {
      try {
        if (options.dryRun) {
          await runDryRun(target, options.maxFileSize, io);
          return;
        }
        const index = resolveIndexName(options.index);
        const { store, graph, embeddings } = deps.createRuntime(options.index);
        const stats = await indexRepository({
          root: target,
          store,
          graph,
          embeddings,
          ...(options.maxFileSize === undefined ? {} : { maxFileSize: options.maxFileSize }),
        });
        io.out(formatIndexStats(stats, index));
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('search')
      .description('Search the index with a natural-language query')
      .argument('<query>', 'what to look for')
      .option('-n, --limit <count>', 'number of results', parsePositiveInt, 5)
      .option('--path <prefix>', 'only files under this directory, e.g. src/')
      .option('--language <name>', 'only this language, e.g. typescript')
      .option('--semantic', 'vector similarity only, without boosting exact symbol names'),
  ).action(
    async (
      query: string,
      options: {
        limit: number;
        path?: string;
        language?: string;
        semantic?: boolean;
        index?: string;
      },
    ) => {
      try {
        const { store, embeddings } = deps.createRuntime(options.index);
        const filter = {
          ...(options.path === undefined ? {} : { pathPrefix: options.path }),
          ...(options.language === undefined ? {} : { language: options.language }),
        };
        const mode: SearchMode = options.semantic ? 'semantic' : 'hybrid';
        const hits = await searchIndex({
          store,
          embeddings,
          query,
          limit: options.limit,
          filter,
          mode,
        });
        io.out(formatHits(hits));
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('watch')
      .description('Index a directory, then re-index changed files while you edit')
      .argument('<path>', 'directory to watch')
      .option('--max-file-size <bytes>', 'skip files larger than this many bytes', parsePositiveInt)
      .option(
        '--debounce <ms>',
        'quiet period after the last change before re-indexing',
        parsePositiveInt,
        300,
      ),
  ).action(
    async (target: string, options: { maxFileSize?: number; debounce: number; index?: string }) => {
      try {
        assertDirectory(target);
        const watcher = await indexAndWatch(
          {
            target,
            index: resolveIndexName(options.index),
            runtime: deps.createRuntime(options.index),
            debounceMs: options.debounce,
            log: io.out,
            logError: io.err,
            ...(options.maxFileSize === undefined ? {} : { maxFileSize: options.maxFileSize }),
          },
          deps,
        );
        closeOnInterrupt([watcher], deps);
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('serve')
      .description(
        'Serve the index to MCP clients over stdio, or over HTTP with --http (search_code, get_symbol, ...)',
      )
      .option(
        '--http [port]',
        `serve MCP over HTTP for several clients at once (default port ${DEFAULT_HTTP_PORT}); set REPOLENS_HTTP_TOKEN to require a bearer token`,
        parsePort,
      )
      .option(
        '--host <host>',
        `address for --http (default ${DEFAULT_HTTP_HOST}); anything but loopback needs REPOLENS_HTTP_TOKEN`,
      )
      .option(
        '--project <path>',
        'with --http, index, watch and serve this project at /mcp/<index>; repeat it to serve several projects',
        collect,
      )
      .option('--watch <path>', 'index this directory first and keep the index fresh while serving')
      .option(
        '--root <path>',
        'repository checkout the index was built from, used by change_hotspots, co_change_pairs, file_experts, changed_symbols, review_summary and untested_changes',
      )
      .option(
        '--tools <names>',
        'serve only these MCP tools: comma-separated tool or group names, see `repolens tools` (default: repolens.json or all)',
        parseTools,
      ),
  ).action(async (options: ServeOptions) => {
    const watchers: Watcher[] = [];
    try {
      checkServeOptions(options);
      const runtimes = options.project
        ? await startProjects(
            resolveProjects(options.project, deps.cwd()),
            options,
            watchers,
            io,
            deps,
          )
        : [await startSingle(options, projectConfig ?? {}, watchers, io, deps)];
      if (watchers.length > 0) closeOnInterrupt(watchers, deps);
      if (options.http === undefined) {
        await deps.serve(runtimes[0]!, readVersion());
        return;
      }
      const token = process.env.REPOLENS_HTTP_TOKEN?.trim();
      const { url, endpoints } = await deps.serveHttp(runtimes, readVersion(), {
        host: options.host ?? DEFAULT_HTTP_HOST,
        port: options.http === true ? DEFAULT_HTTP_PORT : options.http,
        ...(token ? { token } : {}),
      });
      const urls = options.project ? endpoints.map((endpoint) => endpoint.url) : [url];
      const access = token ? 'bearer token required' : 'no token';
      for (const served of urls) io.err(`Serving MCP on ${served} (${access})\n`);
    } catch (error) {
      // An open watcher would keep a server that failed to start running.
      await closeAll(watchers);
      fail(io, error);
    }
  });

  program
    .command('tools')
    .description('List the MCP tools by group, which ones serve offers here and what they cost')
    .argument(
      '[names]',
      'preview this selection instead of repolens.json, e.g. core,review',
      parseTools,
    )
    .option('--json', 'print the list as JSON')
    .action(async (names: ToolName[] | undefined, options: { json?: boolean }) => {
      try {
        const report = await describeTools(readVersion(), names ?? projectConfig?.tools);
        io.out((options.json ? JSON.stringify(report, null, 2) : formatToolReport(report)) + '\n');
      } catch (error) {
        fail(io, error);
      }
    });

  withIndexOption(
    program
      .command('map')
      .description('Write a self-contained interactive HTML map of file dependencies')
      .option('-o, --output <file>', 'where to write the HTML file', 'repolens-map.html')
      .option('--path <prefix>', 'only files under this directory, e.g. src/'),
  ).action(async (options: { output: string; path?: string; index?: string }) => {
    try {
      const { store, graph } = deps.createRuntime(options.index);
      const data = await buildMapData(store, graph, {
        ...(options.path === undefined ? {} : { pathPrefix: options.path }),
      });
      if (data.nodes.length === 0) {
        throw new Error('The index has no files to map. Run `repolens index <path>` first.');
      }
      const html = renderMapHtml(data, {
        title: options.path ? `repolens map: ${options.path}` : 'repolens map',
        generatedAt: new Date().toISOString(),
      });
      const target = path.resolve(options.output);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, html);
      io.out(
        `Wrote ${target}\n${data.nodes.length} files, ${data.links.length} links, ${data.unresolvedImports} unresolved imports\n`,
      );
    } catch (error) {
      fail(io, error);
    }
  });

  withIndexOption(
    program
      .command('bench')
      .description(
        'Measure index time, search latency and recall on a directory with a queries file',
      )
      .argument('<path>', 'directory to index')
      .requiredOption('--queries <file>', 'JSON file: [{ "query": "...", "expect": ["src/a.ts"] }]')
      .option('-n, --limit <count>', 'top results that count for recall', parsePositiveInt, 5)
      .option('--mode <mode>', 'search mode: hybrid or semantic', parseSearchMode, 'hybrid')
      .option('--label <text>', 'heading for the markdown result', 'benchmark')
      .option(
        '--qdrant',
        'use the Qdrant collection from QDRANT_URL instead of an in-memory store',
      ),
    'index name with --qdrant (default: REPOLENS_INDEX, repolens.json or "repolens"); ignored for the in-memory store',
  ).action(
    async (
      target: string,
      options: {
        queries: string;
        limit: number;
        mode: SearchMode;
        label: string;
        qdrant?: boolean;
        index?: string;
      },
    ) => {
      try {
        const queries = parseQueries(readFileSync(options.queries, 'utf8'));
        const { store, embeddings } = options.qdrant
          ? deps.createRuntime(options.index)
          : { store: new InMemoryVectorStore(), embeddings: deps.createEmbeddings() };
        const result = await runBenchmark({
          root: target,
          store,
          embeddings,
          queries,
          limit: options.limit,
          mode: options.mode,
        });
        io.out(formatBenchmark(result, options.label));
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('status')
      .description('Show the size, provider and health of an index')
      .option('--json', 'print the status as JSON'),
  ).action(async (options: { json?: boolean; index?: string }) => {
    try {
      const { index, store, graph, embeddings } = deps.createRuntime(options.index);
      const status = await getIndexStatus({ index, store, graph, embeddings });
      io.out((options.json ? JSON.stringify(status, null, 2) : formatIndexStatus(status)) + '\n');
    } catch (error) {
      fail(io, error);
    }
  });

  withIndexOption(
    program
      .command('deps')
      .description('Show which files a file imports and which files import it')
      .argument('<file>', 'indexed path relative to the indexed root, e.g. src/auth.ts')
      .option(
        '--direction <direction>',
        'imports, importers or both',
        parseDirection,
        'both' satisfies DependencyDirection,
      )
      .option(
        '--depth <n>',
        `levels to follow, 1 to ${MAX_DEPS_DEPTH}`,
        parseDepsDepth,
        DEFAULT_DEPS_DEPTH,
      )
      .option('--json', 'print the dependencies as JSON'),
  ).action(
    async (
      file: string,
      options: { direction: DependencyDirection; depth: number; json?: boolean; index?: string },
    ) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const result = await getFileDependencies(store, graph, {
          path: file,
          direction: options.direction,
          depth: options.depth,
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatFileDependencies(result)) + '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('impact')
      .description('Show what a change to a file or one of its symbols can reach')
      .argument('<file>', 'indexed path relative to the indexed root, e.g. src/auth.ts')
      .option('--symbol <name>', 'limit calls, subtypes and overrides to one symbol of the file')
      .option(
        '--depth <n>',
        `import levels to follow, 1 to ${MAX_IMPACT_DEPTH}`,
        parseImpactDepth,
        DEFAULT_IMPACT_DEPTH,
      )
      .option('--json', 'print the impact as JSON'),
  ).action(
    async (
      file: string,
      options: { symbol?: string; depth: number; json?: boolean; index?: string },
    ) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const result = await getChangeImpact(store, graph, {
          path: file,
          ...(options.symbol === undefined ? {} : { symbol: options.symbol }),
          depth: options.depth,
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatChangeImpact(result)) + '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('context')
      .description('Show a symbol with what it calls, who calls it and which tests call it')
      .argument('<name>', 'symbol name, or Class.method to pick a method')
      .option('--path <file>', 'only the definition in this file')
      .option(
        '--depth <n>',
        `import levels to follow to callers and tests, 1 to ${MAX_TESTS_DEPTH}`,
        parseTestsDepth,
        DEFAULT_TESTS_DEPTH,
      )
      .option(
        '--limit <n>',
        `how many entries to list per section, 1 to ${MAX_CONTEXT_LIMIT}`,
        parseContextLimit,
        DEFAULT_CONTEXT_LIMIT,
      )
      .option('--json', 'print the context as JSON'),
  ).action(
    async (
      name: string,
      options: { path?: string; depth: number; limit: number; json?: boolean; index?: string },
    ) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const result = await getSymbolContext(store, graph, {
          name,
          ...(options.path === undefined ? {} : { path: options.path }),
          depth: options.depth,
          limit: options.limit,
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatSymbolContext(result)) + '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('callpath')
      .description('Show how one symbol reaches another through calls')
      .argument('<from>', 'start symbol name, or Class.method to pick a method')
      .argument('<to>', 'symbol name to reach, or Class.method')
      .option('--path <file>', 'only the start definition in this file')
      .option(
        '--max-depth <n>',
        `calls to follow, 1 to ${MAX_CALL_PATH_DEPTH}`,
        parseCallPathDepth,
        DEFAULT_CALL_PATH_DEPTH,
      )
      .option(
        '--limit <n>',
        `how many shortest paths to list, 1 to ${MAX_CALL_PATH_LIMIT}`,
        parseCallPathLimit,
        DEFAULT_CALL_PATH_LIMIT,
      )
      .option('--json', 'print the paths as JSON'),
  ).action(
    async (
      from: string,
      to: string,
      options: {
        path?: string;
        maxDepth: number;
        limit: number;
        json?: boolean;
        index?: string;
      },
    ) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const result = await getCallPaths(store, graph, {
          from,
          to,
          ...(options.path === undefined ? {} : { path: options.path }),
          maxDepth: options.maxDepth,
          limit: options.limit,
        });
        io.out((options.json ? JSON.stringify(result, null, 2) : formatCallPaths(result)) + '\n');
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('hierarchy')
      .description('Show what a type extends or implements and what extends or implements it')
      .argument('<name>', 'type name, or Parent.name for a nested type')
      .option('--path <file>', 'only the definition in this file')
      .option(
        '--direction <direction>',
        'supertypes, subtypes or both',
        parseHierarchyDirection,
        'both',
      )
      .option(
        '--depth <n>',
        `inheritance levels to follow, 1 to ${MAX_HIERARCHY_DEPTH}`,
        parseHierarchyDepth,
        DEFAULT_HIERARCHY_DEPTH,
      )
      .option(
        '--limit <n>',
        `how many entries to list per direction, 1 to ${MAX_HIERARCHY_LIMIT}`,
        parseHierarchyLimit,
        DEFAULT_HIERARCHY_LIMIT,
      )
      .option('--json', 'print the hierarchy as JSON'),
  ).action(
    async (
      name: string,
      options: {
        path?: string;
        direction: HierarchyDirection;
        depth: number;
        limit: number;
        json?: boolean;
        index?: string;
      },
    ) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const result = await getTypeHierarchy(store, graph, {
          name,
          ...(options.path === undefined ? {} : { path: options.path }),
          direction: options.direction,
          depth: options.depth,
          limit: options.limit,
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatTypeHierarchy(result)) + '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('implementations')
      .description('Show which methods implement or override a method, and which it overrides')
      .argument('<name>', 'Type.method, e.g. Shape.area')
      .option('--path <file>', 'only the type defined in this file')
      .option(
        '--depth <n>',
        `inheritance levels to follow, 1 to ${MAX_HIERARCHY_DEPTH}`,
        parseHierarchyDepth,
        DEFAULT_IMPLEMENTATIONS_DEPTH,
      )
      .option(
        '--limit <n>',
        `how many entries to list per list, 1 to ${MAX_IMPLEMENTATIONS_LIMIT}`,
        parseImplementationsLimit,
        DEFAULT_IMPLEMENTATIONS_LIMIT,
      )
      .option('--json', 'print the result as JSON'),
  ).action(
    async (
      name: string,
      options: { path?: string; depth: number; limit: number; json?: boolean; index?: string },
    ) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const result = await getMethodImplementations(store, graph, {
          name,
          ...(options.path === undefined ? {} : { path: options.path }),
          depth: options.depth,
          limit: options.limit,
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatMethodImplementations(result)) +
            '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('brief')
      .description('Show what to know before editing a file: symbols, imports, importers and tests')
      .argument('<file>', 'path relative to the indexed root, e.g. src/auth.ts')
      .option(
        '--depth <n>',
        `import levels to follow to importers and tests, 1 to ${MAX_TESTS_DEPTH}`,
        parseTestsDepth,
        DEFAULT_TESTS_DEPTH,
      )
      .option(
        '--limit <n>',
        `how many entries to list per section, 1 to ${MAX_BRIEF_LIMIT}`,
        parseBriefLimit,
        DEFAULT_BRIEF_LIMIT,
      )
      .option('--json', 'print the brief as JSON'),
  ).action(
    async (
      file: string,
      options: { depth: number; limit: number; json?: boolean; index?: string },
    ) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const result = await getFileBrief(store, graph, {
          path: file,
          depth: options.depth,
          limit: options.limit,
        });
        io.out((options.json ? JSON.stringify(result, null, 2) : formatFileBrief(result)) + '\n');
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('task')
      .description('Find where to start for a task: matching files, their links and tests to run')
      .argument('<description>', 'the task, in plain words')
      .option(
        '--files <n>',
        `how many files to return, 1 to ${MAX_TASK_FILES}`,
        parseTaskFiles,
        DEFAULT_TASK_FILES,
      )
      .option(
        '--depth <n>',
        `import levels to follow to tests, 1 to ${MAX_TESTS_DEPTH}`,
        parseTestsDepth,
        DEFAULT_TESTS_DEPTH,
      )
      .option('--path <prefix>', 'only files under this directory, e.g. src/')
      .option('--language <name>', 'only this language, e.g. typescript')
      .option('--semantic', 'vector similarity only, without boosting exact symbol names')
      .option('--include-tests', 'also list test files among the files to look at')
      .option('--json', 'print the task context as JSON'),
  ).action(
    async (
      description: string,
      options: {
        files: number;
        depth: number;
        path?: string;
        language?: string;
        semantic?: boolean;
        includeTests?: boolean;
        json?: boolean;
        index?: string;
      },
    ) => {
      try {
        const { store, graph, embeddings } = deps.createRuntime(options.index);
        const result = await getTaskContext(store, graph, embeddings, {
          query: description,
          files: options.files,
          depth: options.depth,
          mode: options.semantic ? 'semantic' : 'hybrid',
          ...(options.path === undefined ? {} : { path: options.path }),
          ...(options.language === undefined ? {} : { language: options.language }),
          ...(options.includeTests ? { includeTests: true } : {}),
        });
        io.out((options.json ? JSON.stringify(result, null, 2) : formatTaskContext(result)) + '\n');
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('tests')
      .description('List the test files to run after changing files')
      .argument('[files...]', 'changed paths relative to the indexed root, e.g. src/auth.ts')
      .option(
        '--changed [ref]',
        'take the changed files from git: against HEAD, or against the merge base with <ref>',
      )
      .option('--root <path>', 'indexed repository root, used with --changed', '.')
      .option(
        '--depth <n>',
        `import levels to follow, 1 to ${MAX_TESTS_DEPTH}`,
        parseTestsDepth,
        DEFAULT_TESTS_DEPTH,
      )
      .option('--json', 'print the affected tests as JSON'),
  ).action(
    async (
      files: string[],
      options: {
        changed?: string | true;
        root: string;
        depth: number;
        json?: boolean;
        index?: string;
      },
    ) => {
      try {
        const gitMode = options.changed !== undefined;
        if (gitMode && files.length > 0) {
          throw new Error('pass files or --changed, not both.');
        }
        if (!gitMode && files.length === 0) {
          throw new Error('pass the changed files or use --changed to take them from git.');
        }
        let paths = files;
        if (gitMode) {
          const ref = options.changed === true ? undefined : options.changed;
          paths = await deps.changedFiles(options.root, ref);
          if (paths.length === 0) {
            io.out(
              options.json
                ? JSON.stringify(
                    { changed: [], tests: [], total: 0, truncated: false, skipped: [] },
                    null,
                    2,
                  ) + '\n'
                : `No changed files compared to ${ref ?? 'HEAD'}.\n`,
            );
            return;
          }
          if (paths.length > MAX_CHANGED_FILES) {
            throw new Error(
              `git reports ${paths.length} changed files; at most ${MAX_CHANGED_FILES} are allowed. Pass a closer ref or list the files.`,
            );
          }
        }
        const { store, graph } = deps.createRuntime(options.index);
        const result = await getAffectedTests(store, graph, {
          paths,
          depth: options.depth,
          ...(gitMode ? { skipUnknown: true } : {}),
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatAffectedTests(result)) + '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('unused')
      .description('List functions and methods nothing in the index calls or imports by name')
      .option('--path <prefix>', 'only report files under this directory prefix, e.g. src/')
      .option('--language <lang>', 'only report this language, e.g. typescript')
      .option('--include-tests', 'also report symbols in test files')
      .option('--json', 'print the unused symbols as JSON'),
  ).action(
    async (options: {
      path?: string;
      language?: string;
      includeTests?: boolean;
      json?: boolean;
      index?: string;
    }) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const result = await getUnusedSymbols(store, graph, {
          ...(options.path === undefined ? {} : { pathPrefix: options.path }),
          ...(options.language === undefined ? {} : { language: options.language }),
          ...(options.includeTests === true ? { includeTests: true } : {}),
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatUnusedSymbols(result)) + '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('orphans')
      .description('List source files that no other indexed file imports')
      .option('--path <prefix>', 'only report files under this directory prefix, e.g. src/')
      .option('--language <lang>', 'only report this language, e.g. typescript')
      .option('--include-tests', 'also report test files')
      .option('--json', 'print the unimported files as JSON'),
  ).action(
    async (options: {
      path?: string;
      language?: string;
      includeTests?: boolean;
      json?: boolean;
      index?: string;
    }) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const result = await getUnimportedFiles(store, graph, {
          ...(options.path === undefined ? {} : { pathPrefix: options.path }),
          ...(options.language === undefined ? {} : { language: options.language }),
          ...(options.includeTests === true ? { includeTests: true } : {}),
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatUnimportedFiles(result)) + '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('hubs')
      .description('Rank files by how many other files import them, with their transitive reach')
      .option('--path <prefix>', 'only report files under this directory prefix, e.g. src/')
      .option('--language <lang>', 'only report this language, e.g. typescript')
      .option('--include-tests', 'count imports from test files and report test files')
      .option('--limit <n>', `how many files to report, 1-${MAX_HUB_LIMIT}`, parseHubLimit)
      .option('--json', 'print the hub files as JSON'),
  ).action(
    async (options: {
      path?: string;
      language?: string;
      includeTests?: boolean;
      limit?: number;
      json?: boolean;
      index?: string;
    }) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const result = await getHubFiles(store, graph, {
          ...(options.path === undefined ? {} : { pathPrefix: options.path }),
          ...(options.language === undefined ? {} : { language: options.language }),
          ...(options.includeTests === true ? { includeTests: true } : {}),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        });
        io.out((options.json ? JSON.stringify(result, null, 2) : formatHubFiles(result)) + '\n');
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('boundaries')
      .description(
        'Check the import links against the "boundaries" rules in repolens.json (exit code 1 on violations)',
      )
      .option('--path <prefix>', 'only check files under this directory prefix, e.g. src/')
      .option('--include-tests', 'check imports from test files too')
      .option('--json', 'print the result as JSON'),
  ).action(
    async (options: { path?: string; includeTests?: boolean; json?: boolean; index?: string }) => {
      try {
        const rules = projectConfig?.boundaries;
        if (rules === undefined || rules.length === 0) {
          io.err(`error: ${NO_BOUNDARY_RULES_MESSAGE}\n`);
          process.exitCode = 2;
          return;
        }
        const { store, graph } = deps.createRuntime(options.index);
        const result = await getBoundaryViolations(store, graph, {
          rules,
          ...(options.path === undefined ? {} : { pathPrefix: options.path }),
          ...(options.includeTests === true ? { includeTests: true } : {}),
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatBoundaryViolations(result)) +
            '\n',
        );
        if (result.total > 0) process.exitCode = 1;
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('hotspots')
      .description(
        'Rank files by how often git changed them, weighted by how many files import them',
      )
      .option('--root <path>', 'indexed repository root', '.')
      .option('--since <date>', 'only commits newer than this, e.g. "6 months ago" or 2026-01-01')
      .option('--path <prefix>', 'only report files under this directory prefix, e.g. src/')
      .option('--language <lang>', 'only report this language, e.g. typescript')
      .option('--include-tests', 'count imports from test files and report test files')
      .option('--limit <n>', `how many files to report, 1-${MAX_HOTSPOT_LIMIT}`, parseHotspotLimit)
      .option('--json', 'print the hotspots as JSON'),
  ).action(
    async (options: {
      root: string;
      since?: string;
      path?: string;
      language?: string;
      includeTests?: boolean;
      limit?: number;
      json?: boolean;
      index?: string;
    }) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const churn = await deps.fileChurn(
          options.root,
          options.since === undefined ? {} : { since: options.since },
        );
        const result = await getChangeHotspots(store, graph, {
          churn,
          ...(options.since === undefined ? {} : { since: options.since }),
          ...(options.path === undefined ? {} : { pathPrefix: options.path }),
          ...(options.language === undefined ? {} : { language: options.language }),
          ...(options.includeTests === true ? { includeTests: true } : {}),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatChangeHotspots(result)) + '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('cochange')
      .description(
        'Find files that git usually changes in the same commits but that have no import link between them',
      )
      .option('--root <path>', 'indexed repository root', '.')
      .option('--since <date>', 'only commits newer than this, e.g. "6 months ago" or 2026-01-01')
      .option(
        '--path <prefix>',
        'only report pairs with a file under this directory prefix, e.g. src/',
      )
      .option(
        '--language <lang>',
        'only report pairs with a file in this language, e.g. typescript',
      )
      .option('--include-tests', 'count test files and report pairs with them')
      .option('--include-linked', 'also report pairs where one file imports the other')
      .option(
        '--min-together <n>',
        `fewest commits a pair must share, at least 2 (default ${DEFAULT_MIN_TOGETHER})`,
        parseMinTogether,
      )
      .option(
        '--min-coupling <x>',
        `lowest coupling from 0 to 1 (default ${DEFAULT_MIN_COUPLING})`,
        parseMinScore,
      )
      .option(
        '--limit <n>',
        `how many pairs to report, 1-${MAX_COCHANGE_LIMIT}`,
        parseCoChangeLimit,
      )
      .option('--json', 'print the pairs as JSON'),
  ).action(
    async (options: {
      root: string;
      since?: string;
      path?: string;
      language?: string;
      includeTests?: boolean;
      includeLinked?: boolean;
      minTogether?: number;
      minCoupling?: number;
      limit?: number;
      json?: boolean;
      index?: string;
    }) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const commits = await commitFiles(
          options.root,
          options.since === undefined ? {} : { since: options.since },
        );
        const result = await getCoChangePairs(store, graph, {
          commits,
          ...(options.since === undefined ? {} : { since: options.since }),
          ...(options.path === undefined ? {} : { pathPrefix: options.path }),
          ...(options.language === undefined ? {} : { language: options.language }),
          ...(options.includeTests === true ? { includeTests: true } : {}),
          ...(options.includeLinked === true ? { includeLinked: true } : {}),
          ...(options.minTogether === undefined ? {} : { minTogether: options.minTogether }),
          ...(options.minCoupling === undefined ? {} : { minCoupling: options.minCoupling }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatCoChangePairs(result)) + '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('changes')
      .description(
        'List the symbols changed in the working tree (or since the merge base with <ref>) and how many files call them',
      )
      .argument('[ref]', 'branch or commit to compare against the merge base of; default HEAD')
      .option('--root <path>', 'indexed repository root', '.')
      .option('--path <path>', 'only this file or directory, e.g. src/auth.ts or src/')
      .option('--language <lang>', 'only files in this language, e.g. typescript')
      .option('--include-tests', 'also report changed test files')
      .option('--json', 'print the changed symbols as JSON'),
  ).action(
    async (
      ref: string | undefined,
      options: {
        root: string;
        path?: string;
        language?: string;
        includeTests?: boolean;
        json?: boolean;
        index?: string;
      },
    ) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const diffs = await deps.diffHunks(options.root, ref);
        const result = await getChangedSymbols(store, graph, {
          diffs,
          base: ref ?? 'HEAD',
          readFile: workingTreeReader(options.root),
          readBaseFile: deps.baseFileReader(options.root, ref),
          ...(options.path === undefined ? {} : { path: options.path }),
          ...(options.language === undefined ? {} : { language: options.language }),
          ...(options.includeTests === true ? { includeTests: true } : {}),
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatChangedSymbols(result)) + '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('review')
      .description(
        'One review page for the working tree (or since the merge base with <ref>): changed symbols that other files call, changed types and methods that other files extend or override, changed files by importers, and the tests to run',
      )
      .argument('[ref]', 'branch or commit to compare against the merge base of; default HEAD')
      .option('--root <path>', 'indexed repository root', '.')
      .option('--path <path>', 'only this file or directory, e.g. src/auth.ts or src/')
      .option('--language <lang>', 'only files in this language, e.g. typescript')
      .option('--include-tests', 'also report changed test files')
      .option(
        '--depth <n>',
        `import levels to follow for affected tests, 1 to ${MAX_TESTS_DEPTH}`,
        parseTestsDepth,
        DEFAULT_TESTS_DEPTH,
      )
      .option(
        '--limit <n>',
        `how many called symbols and files to list, 1 to ${MAX_REVIEW_LIMIT}`,
        parseReviewLimit,
        DEFAULT_REVIEW_LIMIT,
      )
      .option('--json', 'print the review summary as JSON'),
  ).action(
    async (
      ref: string | undefined,
      options: {
        root: string;
        path?: string;
        language?: string;
        includeTests?: boolean;
        depth: number;
        limit: number;
        json?: boolean;
        index?: string;
      },
    ) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const diffs = await deps.diffHunks(options.root, ref);
        const result = await getReviewSummary(store, graph, {
          diffs,
          base: ref ?? 'HEAD',
          readFile: workingTreeReader(options.root),
          readBaseFile: deps.baseFileReader(options.root, ref),
          depth: options.depth,
          limit: options.limit,
          ...(options.path === undefined ? {} : { path: options.path }),
          ...(options.language === undefined ? {} : { language: options.language }),
          ...(options.includeTests === true ? { includeTests: true } : {}),
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatReviewSummary(result)) + '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('untested')
      .description(
        'Functions and methods changed in the working tree (or since the merge base with <ref>) that no test calls, and those tests call only by name',
      )
      .argument('[ref]', 'branch or commit to compare against the merge base of; default HEAD')
      .option('--root <path>', 'indexed repository root', '.')
      .option('--path <path>', 'only this file or directory, e.g. src/auth.ts or src/')
      .option('--language <lang>', 'only files in this language, e.g. typescript')
      .option(
        '--depth <n>',
        `import levels to follow from a test file to the changed file, 1 to ${MAX_TESTS_DEPTH}`,
        parseTestsDepth,
        DEFAULT_TESTS_DEPTH,
      )
      .option(
        '--limit <n>',
        `how many symbols to list per section, 1 to ${MAX_UNTESTED_LIMIT}`,
        parseUntestedLimit,
        DEFAULT_UNTESTED_LIMIT,
      )
      .option('--json', 'print the result as JSON'),
  ).action(
    async (
      ref: string | undefined,
      options: {
        root: string;
        path?: string;
        language?: string;
        depth: number;
        limit: number;
        json?: boolean;
        index?: string;
      },
    ) => {
      try {
        const { store, graph } = deps.createRuntime(options.index);
        const diffs = await deps.diffHunks(options.root, ref);
        const result = await getUntestedChanges(store, graph, {
          diffs,
          base: ref ?? 'HEAD',
          readFile: workingTreeReader(options.root),
          readBaseFile: deps.baseFileReader(options.root, ref),
          depth: options.depth,
          limit: options.limit,
          ...(options.path === undefined ? {} : { path: options.path }),
          ...(options.language === undefined ? {} : { language: options.language }),
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatUntestedChanges(result)) + '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('experts')
      .description(
        'Show who wrote and maintains a file or directory, ranked by commits from git history',
      )
      .argument(
        '[path]',
        'indexed file or directory, e.g. src/auth.ts or src/; default the whole index',
      )
      .option('--root <path>', 'indexed repository root', '.')
      .option('--since <date>', 'only commits newer than this, e.g. "6 months ago" or 2026-01-01')
      .option('--language <lang>', 'only count files in this language, e.g. typescript')
      .option('--include-tests', 'count test files too')
      .option(
        '--limit <n>',
        `how many authors to report, 1-${MAX_EXPERTS_LIMIT}`,
        parseExpertsLimit,
      )
      .option('--json', 'print the experts as JSON'),
  ).action(
    async (
      path: string | undefined,
      options: {
        root: string;
        since?: string;
        language?: string;
        includeTests?: boolean;
        limit?: number;
        json?: boolean;
        index?: string;
      },
    ) => {
      try {
        const { store } = deps.createRuntime(options.index);
        const commits = await authorCommits(
          options.root,
          options.since === undefined ? {} : { since: options.since },
        );
        const result = await getFileExperts(store, {
          commits,
          ...(options.since === undefined ? {} : { since: options.since }),
          ...(path === undefined ? {} : { path }),
          ...(options.language === undefined ? {} : { language: options.language }),
          ...(options.includeTests === true ? { includeTests: true } : {}),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        });
        io.out((options.json ? JSON.stringify(result, null, 2) : formatFileExperts(result)) + '\n');
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('similar')
      .description(
        'Find code elsewhere in the index that is similar to a file or one of its symbols',
      )
      .argument('<file>', 'indexed path relative to the indexed root, e.g. src/auth.ts')
      .option('--symbol <name>', 'compare only this symbol, e.g. AuthService.login')
      .option('--scope <prefix>', 'only return matches under this directory prefix, e.g. src/')
      .option('--language <lang>', 'only return matches of this language, e.g. typescript')
      .option('--include-same-file', 'also return matches inside the file itself')
      .option(
        '--limit <n>',
        `how many matches to return, 1-${MAX_SIMILAR_LIMIT}`,
        parseSimilarLimit,
      )
      .option('--min-score <x>', 'lowest similarity to report, 0 to 1 (default 0.8)', parseMinScore)
      .option('--json', 'print the matches as JSON'),
  ).action(
    async (
      file: string,
      options: {
        symbol?: string;
        scope?: string;
        language?: string;
        includeSameFile?: boolean;
        limit?: number;
        minScore?: number;
        json?: boolean;
        index?: string;
      },
    ) => {
      try {
        const { store } = deps.createRuntime(options.index);
        const result = await findSimilarCode(store, {
          path: file,
          ...(options.symbol === undefined ? {} : { symbol: options.symbol }),
          ...(options.scope === undefined ? {} : { scope: options.scope }),
          ...(options.language === undefined ? {} : { language: options.language }),
          ...(options.includeSameFile === true ? { includeSameFile: true } : {}),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
          ...(options.minScore === undefined ? {} : { minScore: options.minScore }),
        });
        io.out((options.json ? JSON.stringify(result, null, 2) : formatSimilarCode(result)) + '\n');
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('duplicates')
      .description('Find groups of near-duplicate code across the index')
      .option('--path <prefix>', 'only compare chunks under this directory prefix, e.g. src/')
      .option('--language <lang>', 'only compare chunks of this language, e.g. typescript')
      .option('--include-tests', 'also compare chunks of test files')
      .option(
        '--min-score <x>',
        'lowest similarity of a pair, 0 to 1 (default 0.95)',
        parseMinScore,
      )
      .option(
        '--limit <n>',
        `how many groups to return, 1-${MAX_DUPLICATE_GROUPS}`,
        parseDuplicateLimit,
      )
      .option('--json', 'print the groups as JSON'),
  ).action(
    async (options: {
      path?: string;
      language?: string;
      includeTests?: boolean;
      minScore?: number;
      limit?: number;
      json?: boolean;
      index?: string;
    }) => {
      try {
        const { store } = deps.createRuntime(options.index);
        const result = await findDuplicateCode(store, {
          ...(options.path === undefined ? {} : { pathPrefix: options.path }),
          ...(options.language === undefined ? {} : { language: options.language }),
          ...(options.includeTests === true ? { includeTests: true } : {}),
          ...(options.minScore === undefined ? {} : { minScore: options.minScore }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        });
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatDuplicateCode(result)) + '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('outline')
      .description('List the symbols of a file or of every indexed file under a directory')
      .argument(
        '[path]',
        'file or directory, e.g. src/auth or src/auth.ts; default the whole index',
      )
      .option('--language <lang>', 'only this language, e.g. typescript')
      .option('--kind <kinds>', `only these kinds, comma separated: ${OUTLINE_KINDS.join(', ')}`)
      .option('--json', 'print the outline as JSON'),
  ).action(
    async (
      target: string | undefined,
      options: { language?: string; kind?: string; json?: boolean; index?: string },
    ) => {
      try {
        const kinds = options.kind === undefined ? undefined : parseOutlineKinds(options.kind);
        const { store } = deps.createRuntime(options.index);
        const input: SymbolOutlineInput = {
          ...(target === undefined ? {} : { path: target }),
          ...(options.language === undefined ? {} : { language: options.language }),
          ...(kinds === undefined ? {} : { kinds }),
        };
        const result = await getSymbolOutline(store, input);
        io.out(
          (options.json ? JSON.stringify(result, null, 2) : formatSymbolOutline(result)) + '\n',
        );
      } catch (error) {
        fail(io, error);
      }
    },
  );

  withIndexOption(
    program
      .command('cycles')
      .description('List groups of files that import each other in a ring')
      .option('--path <prefix>', 'only report cycles touching this directory prefix, e.g. src/')
      .option('--json', 'print the import cycles as JSON'),
  ).action(async (options: { path?: string; json?: boolean; index?: string }) => {
    try {
      const { store, graph } = deps.createRuntime(options.index);
      const result = await getImportCycles(store, graph, {
        ...(options.path === undefined ? {} : { pathPrefix: options.path }),
      });
      io.out((options.json ? JSON.stringify(result, null, 2) : formatImportCycles(result)) + '\n');
    } catch (error) {
      fail(io, error);
    }
  });

  program
    .command('init')
    .description(
      'Write repolens.json (and with --mcp a Claude Code .mcp.json entry) so this project gets its own index',
    )
    .argument('[path]', 'project directory', '.')
    .option('--index <name>', 'index name (default: the directory name)')
    .option('--mcp', 'also add the repolens server to .mcp.json')
    .option(
      '--http [port]',
      `with --mcp, connect to a shared \`repolens serve --http --project\` instead of starting a server (default port ${DEFAULT_HTTP_PORT})`,
      parsePort,
    )
    .option('--force', 'overwrite an existing repolens.json or "repolens" server entry')
    .action((target: string, options: InitCommandOptions) => {
      try {
        if (options.http !== undefined && !options.mcp) throw new Error('--http needs --mcp.');
        const index = validateIndexName(options.index ?? defaultIndexName(target));
        const result = initProject({
          dir: target,
          index,
          ...(options.mcp ? { mcp: true } : {}),
          ...(options.http === undefined
            ? {}
            : { httpPort: options.http === true ? DEFAULT_HTTP_PORT : options.http }),
          ...(options.force ? { force: true } : {}),
        });
        io.out(formatInitResult(result, index));
      } catch (error) {
        fail(io, error);
      }
    });

  program
    .command('indexes')
    .description('List the indexes in Qdrant')
    .action(async () => {
      try {
        io.out(formatIndexes(await deps.listIndexes()));
      } catch (error) {
        fail(io, error);
      }
    });

  program
    .command('drop')
    .description('Delete an index (its chunks and its graph)')
    .argument('<name>', 'index to delete')
    .option('--yes', 'confirm the deletion')
    .action(async (name: string, options: { yes?: boolean }) => {
      try {
        validateIndexName(name);
        if (!options.yes) {
          io.err(`This deletes index "${name}" and its graph. Run again with --yes to confirm.\n`);
          process.exitCode = 1;
          return;
        }
        const dropped = await deps.dropIndex(name);
        if (!dropped.chunks && !dropped.graph) {
          io.err(`No index named "${name}".\n`);
          process.exitCode = 1;
          return;
        }
        io.out(`Dropped index "${name}".\n`);
      } catch (error) {
        fail(io, error);
      }
    });

  program
    .command('doctor')
    .description('Check Node, Qdrant and the embedding provider configuration')
    .action(async () => {
      const results = await runDoctor();
      io.out(formatDoctor(results));
      if (results.some((r) => r.status === 'fail')) process.exitCode = 1;
    });

  // Subcommands inherit output config and exit override from the parent.
  program.commands.forEach((cmd) => cmd.copyInheritedSettings(program));
  return program;
}

export async function main(argv: string[], io: Io = defaultIo): Promise<void> {
  const program = buildProgram(io);
  try {
    await program.parseAsync(argv);
  } catch (error) {
    if (error instanceof CommanderError) {
      // Commander already printed the message and set the exit code.
      return;
    }
    throw error;
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  await main(process.argv);
}
