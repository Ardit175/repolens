import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { MAX_CHANGED_FILES, MAX_TESTS_DEPTH } from '../affected-tests.js';
import { DEFAULT_BRIEF_LIMIT, MAX_BRIEF_LIMIT } from '../brief.js';
import {
  DEFAULT_CALL_PATH_DEPTH,
  DEFAULT_CALL_PATH_LIMIT,
  MAX_CALL_PATH_DEPTH,
  MAX_CALL_PATH_LIMIT,
} from '../callpath.js';
import {
  DEFAULT_HIERARCHY_DEPTH,
  DEFAULT_HIERARCHY_LIMIT,
  MAX_HIERARCHY_DEPTH,
  MAX_HIERARCHY_LIMIT,
} from '../hierarchy.js';
import {
  DEFAULT_IMPLEMENTATIONS_DEPTH,
  DEFAULT_IMPLEMENTATIONS_LIMIT,
  MAX_IMPLEMENTATIONS_LIMIT,
} from '../implementations.js';
import { DEFAULT_CONTEXT_LIMIT, MAX_CONTEXT_LIMIT } from '../context.js';
import { MAX_DEPS_DEPTH } from '../deps.js';
import { DEFAULT_MIN_COUPLING, DEFAULT_MIN_TOGETHER, MAX_COCHANGE_LIMIT } from '../cochange.js';
import { MAX_HOTSPOT_LIMIT } from '../hotspots.js';
import { MAX_HUB_LIMIT } from '../hubs.js';
import { DEFAULT_EXPERTS_LIMIT, MAX_EXPERTS_LIMIT } from '../experts.js';
import { MAX_IMPACT_DEPTH } from '../impact.js';
import { OUTLINE_KINDS } from '../outline.js';
import { MAX_DUPLICATE_GROUPS } from '../duplicates.js';
import { DEFAULT_REVIEW_LIMIT, MAX_REVIEW_LIMIT } from '../review.js';
import { DEFAULT_UNTESTED_LIMIT, MAX_UNTESTED_LIMIT } from '../untested.js';
import { MAX_SIMILAR_LIMIT } from '../similar.js';
import { DEFAULT_TASK_FILES, MAX_TASK_FILES } from '../task.js';
import type { Runtime } from '../runtime.js';
import { TOOL_NAMES } from '../toolsets.js';
import { registerPrompts } from './prompts.js';
import {
  affectedTests,
  callGraph,
  changeHotspots,
  changedSymbols,
  coChangePairs,
  callPath,
  changeImpact,
  fileContext,
  fileDependencies,
  fileExperts,
  findReferences,
  getSymbol,
  hubFiles,
  importCycles,
  indexStatus,
  listFiles,
  MAX_GRAPH_DEPTH,
  MAX_LIST_LIMIT,
  MAX_REFERENCE_LIMIT,
  MAX_SEARCH_RESULTS,
  reviewSummary,
  untestedChanges,
  searchCode,
  duplicateCode,
  similarCode,
  symbolContext,
  fileBrief,
  symbolOutline,
  taskContext,
  ToolError,
  typeHierarchy,
  methodImplementations,
  boundaryViolations,
  unimportedFiles,
  unusedSymbols,
} from './tools.js';

/** Runs a tool and turns failures into an MCP error result, so the model sees what went wrong. */
async function respond(run: () => Promise<string>): Promise<CallToolResult> {
  try {
    return { content: [{ type: 'text', text: await run() }] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!(error instanceof ToolError)) process.stderr.write(`repolens: tool failed: ${message}\n`);
    return { isError: true, content: [{ type: 'text', text: message }] };
  }
}

export function createServer(runtime: Runtime, version: string): McpServer {
  const server = new McpServer({ name: 'repolens', version });
  const served: readonly string[] = runtime.tools ?? TOOL_NAMES;
  /** A tool left out by the selection is not listed, and calling it anyway says it is disabled. */
  const registerTool: McpServer['registerTool'] = (name, config, handler) => {
    const tool = server.registerTool(name, config, handler);
    if (!served.includes(name)) tool.disable();
    return tool;
  };

  registerTool(
    'search_code',
    {
      description:
        'Search the indexed codebase. Identifiers in the query (for example parseConfig or AuthService.login) are matched against symbol names first, then the closest functions, methods and classes by meaning follow, each with its code.',
      inputSchema: {
        query: z.string().min(1).describe('What to look for, in plain language'),
        limit: z.number().int().min(1).max(MAX_SEARCH_RESULTS).optional().describe('Result count'),
        path: z.string().optional().describe('Only files under this directory, e.g. "src/"'),
        language: z.string().optional().describe('Only this language, e.g. "typescript"'),
        mode: z
          .enum(['hybrid', 'semantic'])
          .optional()
          .describe(
            'hybrid (default) ranks exact symbol-name matches first; semantic uses vector similarity only',
          ),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => searchCode(runtime, input)),
  );

  registerTool(
    'get_symbol',
    {
      description:
        'Returns the code of a function, method, class or type by exact name. Use "Class.method" to be precise.',
      inputSchema: {
        name: z.string().min(1).describe('Symbol name, e.g. "login" or "AuthService.login"'),
        path: z.string().optional().describe('Restrict to one file'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => getSymbol(runtime, input)),
  );

  registerTool(
    'list_files',
    {
      description: 'Lists the files in the index, optionally under a directory.',
      inputSchema: {
        path: z.string().optional().describe('Only paths starting with this prefix, e.g. "src/"'),
        limit: z.number().int().min(1).max(MAX_LIST_LIMIT).optional().describe('Maximum paths'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => listFiles(runtime, input)),
  );

  registerTool(
    'file_context',
    {
      description: 'Shows one indexed file as an outline of its symbols followed by their code.',
      inputSchema: { path: z.string().min(1).describe('Path relative to the indexed root') },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => fileContext(runtime, input)),
  );

  registerTool(
    'find_references',
    {
      description:
        'Lists every import of, call to and subtype of a name, with file, line and the calling symbol (a subtype reads "base type of X"). Matches by name only, not by type.',
      inputSchema: {
        name: z.string().min(1).describe('Function, method or class name, e.g. "login"'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_REFERENCE_LIMIT)
          .optional()
          .describe('Maximum references, default 50'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => findReferences(runtime, input)),
  );

  registerTool(
    'call_graph',
    {
      description:
        'Shows who calls a function (callers) or what it calls (callees) as an indented tree. Matches by name only.',
      inputSchema: {
        name: z.string().min(1).describe('Function or method name, e.g. "login"'),
        direction: z.enum(['callers', 'callees']).optional().describe('Default "callers"'),
        depth: z
          .number()
          .int()
          .min(1)
          .max(MAX_GRAPH_DEPTH)
          .optional()
          .describe('Levels, default 2'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => callGraph(runtime, input)),
  );

  registerTool(
    'file_dependencies',
    {
      description:
        'Shows which indexed files a file imports and which files import it, with the line and module of each import and the unresolved imports of the file itself. Links are resolved by path only, so packages, C# namespaces and Swift modules are not linked.',
      inputSchema: {
        path: z.string().min(1).describe('Path relative to the indexed root, e.g. "src/auth.ts"'),
        direction: z
          .enum(['imports', 'importers', 'both'])
          .optional()
          .describe('imports = what it imports, importers = who imports it; default "both"'),
        depth: z
          .number()
          .int()
          .min(1)
          .max(MAX_DEPS_DEPTH)
          .optional()
          .describe('Levels to follow, default 1'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => fileDependencies(runtime, input)),
  );

  registerTool(
    'change_impact',
    {
      description:
        'Shows what a change to a file or one of its symbols can reach: the files that import it (up to depth levels), the files with types that directly extend or implement its types, the methods that override its methods, and the files that call its symbols, grouped as direct, transitive, subtype, override and name-only. Name-only callers match by symbol name and may be unrelated.',
      inputSchema: {
        path: z.string().min(1).describe('Path relative to the indexed root, e.g. "src/auth.ts"'),
        symbol: z
          .string()
          .optional()
          .describe(
            'Limit the calls, subtypes and overrides to one symbol of the file, e.g. "AuthService.login"; methods of an interface work too',
          ),
        depth: z
          .number()
          .int()
          .min(1)
          .max(MAX_IMPACT_DEPTH)
          .optional()
          .describe('Import levels to follow, default 1'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => changeImpact(runtime, input)),
  );

  registerTool(
    'affected_tests',
    {
      description:
        'Lists the test files to run after changing one or more files: tests that import a changed file (directly or through other files), extend or implement its types (fakes), call its symbols, are named after it (foo.test.ts, test_foo.py, FooTest.java, foo_test.go, ...), or are changed themselves, each with the reasons it was picked. Name-only callers may be unrelated.',
      inputSchema: {
        paths: z
          .array(z.string().min(1))
          .min(1)
          .max(MAX_CHANGED_FILES)
          .describe('Changed paths relative to the indexed root, e.g. ["src/auth.ts"]'),
        depth: z
          .number()
          .int()
          .min(1)
          .max(MAX_TESTS_DEPTH)
          .optional()
          .describe('Import levels to follow, default 3'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => affectedTests(runtime, input)),
  );

  registerTool(
    'unused_symbols',
    {
      description:
        'Lists functions and methods that no call and no named import in the index refers to, as candidates for dead code. Test files are skipped unless include_tests is set (their calls still count as uses), and names that frameworks call implicitly (main, constructors, __init__, Go Test functions, ...) are never listed. Matching is by name only: a same-named symbol elsewhere counts as a use, while dynamic dispatch, callbacks passed by reference and callers outside the index are invisible, so results can be false positives.',
      inputSchema: {
        path: z
          .string()
          .min(1)
          .optional()
          .describe('Only report files under this directory, e.g. "src/"'),
        language: z.string().optional().describe('Only report this language, e.g. "typescript"'),
        include_tests: z
          .boolean()
          .optional()
          .describe('Also report symbols in test files, default false'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => unusedSymbols(runtime, input)),
  );

  registerTool(
    'import_cycles',
    {
      description:
        'Lists groups of indexed files that import each other in a ring, directly or through other files. Each group comes with one shortest import loop and the line of every import in it, largest group first, at most 50. Import resolution is by path, so packages, C# namespaces and Swift modules are not linked and cycles through them are not shown.',
      inputSchema: {
        path: z
          .string()
          .min(1)
          .optional()
          .describe('Only report cycles that touch a file under this directory, e.g. "src/"'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => importCycles(runtime, input)),
  );

  registerTool(
    'unimported_files',
    {
      description:
        'Lists indexed source files that no other indexed file imports, as candidates for dead files, at most 200. Each line shows how many imports the file itself makes. Test files are skipped unless include_tests is set (their imports still count as uses), and entry points that are run rather than imported (main, index, cli, app, server, __init__, bin/, scripts/, examples/, *.config.* files, Go packages with a main.go) are never listed. Only TS/JS, Python, Ruby, Go and C/C++ headers are checked; JVM, PHP, Rust, C#, Swift and C/C++ sources are left out and counted as skipped. Import resolution is by path, so files reached through packages, dynamic imports or framework conventions can show up here: candidates, not proof.',
      inputSchema: {
        path: z
          .string()
          .min(1)
          .optional()
          .describe('Only report files under this directory, e.g. "src/"'),
        language: z.string().optional().describe('Only report this language, e.g. "typescript"'),
        include_tests: z.boolean().optional().describe('Also report test files, default false'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => unimportedFiles(runtime, input)),
  );

  registerTool(
    'hub_files',
    {
      description:
        'Ranks indexed files by how many other files import them directly, each with its transitive reach (files that depend on it through any chain of imports) and how many files it imports itself, at most 100. Use it as a guide to the central files: read them first to understand a codebase, and change them carefully. Test files are not counted and not listed unless include_tests is set. Import resolution is by path, so files used through packages, C# namespaces or Swift modules have lower counts than they should.',
      inputSchema: {
        path: z
          .string()
          .min(1)
          .optional()
          .describe('Only report files under this directory, e.g. "src/"; counting stays global'),
        language: z
          .string()
          .min(1)
          .optional()
          .describe('Only report this language, e.g. "typescript"'),
        include_tests: z
          .boolean()
          .optional()
          .describe('Count imports from test files and report test files, default false'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_HUB_LIMIT)
          .optional()
          .describe(`How many files to report, 1-${MAX_HUB_LIMIT}, default 20`),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => hubFiles(runtime, input)),
  );

  registerTool(
    'boundary_violations',
    {
      description:
        'Checks the import links against the architecture rules declared under "boundaries" in repolens.json (for example "src/ui must not import src/db") and lists every import that breaks one, with the importing file and line, the imported file and the rule, at most 500. Use it before or after a change to make sure it respects the layering. Test files are not checked as importers unless include_tests is set. Import resolution is by path, so imports through packages, C# namespaces or Swift modules are not seen. Returns an error with instructions when the server has no rules.',
      inputSchema: {
        path: z
          .string()
          .min(1)
          .optional()
          .describe('Only check importing files under this directory, e.g. "src/"'),
        include_tests: z
          .boolean()
          .optional()
          .describe('Also check imports made by test files, default false'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => boundaryViolations(runtime, input)),
  );

  registerTool(
    'change_hotspots',
    {
      description:
        'Ranks indexed files by how often git changed them (non-merge commits and lines, optionally since a date), weighted by how many indexed files import them directly (score = commits × (importers + 1)), at most 100. Use it to find code that changes often and that much of the codebase depends on: likely places for bugs, merge conflicts and refactoring. Needs the server to be started with --root <path> or --watch <path> so it can read git history. Test files are not counted unless include_tests is set.',
      inputSchema: {
        since: z
          .string()
          .min(1)
          .max(100)
          .refine((value) => !value.startsWith('-'), 'must not start with "-"')
          .optional()
          .describe(
            'Only commits newer than this, e.g. "6 months ago" or "2026-01-01"; default all',
          ),
        path: z
          .string()
          .min(1)
          .optional()
          .describe('Only report files under this directory, e.g. "src/"; counting stays global'),
        language: z
          .string()
          .min(1)
          .optional()
          .describe('Only report this language, e.g. "typescript"'),
        include_tests: z
          .boolean()
          .optional()
          .describe('Count imports from test files and report test files, default false'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_HOTSPOT_LIMIT)
          .optional()
          .describe(`How many files to report, 1-${MAX_HOTSPOT_LIMIT}, default 20`),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => changeHotspots(runtime, input)),
  );

  registerTool(
    'co_change_pairs',
    {
      description:
        'Finds pairs of indexed files that git usually changes in the same commits but that have no import link between them: candidates for hidden coupling (shared data formats, config, copy-pasted logic, conventions). Ranked by the number of shared commits, then by coupling (shared commits / commits that touched either file, Jaccard), at most 100. Commits that change more than 50 indexed files are ignored. Needs the server to be started with --root <path> or --watch <path> so it can read git history. Test files are not counted unless include_tests is set; pairs where one file imports the other are left out unless include_linked is set.',
      inputSchema: {
        since: z
          .string()
          .min(1)
          .max(100)
          .refine((value) => !value.startsWith('-'), 'must not start with "-"')
          .optional()
          .describe(
            'Only commits newer than this, e.g. "6 months ago" or "2026-01-01"; default all',
          ),
        path: z
          .string()
          .min(1)
          .optional()
          .describe('Only report pairs with a file under this directory, e.g. "src/"'),
        language: z
          .string()
          .min(1)
          .optional()
          .describe('Only report pairs with a file in this language, e.g. "typescript"'),
        include_tests: z
          .boolean()
          .optional()
          .describe('Count test files and report pairs with them, default false'),
        include_linked: z
          .boolean()
          .optional()
          .describe(
            'Also report pairs where one file imports the other, marked as such, default false',
          ),
        min_together: z
          .number()
          .int()
          .min(2)
          .optional()
          .describe(
            `Fewest commits a pair must share, at least 2, default ${DEFAULT_MIN_TOGETHER}`,
          ),
        min_coupling: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe(`Lowest coupling from 0 to 1, default ${DEFAULT_MIN_COUPLING}`),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_COCHANGE_LIMIT)
          .optional()
          .describe(`How many pairs to report, 1-${MAX_COCHANGE_LIMIT}, default 20`),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => coChangePairs(runtime, input)),
  );

  registerTool(
    'file_experts',
    {
      description:
        'Finds who wrote and maintains an indexed file or directory (the whole index by default) from git history: authors ranked by non-merge commits that touched it, then lines changed, with share of commits, files touched, lines added and deleted, and first and last change, plus the bus factor (fewest authors covering more than half the commits) and how many changed files have a single author. Useful to know whom to ask or who should review. Commits that change more than 50 indexed files are ignored and renames are not followed. Test files are left out unless include_tests is set (a test file asked for directly is always counted). Author names are as mapped by .mailmap, no emails are shown. Needs the server to be started with --root <path> or --watch <path> so it can read git history. At most 50 authors.',
      inputSchema: {
        path: z
          .string()
          .min(1)
          .optional()
          .describe(
            'An indexed file or directory, e.g. "src/auth.ts" or "src/"; default the whole index',
          ),
        since: z
          .string()
          .min(1)
          .max(100)
          .refine((value) => !value.startsWith('-'), 'must not start with "-"')
          .optional()
          .describe(
            'Only commits newer than this, e.g. "6 months ago" or "2026-01-01"; default all',
          ),
        language: z
          .string()
          .min(1)
          .optional()
          .describe('Only count files in this language, e.g. "typescript"'),
        include_tests: z.boolean().optional().describe('Count test files too, default false'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_EXPERTS_LIMIT)
          .optional()
          .describe(
            `How many authors to report, 1-${MAX_EXPERTS_LIMIT}, default ${DEFAULT_EXPERTS_LIMIT}`,
          ),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => fileExperts(runtime, input)),
  );

  registerTool(
    'changed_symbols',
    {
      description:
        'Lists the functions, methods and classes changed in the working tree (or since the merge base with a branch) with whether each was added, modified or removed and how many other files call it. Use it to review a change or to decide what to check before committing. Reads git, so the server needs --root <path> or --watch <path>, and the index should be current (serve --watch) for the line ranges to match. Calls match by name only. Test files are left out unless includeTests is set. At most 100 files and 300 symbols.',
      inputSchema: {
        ref: z
          .string()
          .min(1)
          .max(200)
          .refine((value) => !value.startsWith('-'), 'must not start with "-"')
          .optional()
          .describe(
            'Compare against the merge base of this branch or commit and HEAD, e.g. "main"; default HEAD (uncommitted changes)',
          ),
        path: z
          .string()
          .min(1)
          .optional()
          .describe('Only this file or directory, e.g. "src/auth.ts" or "src/"; default all'),
        language: z
          .string()
          .min(1)
          .optional()
          .describe('Only files in this language, e.g. "typescript"'),
        includeTests: z.boolean().optional().describe('Include changed test files, default false'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => changedSymbols(runtime, input)),
  );

  registerTool(
    'review_summary',
    {
      description:
        'One review page for a pending change (the working tree, or since the merge base with a branch): the changed symbols that other files call (most callers first), the changed types that other files extend or implement, the changed methods that other files override, the changed files ranked by how many files import them, and the test files to run. Use it before committing or when reviewing a branch. Reads git, so the server needs --root <path> or --watch <path>, and the index should be current (serve --watch). Calls match by name only. Test files are left out of the symbol lists unless includeTests is set, but changed test files are still listed under the tests to run.',
      inputSchema: {
        ref: z
          .string()
          .min(1)
          .max(200)
          .refine((value) => !value.startsWith('-'), 'must not start with "-"')
          .optional()
          .describe(
            'Compare against the merge base of this branch or commit and HEAD, e.g. "main"; default HEAD (uncommitted changes)',
          ),
        path: z
          .string()
          .min(1)
          .optional()
          .describe('Only this file or directory, e.g. "src/auth.ts" or "src/"; default all'),
        language: z
          .string()
          .min(1)
          .optional()
          .describe('Only files in this language, e.g. "typescript"'),
        includeTests: z.boolean().optional().describe('Include changed test files, default false'),
        depth: z
          .number()
          .int()
          .min(1)
          .max(MAX_TESTS_DEPTH)
          .optional()
          .describe(`Import levels to follow for affected tests, 1-${MAX_TESTS_DEPTH}, default 3`),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_REVIEW_LIMIT)
          .optional()
          .describe(
            `How many called symbols and files to list, 1-${MAX_REVIEW_LIMIT}, default ${DEFAULT_REVIEW_LIMIT}`,
          ),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => reviewSummary(runtime, input)),
  );

  registerTool(
    'untested_changes',
    {
      description:
        'Lists the functions and methods changed in the working tree (or since the merge base with a branch) that no test calls, and those that tests call only by name without importing their file. Use it before committing to see what a change leaves untested. Reads git, so the server needs --root <path> or --watch <path>, and the index should be current (serve --watch). Calls match by name only. At most 50 per list.',
      inputSchema: {
        ref: z
          .string()
          .min(1)
          .max(200)
          .refine((value) => !value.startsWith('-'), 'must not start with "-"')
          .optional()
          .describe(
            'Compare against the merge base of this branch or commit and HEAD, e.g. "main"; default HEAD (uncommitted changes)',
          ),
        path: z
          .string()
          .min(1)
          .optional()
          .describe('Only this file or directory, e.g. "src/auth.ts" or "src/"; default all'),
        language: z
          .string()
          .min(1)
          .optional()
          .describe('Only files in this language, e.g. "typescript"'),
        depth: z
          .number()
          .int()
          .min(1)
          .max(MAX_TESTS_DEPTH)
          .optional()
          .describe(
            `Import levels to follow from a test file to the changed file, 1-${MAX_TESTS_DEPTH}, default 3`,
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_UNTESTED_LIMIT)
          .optional()
          .describe(
            `How many symbols to list per section, 1-${MAX_UNTESTED_LIMIT}, default ${DEFAULT_UNTESTED_LIMIT}`,
          ),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => untestedChanges(runtime, input)),
  );

  registerTool(
    'symbol_context',
    {
      description:
        'Gives everything needed before editing one symbol in a single call: its code, the symbols it calls (and where they are defined), the places that call it, and the tests that call it. Use it instead of chaining get_symbol, find_references and affected_tests. Pass "Class.method" or a path when the name is defined in several places. A C# partial class is shown with all its parts, and a method written in several of them with all its places. Calls are matched by name, so name-only links may point at a different symbol with the same name.',
      inputSchema: {
        name: z
          .string()
          .min(1)
          .describe('Symbol name, e.g. "openDatabase", or "AuthService.login" to pick a method'),
        path: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Only the definition in this file, e.g. "src/db.ts"; needed when the name is defined in several files',
          ),
        depth: z
          .number()
          .int()
          .min(1)
          .max(MAX_TESTS_DEPTH)
          .optional()
          .describe(
            `Import levels to follow from the symbol's file to its callers and tests, 1-${MAX_TESTS_DEPTH}, default 3`,
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_CONTEXT_LIMIT)
          .optional()
          .describe(
            `How many entries to list per section, 1-${MAX_CONTEXT_LIMIT}, default ${DEFAULT_CONTEXT_LIMIT}`,
          ),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => symbolContext(runtime, input)),
  );

  registerTool(
    'file_brief',
    {
      description:
        'Gives everything to know before editing one file in a single call: its symbols with how many other files call each (split into files that import it, files that match by name only, and test files) and how many extend or implement each type, what it imports, which files import it, and which test files to run. Use it to size up a file before changing it; use file_context when you need its code and symbol_context for one symbol. Calls are matched by name, so name-only counts may include unrelated symbols with the same name.',
      inputSchema: {
        path: z.string().min(1).describe('Indexed file path, e.g. "src/auth.ts"'),
        depth: z
          .number()
          .int()
          .min(1)
          .max(MAX_TESTS_DEPTH)
          .optional()
          .describe(
            `Import levels to follow to importers and tests, 1-${MAX_TESTS_DEPTH}, default 3`,
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_BRIEF_LIMIT)
          .optional()
          .describe(
            `How many entries to list per section, 1-${MAX_BRIEF_LIMIT}, default ${DEFAULT_BRIEF_LIMIT}`,
          ),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => fileBrief(runtime, input)),
  );

  registerTool(
    'task_context',
    {
      description:
        'The place to start for a task described in plain words: in one call it gives the best matching files with the symbols that matched in each, how those files import each other, and which tests to run. Use search_code for raw hits, and file_brief or symbol_context to go deeper into one file or symbol. Test files are left out of the files to look at unless include_tests is set. Matches are semantic and name based, links are resolved by path, and test reasons come from imports or names, so name-only reasons need a check.',
      inputSchema: {
        query: z.string().min(1).describe('The task, in plain language'),
        path: z.string().optional().describe('Only files under this directory, e.g. "src/"'),
        language: z.string().optional().describe('Only this language, e.g. "typescript"'),
        mode: z
          .enum(['hybrid', 'semantic'])
          .optional()
          .describe(
            'hybrid (default) ranks exact symbol-name matches first; semantic uses vector similarity only',
          ),
        files: z
          .number()
          .int()
          .min(1)
          .max(MAX_TASK_FILES)
          .optional()
          .describe(`How many files to return, 1-${MAX_TASK_FILES}, default ${DEFAULT_TASK_FILES}`),
        depth: z
          .number()
          .int()
          .min(1)
          .max(MAX_TESTS_DEPTH)
          .optional()
          .describe(`Import levels to follow to tests, 1-${MAX_TESTS_DEPTH}, default 3`),
        include_tests: z
          .boolean()
          .optional()
          .describe('Also list test files among the files to look at, default false'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => taskContext(runtime, input)),
  );

  registerTool(
    'call_path',
    {
      description:
        'Shows how one symbol ends up calling another: the shortest chains of calls from "from" to "to", with the call site (file and line) of every step and where each callee is defined. Use it to answer "how does handleRequest reach writeAudit?" in one call instead of chaining call_graph. Pass "Class.method" or a path when "from" is defined in several places. Finding no path is a normal result, not an error. Calls are matched by name only, so a path may pass through a different symbol that shares a name.',
      inputSchema: {
        from: z
          .string()
          .min(1)
          .describe('Start symbol, e.g. "handleRequest", or "Server.handle" to pick a method'),
        to: z
          .string()
          .min(1)
          .describe('Symbol to reach, e.g. "writeAudit"; it may be defined or only called'),
        path: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Only the start definition in this file, e.g. "src/server.ts"; needed when "from" is defined in several files',
          ),
        maxDepth: z
          .number()
          .int()
          .min(1)
          .max(MAX_CALL_PATH_DEPTH)
          .optional()
          .describe(
            `Calls to follow, 1-${MAX_CALL_PATH_DEPTH}, default ${DEFAULT_CALL_PATH_DEPTH}`,
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_CALL_PATH_LIMIT)
          .optional()
          .describe(
            `How many shortest paths to list, 1-${MAX_CALL_PATH_LIMIT}, default ${DEFAULT_CALL_PATH_LIMIT}`,
          ),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => callPath(runtime, input)),
  );

  registerTool(
    'type_hierarchy',
    {
      description:
        'Shows what a class, interface, type or enum extends or implements, and what extends or implements it, several levels deep, each with its file, lines and where the relation is written. Use it before changing a base class or interface to find every implementation in one call. Pass "Parent.name" or a path when the type is defined in several places. Base types that are not indexed (library types) are listed as external. Types are matched by name, narrowed by imports, so a name-only link may be another type with that name.',
      inputSchema: {
        name: z
          .string()
          .min(1)
          .describe('Type name, e.g. "Shape", or "Outer.Inner" for a nested type'),
        path: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Only the definition in this file, e.g. "src/shapes.ts"; needed when the type is defined in several files',
          ),
        direction: z
          .enum(['supertypes', 'subtypes', 'both'])
          .optional()
          .describe('What to list, default "both"'),
        depth: z
          .number()
          .int()
          .min(1)
          .max(MAX_HIERARCHY_DEPTH)
          .optional()
          .describe(
            `Inheritance levels to follow, 1-${MAX_HIERARCHY_DEPTH}, default ${DEFAULT_HIERARCHY_DEPTH}`,
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_HIERARCHY_LIMIT)
          .optional()
          .describe(
            `Maximum entries per direction, 1-${MAX_HIERARCHY_LIMIT}, default ${DEFAULT_HIERARCHY_LIMIT}`,
          ),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => typeHierarchy(runtime, input)),
  );

  registerTool(
    'method_implementations',
    {
      description:
        'Lists the methods in subtypes that implement or override an interface or base method such as "Shape.area", the base methods it overrides, and the subtypes without their own version. Use it before changing a method signature or behaviour to find every implementation in one call. The type part may be "Outer.Inner"; pass the type\'s path when it is defined in several files. Types are matched by name, so a match may belong to another type with that name, and a subtype without its own method may inherit it or be missing it.',
      inputSchema: {
        name: z.string().min(1).describe('"Type.method", e.g. "Shape.area"'),
        path: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Only the type defined in this file, e.g. "src/shapes.ts"; needed when the type is defined in several files',
          ),
        depth: z
          .number()
          .int()
          .min(1)
          .max(MAX_HIERARCHY_DEPTH)
          .optional()
          .describe(
            `Inheritance levels to follow, 1-${MAX_HIERARCHY_DEPTH}, default ${DEFAULT_IMPLEMENTATIONS_DEPTH}`,
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_IMPLEMENTATIONS_LIMIT)
          .optional()
          .describe(
            `Maximum entries per list, 1-${MAX_IMPLEMENTATIONS_LIMIT}, default ${DEFAULT_IMPLEMENTATIONS_LIMIT}`,
          ),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => methodImplementations(runtime, input)),
  );

  registerTool(
    'similar_code',
    {
      description:
        'Finds code elsewhere in the index that is close in meaning to an indexed file or to one of its symbols, using the stored embeddings (no new embedding call), each match with its score and the part of your file it resembles. Use it before writing a new helper, to find existing code that already does the same thing, or to find copy-pasted and near-duplicate code. Matches in the file itself are left out unless include_same_file is set. Scores come from embeddings, so a high score means similar meaning, not a proven duplicate: read the match before reusing it.',
      inputSchema: {
        path: z.string().min(1).describe('Indexed file, relative to the root, e.g. "src/auth.ts"'),
        symbol: z
          .string()
          .min(1)
          .optional()
          .describe('Compare only this symbol of the file, e.g. "AuthService.login"'),
        scope: z
          .string()
          .min(1)
          .optional()
          .describe('Only return matches under this directory, e.g. "src/"'),
        language: z
          .string()
          .min(1)
          .optional()
          .describe('Only return matches of this language, e.g. "typescript"'),
        include_same_file: z
          .boolean()
          .optional()
          .describe('Also return matches inside the file itself, default false'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_SIMILAR_LIMIT)
          .optional()
          .describe(`How many matches to return, 1-${MAX_SIMILAR_LIMIT}, default 10`),
        min_score: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe('Lowest similarity to report, 0 to 1, default 0.8'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => similarCode(runtime, input)),
  );

  registerTool(
    'duplicate_code',
    {
      description:
        'Lists groups of near-duplicate chunks across the index, found from the stored embeddings (no embedding call): functions and methods whose meaning is almost identical, each group with its members and the best and weakest score inside it. Use it to find copy-pasted code and refactoring candidates. Test files are skipped unless include_tests is set, and whole-file chunks of configs and docs are ignored. Scores come from embeddings, so a high score means near-identical meaning: read the members before merging them.',
      inputSchema: {
        path: z
          .string()
          .min(1)
          .optional()
          .describe('Only compare chunks under this directory, e.g. "src/"'),
        language: z
          .string()
          .min(1)
          .optional()
          .describe('Only compare chunks of this language, e.g. "typescript"'),
        include_tests: z
          .boolean()
          .optional()
          .describe('Also compare chunks of test files, default false'),
        min_score: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe('Lowest similarity of a pair, 0 to 1, default 0.95'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_DUPLICATE_GROUPS)
          .optional()
          .describe(`How many groups to return, 1-${MAX_DUPLICATE_GROUPS}, default 20`),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => duplicateCode(runtime, input)),
  );

  registerTool(
    'symbol_outline',
    {
      description:
        'Lists the symbols (functions, methods, classes, interfaces, types, enums) of one file or of every indexed file under a directory, with kind and line range but no code, at most 200 files and 500 symbols. Methods are shown under their class. Use it for a cheap overview of a module before reading code with get_symbol or file_context.',
      inputSchema: {
        path: z
          .string()
          .optional()
          .describe(
            'A file or directory, e.g. "src/auth" or "src/auth.ts"; default the whole index',
          ),
        language: z.string().min(1).optional().describe('Only this language, e.g. "typescript"'),
        kinds: z
          .array(z.enum(OUTLINE_KINDS))
          .min(1)
          .optional()
          .describe('Only these kinds of symbol, e.g. ["class", "function"]'),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => symbolOutline(runtime, input)),
  );

  registerTool(
    'index_status',
    {
      description:
        'Shows which index this server answers from: file, chunk and language counts, the embedding provider, symbol graph size, whether a watcher keeps it fresh and when it last re-indexed, and any problems such as an empty index.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () => respond(() => indexStatus(runtime)),
  );

  registerPrompts(server, runtime);

  return server;
}

/** Serves over stdio until the client disconnects. Stdout carries protocol messages only. */
export async function serveStdio(runtime: Runtime, version: string): Promise<void> {
  await createServer(runtime, version).connect(new StdioServerTransport());
}
