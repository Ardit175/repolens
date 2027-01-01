# repolens plan

Goal: index a codebase into embeddings and a symbol graph so LLMs can search and navigate it fast, shipped as an MCP server.

Decisions behind this plan are in DECISIONS.md. Runs work top to bottom.

## Needs Ardit

### Cloud network policy blocks Azure OpenAI
The Azure variables are now set in the cloud environment, but the policy proxy answers 403 for `zk-lms.openai.azure.com`, so the smoke test and the real-repo benchmark still cannot run (the local model is blocked too). What do you want?
- A (recommended): add `*.openai.azure.com` to the allowed domains in the cloud environment's network policy. A later run then ticks the smoke test and records a benchmark on a small open-source repo.
- B: run `repolens bench` yourself on your machine and paste the table into docs/benchmarks.md.
- C: allow huggingface.co instead so the local model can be used.

Answer:

### npm publish needs a token
M7 wants `@ardit175/repolens` published to npm. How do you want to do it?
- A (recommended): create an npm automation token and add it as the GitHub repo secret `NPM_TOKEN`. A later run then adds a publish step to the release workflow, so each release-please release publishes itself.
- B: publish by hand from your machine with `npm publish --access public` after each release.
- C: do not publish to npm for now.

Answer:

## Milestones

### M0 Engineering foundation
- [x] CI, lint, format, typecheck, coverage, build, `npm pack --dry-run`, `npm run check`, PR template, Dependabot, gitleaks and CodeQL, PR title check, ARCHITECTURE.md
- [x] v0.1.0 released (tag `repolens-v0.1.0`); `release-as` removed from release-please-config.json
- [x] Workflow files pushed (no longer blocked) (see Needs Ardit if the push is rejected)
- [x] Pre-commit hooks
- [x] Release workflow (release-please); cut v0.1.0 by merging its release PR when M1 is released
- [x] docker-compose.yml for Qdrant
- [x] Benchmark script (`repolens bench`, docs/benchmarks.md). The MCP contract test exists in src/mcp/server.test.ts and src/mcp/stdio.test.ts; fixture repos exist in test/fixtures
- [x] Fix: the PR title check failed to start on every PR (`startup_failure`), so titles were not checked. It is now one shell step on `pull_request` with no third-party action
- [x] Dependency vulnerability scan: CI, the weekly Security workflow and `npm run check` run `npm audit --omit=dev --audit-level=high`

### M1 Scaffold
- [x] TypeScript project on Node 22 (ESM, strict), package `@ardit175/repolens` with a `repolens` bin, ESLint, Prettier, Vitest with coverage
- [x] `repolens index <path>` CLI command (commander) with `--help` and clear errors
- [x] File walker that respects `.gitignore` (nested files too), skips binaries and large files, has a configurable max size
- [x] Language detection by extension and shebang
- [x] GitHub Actions CI: lint, typecheck and tests on Node 22 and 24
- [x] README with a quick start

### M2 Chunking (TS/JS, Python, C#)
- [x] Parser layer on web-tree-sitter (WASM grammars) with one adapter per language (TS/JS, Python and C# adapters)
- [x] Function-, method- and class-level chunks for TypeScript/JavaScript (TS, TSX, JS, JSX)
- [x] Same for Python
- [x] Same for C#
- [x] Chunk metadata: path, language, symbol name, symbol kind, parent symbol, line range and content hash. Fallback chunking for unsupported files
- [x] Fixture-based tests per language (TS/JS, Python, C#)

### M3 Embeddings and storage
- [x] `EmbeddingProvider` interface with Azure OpenAI (`text-embedding-3-small` deployment) and local transformers.js providers, `auto` selection, and batching with retry/backoff
- [x] `VectorStore` interface with a Qdrant implementation and an in-memory implementation for tests (the Qdrant integration tests run in CI against a service container, and ran locally against real Qdrant on 2026-11-16)
- [x] `docker-compose.yml` for Qdrant plus a `repolens doctor` check
- [x] Incremental re-index by chunk id (path, start line, content hash) (only changed or removed files are touched)
- [x] `repolens search "<query>"` with path/language filters and readable output
- [ ] Opt-in Azure smoke test (`RUN_SMOKE=1`): the test file exists in src/embeddings/smoke.test.ts but has not been run against real Azure; tick it after a run with the key

### M4 MCP server
- [x] `repolens serve` (stdio) on @modelcontextprotocol/sdk
- [x] Tools `search_code`, `get_symbol`, `list_files` and `file_context`, with input schemas and tests through an in-process MCP client (plus a real stdio process test)
- [x] Setup docs for Claude Desktop and Claude Code (README)

### M5 Symbol graph
- [x] Extract imports and call references for TS/JS, Python and C#
- [x] Store the graph (edges, in a second Qdrant collection), updated incrementally with the index (the real-Qdrant graph test runs first in CI)
- [x] MCP tools `find_references` and `call_graph` (with depth limit)

### M6 Map
- [x] `repolens map` writes a self-contained interactive HTML graph of modules and dependencies (filter, search and zoom)

### M7 Polish
- [ ] README demo GIF
- [ ] Run the benchmark on a real open-source repo and record it in docs/benchmarks.md (blocked: needs an embedding provider, see Needs Ardit). The `repolens bench` command and method are done
- [ ] npm publish setup for `@ardit175/repolens` (needs an npm token: ask under Needs Ardit when it's reached)
- [x] docs/ folder covering configuration, providers, tools and architecture

### M8 More languages (after M7)
- [x] Java chunking and symbol graph (classes, records, interfaces, enums, methods, constructors; imports and calls). Methods inside enums and interfaces are not chunked separately, the whole type is one chunk
- [x] Go chunking and symbol graph (functions, methods with the receiver type as parent, structs, interfaces and other types; imports and calls)
- [x] Rust chunking and symbol graph (functions, impl and trait-impl methods with the implemented type as parent, structs, unions, enums, traits, type aliases; `use` imports and calls). A trait is one chunk, so default methods are not chunked separately; macro invocations are not calls
- [x] Ruby chunking and symbol graph (classes and modules, methods, `def self.x` singleton methods with the enclosing type as parent; `require`/`require_relative` imports and calls). A type chunk ends before its first method or nested type. Not chunked: constants, `attr_*`, `class << self` bodies, methods defined in blocks. Bare identifiers without arguments are not calls
- [x] PHP chunking and symbol graph (classes, interfaces, traits, enums, methods, functions; `use` and `require`/`include` imports, function, method and `new` calls). A type chunk ends before its first method; items in `namespace` blocks are top level
- [x] Kotlin chunking and symbol graph (classes incl. data/sealed, enum classes, interfaces, objects and companion objects, functions and member functions with the nearest type as parent; imports and calls). A type chunk ends before its first member function or nested type
- [x] Swift chunking and symbol graph (classes, structs, enums, actors, protocols, extensions named after the extended type, functions, methods, `init` and `deinit`; imports and calls). A type chunk ends before its first member function or nested type; a protocol is one chunk; properties and subscripts are not chunked; Swift module imports are not linked on the map
- [x] C chunking and symbol graph (functions, structs, unions, enums, `typedef struct {...} Name;` named after the typedef; `#include` imports and calls). `.h` files are treated as C, so C++ headers are chunked as C; `#if`/`#ifdef` contents count as top level; prototypes and function-pointer typedefs are not chunked
- [x] Scala chunking and symbol graph (classes, case classes, traits, objects, package objects, `def` methods and functions; imports and calls). A trait is one chunk; a type chunk ends before its first member def or nested type; Scala 3 `enum`, `extension` and `given` are not supported because the bundled grammar is older and cannot parse them
- [x] C++ chunking and symbol graph (functions, classes, structs, unions, enums incl. `enum class`, templates with their `template<...>` header, methods in the class body or as `Type::method` outside it with the type as parent; `#include` imports and calls incl. member, qualified, template and `new T` calls). Extensions `.cpp .cc .cxx .hpp .hh .hxx`; `.h` stays C. A type chunk ends before its first method or nested type; namespaces, `extern "C"` and `#if` are top level; `std::` calls are not recorded; an out-of-class `ns::f()` gets parent `ns`

### M9 Map coverage
- [x] Link imports on the map for C/C++ (`#include` relative, root, unique suffix), Ruby (`require`/`require_relative`), PHP (`use` PSR-4 style and `require`), Java/Kotlin/Scala (class paths under any source root, static imports, wildcard packages), Go (packages of modules declared in indexed `go.mod` files) and Rust (`crate::`, `self::`, `super::` paths to module files). Kotlin top-level function imports, C# namespaces and Swift modules stay unresolved because the file cannot be found from the name

### M10 Developer workflow
- [x] Watch mode: `repolens watch <path>` and `repolens serve --watch <path>` rerun the incremental index pass after file changes (debounced, never two passes at once, `.git` ignored), so the MCP tools answer from current code while you edit
- [x] Hybrid search: `search`, `search_code` and `bench` rank exact symbol-name matches (identifiers such as `parseConfig`, `load_settings`, `AuthService.login`, or a one-word query) ahead of semantic hits; `--semantic` / `mode: "semantic"` turns it off
- [x] Review fix: hybrid search name lookups filter by path, language and parent in the store (`ChunkQuery`), so the per-name limit no longer cuts off a filtered match
- [x] Review fix: watch mode ignores `node_modules` and gitignored paths (`loadIgnoreFilter`, reloaded after each pass)
- [x] Review fix: a failed fs watcher is restarted with a catch-up pass (at most 3 times); then `watch` and `serve --watch` log the error and exit 1
- [x] Named indexes: `--index <name>` (or `REPOLENS_INDEX`, default `repolens`) picks a Qdrant collection pair `<name>` and `<name>_graph` for `index`, `search`, `watch`, `serve`, `map` and `bench --qdrant`; `repolens indexes` lists them and `repolens drop <name> --yes` deletes one, so a second repository no longer wipes the first and a provider switch needs no volume wipe
- [x] Index status: the `index_status` MCP tool and `repolens status [--json]` show the index name, provider and stored vector size, file, chunk and per-language counts, symbol graph size, watcher passes and last pass time (with `serve --watch`), and warnings for an empty index, a vector size mismatch or a failed watcher pass

### M11 Navigation
- [x] File dependencies: the `file_dependencies` MCP tool and `repolens deps <file> [--direction] [--depth] [--json]` list the indexed files a file imports and the files that import it (breadth first up to 5 levels, with line, module and the file each one was reached via) plus the file's unresolved imports, using the map's path-based resolvers through a shared `loadFileLinks`
- [x] Change impact: the `change_impact` MCP tool and `repolens impact <file> [--symbol] [--depth] [--json]` list what a change to a file or one of its symbols can reach: files that import it (direct, or transitive up to 5 levels with the file it was reached via) and files that call its symbols, each call site with line and enclosing symbol. Callers that do not import the file are labelled name-only, because call targets are matched by name
- [x] Affected tests: the `affected_tests` MCP tool and `repolens tests <files...> [--depth] [--json]` list the test files to run after changing files: tests that are changed, import a changed file (up to 5 levels, with the via file), call its symbols (name-only when there is no import) or follow a naming convention (`foo.test.ts`, `test_foo.py`, `FooTest.java`, `foo_test.go`, ...; only the nearest matches by directory), each with its reasons and ranked by the strongest one
- [x] Review fix: affected tests read the change impact uncut (`unbounded: true`, no per-level or 100-file cap), so test importers that sort after the first 100 files are no longer dropped
- [x] Tests from git: `repolens tests --changed [ref] [--root <path>]` takes the changed files from git (working tree against `HEAD`, or against the merge base with `ref`, plus untracked files); unindexed changed files are listed as skipped
- [x] Review fix: when a changed file is itself a test, name-only call reasons are skipped (its helpers such as `write` or `run` share names with other tests); calls backed by an import still count
- [x] Unused symbols: the `unused_symbols` MCP tool and `repolens unused [--path] [--language] [--include-tests] [--json]` list functions and methods that no call or named import in the index refers to (self-calls do not count; test files and implicitly called names such as `main`, constructors, dunders and Go `TestXxx` are left out), as dead-code candidates matched by name, at most 200
- [x] Import cycles: the `import_cycles` MCP tool and `repolens cycles [--path] [--json]` list groups of indexed files that import each other in a ring (strongly connected components of the resolved file import graph), each with one shortest loop and the line and module of every import in it, largest first, at most 50
- [x] Review fix: Python `from pkg import mod` (and `from .pkg import mod`) links to the submodule file `pkg/mod.py` or `pkg/mod/__init__.py` when one is indexed, and to the package otherwise, so the map, deps and cycles see that link
- [x] Unimported files: the `unimported_files` MCP tool and `repolens orphans [--path] [--language] [--include-tests] [--json]` list TS/JS, Python, Ruby, Go and C/C++ header files that no other indexed file imports, as dead-file candidates with their own import count, at most 200. Test files and entry points (`main`, `index`, `cli`, `__init__`, `bin/`, `scripts/`, `examples/`, `*.config.*`, Go packages with a `main.go`) are left out; JVM, PHP, Rust, C#, Swift and C/C++ sources are skipped and counted, because their files are used without a path-resolvable import
- [x] Review (bug): `repolens tests --changed` misses moved files. `git diff --name-only` in `src/git.ts` reports a rename under its new path only, which is not indexed yet, so the old indexed path and its tests are never looked at. Add `--no-renames` to the diff, with a git test for `git mv`
- [x] Review (bug): Python `from config import settings` links to an unrelated `x/config/settings.py` when the real module is a plain `config.py`, because `src/map/resolve.ts` tries the submodule suffix match before the module. Resolve the module first and only prefer a submodule inside the resolved package directory (`pkg/__init__.py`), with a test for that case

### M12 Overview
- [x] Symbol outline: the `symbol_outline` MCP tool and `repolens outline [path] [--language] [--kind] [--json]` list the symbols of one file or of every indexed file under a directory (kind and line range, no code), with members nested under their class, at most 200 files and 500 symbols
- [x] Hub files: the `hub_files` MCP tool and `repolens hubs [--path] [--language] [--include-tests] [--limit] [--json]` rank indexed files by how many other files import them directly, with their transitive reach and their own import count, as a guide to central files. Test files are left out of the counting unless asked for
- [x] Review fix: `listIndexes` fails with a 404 when a collection is dropped between listing and reading it (seen once as a flaky `indexes.integration.test.ts` run when parallel tests share one Qdrant); a vanished collection should be skipped
- [x] Review (bug): `repolens outline .` (and `--path .` on `unused`, `orphans`, `hubs` and `cycles`) finds nothing or only dot-directories, because `normalisePath` in `src/deps.ts` strips `./` but keeps a lone `.`, and the prefix checks then match only paths like `.github/`. Treat `.` as the whole index in `normalisePath`, with tests

### M13 Reuse
- [x] Similar code: the `similar_code` MCP tool and `repolens similar <file> [--symbol] [--scope] [--language] [--include-same-file] [--limit] [--min-score] [--json]` list the chunks elsewhere in the index closest in meaning to a file or one of its symbols (cosine score, the source chunk each one resembles, at most 50 source chunks and 50 matches, default min score 0.8), read from the stored vectors through the new `VectorStore.getVectors`, so no embedding call is made
- [x] Review fix: `search` and `search_code` read a path prefix as a whole directory (`src`, `./src` and `src/` all become `src/` through the shared `toDirectoryPrefix`), and the in-memory store now matches whole directories like Qdrant, checked by the store contract on both stores. `bench` takes no path filter, so it was never affected
- [x] Duplicate code: the `duplicate_code` MCP tool and `repolens duplicates [--path] [--language] [--include-tests] [--min-score] [--limit] [--json]` list groups of near-duplicate chunks (each chunk searched once from its stored vector, pairs at or above min score 0.95 joined into groups, at most 2000 chunks scanned, 50 groups and 20 members per group), as refactoring candidates. Test files and fallback file chunks are skipped by default

### M14 History
- [x] Churn hotspots: the `change_hotspots` MCP tool and `repolens hotspots [--root] [--since] [--path] [--language] [--include-tests] [--limit] [--json]` rank indexed files by non-merge commits × (direct importers + 1), with lines changed and last change date, from `git log --numstat` (`fileChurn` in `src/git.ts`, newest 5000 commits, renames not followed). The MCP tool reads git from the checkout given by `serve --root <path>` or `serve --watch <path>` and returns an error result without one
- [x] Co-change pairs: the `co_change_pairs` MCP tool and `repolens cochange [--root] [--since] [--path] [--language] [--include-tests] [--include-linked] [--min-together] [--min-coupling] [--limit] [--json]` list pairs of indexed files that changed together in at least 3 non-merge commits with coupling (shared commits / commits touching either, Jaccard) of at least 0.5 and no direct import link between them, as hidden coupling candidates (`commitFiles` in `src/git.ts`, newest 5000 commits, renames not followed, commits touching more than 50 indexed files skipped, test files left out by default)
- [x] File experts: the `file_experts` MCP tool and `repolens experts [path] [--root] [--since] [--language] [--include-tests] [--limit] [--json]` rank the authors of an indexed file or directory by non-merge commits that touched it, then lines changed, with commit share, lines, first and last change, bus factor and the count of single-author files (`authorCommits` in `src/git.ts`, newest 5000 commits, renames not followed, commits touching more than 50 indexed files skipped, test files left out by default, names from `.mailmap`, emails never read)

### M15 Review
- [x] Changed symbols: the `changed_symbols` MCP tool and `repolens changes [ref] [--root] [--path] [--language] [--include-tests] [--json]` map the git diff of the working tree (against `HEAD`, or the merge base with `ref`, plus untracked files; `diffHunks` in `src/git.ts` reads `git diff -U0 --no-renames`) onto the indexed symbols: each changed line goes to the innermost symbol chunk containing it, symbols are added, modified or removed (a deleted file that is still indexed), each with its changed lines and name-matched call sites from other files. A file whose indexed chunks differ from the file on disk is marked out of date. At most 100 files and 300 symbols; test files skipped by default. Symbols removed from a file that still exists are named too (see the next item)
- [x] Removed symbols: `changed_symbols` and `repolens changes` also name the symbols deleted from a file that still exists. The base version (HEAD or the merge base, `baseFileReader` in `src/git.ts` via `git show`) is chunked, old symbols with a removed line (`FileDiff.removed`, base-side ranges) are matched with the current ones as a multiset by kind, parent and name, and each removed one is listed with its base line range (`in base`), removed lines and name-matched call sites. A renamed symbol is the new name plus the old name removed; a symbol moved within the file is not removed
- [x] Review summary: the `review_summary` MCP tool and `repolens review [ref] [--root] [--path] [--language] [--include-tests] [--depth] [--limit] [--json]` give one review page for a diff: the changed symbols other files call (most calling files first), the changed files ranked by direct non-test importers, and the test files to run (`getAffectedTests` over every indexed changed file passing the filters, changed tests always included), plus stale and unindexed files. File links are loaded once and shared through the new `AffectedTestsInput.links`. At most 50 changed files are looked up and 50 tests listed; `--limit` (1 to 50, default 10) cuts the symbol and file lists
- [x] Untested changes: the `untested_changes` MCP tool and `repolens untested [ref] [--root] [--path] [--language] [--depth] [--limit] [--json]` take the added and modified functions and methods of the diff in non-test files and split them into tested (a test file that imports the file within `depth` levels, or a Go test in the same directory, calls the name), called by tests only by name (no import found) and untested (no test calls the name). Lists are ranked by calling files, then changed lines; `--limit` 1 to 50, default 20. M15 is complete
- [x] Review fix: `diffHunks` passes `--src-prefix=a/ --dst-prefix=b/`, so `diff.noprefix`, `diff.mnemonicPrefix` or custom `diff.srcPrefix`/`diff.dstPrefix` in the user's git config no longer break the parsed paths of changed_symbols, review_summary, untested_changes and their CLI commands (tested in `src/git.test.ts`, including a path with a space)

### M16 Context
- [x] Symbol context: the `symbol_context` MCP tool and `repolens context <name> [--path] [--depth] [--limit] [--json]` give everything needed before editing one symbol in one call: its code, the names it calls (each resolved to a definition in the same file, a directly imported file, by name only, or unresolved), the call sites that call it (same file, from an importer within `depth` levels, or by name only; tests and recursion left out) and the test files that call it (imported or by name only). `Parent.name` and `--path` pick one definition; a name defined in several files asks for a path
- [x] File brief: the `file_brief` MCP tool and `repolens brief <file> [--depth] [--limit] [--json]` give what to know before editing one file in one call: its symbols with how many other files call each (importing files, name-only files and test files counted as distinct files), its direct imports and unresolved imports, its direct importers (plus the count within `depth` levels and of test importers) and the test files to run with the strongest reason. Composed from `getChangeImpact`, `getFileDependencies` and `getAffectedTests` over links loaded once; `limit` 1 to 50 (default 20) per list, at most 200 symbols
- [x] Task context: the `task_context` MCP tool and `repolens task <description> [--files] [--depth] [--path] [--language] [--semantic] [--include-tests] [--json]` give where to start for a task described in plain words: the best matching files (hybrid search over 50 hits, grouped by file in rank order, 1 to 20 files, default 5) with up to 5 matched symbols each and their direct importer and import counts, the import links between those files, and the tests to run for them (`getAffectedTests`, at most 10). Test files are left out of the files unless asked for. M16 is complete

### M17 Project control
- [x] `.repolensignore`: the walker and the watch filter read a `.repolensignore` in every directory next to `.gitignore` (same syntax, applied after the `.gitignore` in the same directory, so its patterns win there and `!` re-includes gitignored files). Editing one starts a watch pass
- [x] MCP prompts: `review_change` (optional `ref`, `focus`), `start_task` (`task`, optional `path`) and `before_editing` (`file`) run `review_summary`, `task_context` and `file_brief` and return one user message with instructions and the real tool output, so Claude Code offers them as `/mcp__repolens__<name>` slash commands. Tool errors (no `--root`, unknown file, blank argument) reach the client as MCP errors
- [x] Project config: a `repolens.json` (`index`, `maxFileSize`; unknown keys are errors) found by walking up from the command's directory (`index`/`watch`/`serve --watch` path, else the current directory) to the git root, applied in one commander `preAction` hook. Index precedence: `--index`, `REPOLENS_INDEX`, `repolens.json`, `repolens`. `repolens init [path] [--index] [--mcp] [--force]` writes it (index named after the directory) and with `--mcp` merges a `repolens serve --watch .` server into Claude Code's `.mcp.json`, never overwriting different content without `--force`. M17 is complete

### M18 Architecture guard
- [x] Call path: the `call_path` MCP tool and `repolens callpath <from> <to> [--path] [--max-depth] [--limit] [--json]` list the shortest chains of calls from one symbol to another (breadth first over call edges, `from` resolved like `symbol_context`, `maxDepth` 1 to 8 default 5, up to `limit` 1 to 10 default 3 distinct shortest paths, at most 5000 names visited), each hop with its call site and where the callee is defined. Nodes are bare names because calls are matched by name; no path is a normal result
- [x] Import boundaries: a `boundaries` key in `repolens.json` (up to 100 rules `{ from, disallow, allow?, description? }`, whole-directory prefixes, validated by hand) checked by `repolens boundaries [--path] [--include-tests] [--json]` (exit 1 on violations, 2 without rules, so it can gate CI) and the `boundary_violations` MCP tool (rules read by `serve` at start). Each violation has the rule, importing file, line, module and imported file; at most 500 listed; a rule whose `from` matches no indexed file gets a typo warning. M18 is complete
- [x] Review fix: `call_path` ran one store query per visited name (up to 5000, which timed out on CI). `findEdges` now accepts several callers in `from`, so the search runs one query per level, at most 8

### M19 Shared server
- [x] MCP over HTTP: `repolens serve --http [port] [--host <host>]` serves every tool and prompt over stateless Streamable HTTP at `/mcp` (default `127.0.0.1:7420`), so several clients share one process, watcher and embedding model. Host and Origin checks, an optional bearer token from `REPOLENS_HTTP_TOKEN` that is mandatory beyond loopback, tested with the MCP client SDK against a real process
- [x] Several projects on one server: `repolens serve --http --project <path>` (repeatable, up to 20) indexes, watches and serves each project at `/mcp/<index>` with its own `repolens.json` and one shared embedding model; `/mcp` alone answers 404 when it would be ambiguous. `repolens init --mcp --http [port]` writes the matching HTTP entry to `.mcp.json` with the token as a variable reference. Tested end to end against real Qdrant with two watched projects. M19 is complete
- [x] Review fix: `serve --watch` ignored `maxFileSize` from `repolens.json`, so it indexed files that `index` and `watch` skip

### M20 Lean server
- [x] Tool selection: `repolens serve --tools <names>` and a `tools` key in `repolens.json` serve only the named MCP tools or groups (`core`, `context`, `graph`, `review`, `audit`, `history`, `all`), per project with `--project`; `repolens tools [names] [--json]` lists every tool by group with its definition size and the estimated token cost of a selection. All 28 definitions are about 7,400 tokens, `core,review` about 2,200. M20 is complete

### M21 Type relationships
- [x] Type hierarchy: the symbol graph records inheritance (`inherit` edges: extends, implements, mixins, traits, Rust `impl Trait for Type`, Swift extensions) for every supported language that has it, and the `type_hierarchy` MCP tool and `repolens hierarchy <name> [--path] [--direction] [--depth] [--limit] [--json]` list what a type extends or implements and what extends or implements it, up to 10 levels, each tied to its definition through the file's imports. `find_references` lists subtypes too. Not recorded because the bundled grammars cannot parse them: C# primary-constructor classes with a base, Kotlin `fun interface` and annotated supertypes, C++ classes with an export macro. Go interfaces are satisfied implicitly, so Go has no edges
- [x] Method implementations: the `method_implementations` MCP tool and `repolens implementations <Type.method> [--path] [--depth] [--limit] [--json]` list the methods in subtypes that implement or override a method, the base methods it overrides, and the subtypes without their own version
- [x] Subtypes in change impact: `change_impact`, `file_brief` and `review_summary` count the files whose types directly extend or implement a changed type, so a changed interface shows its implementers even without a call. `affected_tests` picks test fakes that implement a changed interface
- [x] Review fix: `method_implementations` listed a subtype as an implementation when a field initializer only calls a free function with the method's name. `declares` in `src/implementations.ts` accepts any name followed by `(`, so with `Shape.area` abstract, `class Broken extends Shape { size = area(this); }` is reported as `Broken.area (declared only)` instead of under "Subtypes without their own area" (same for `size = area(1)` in a Python class). A name on the right of `=` (also when the value starts on the next line) or `return` no longer counts as a declaration

### M22 Sharper type links
- [x] Renamed imports: `import { A as B }` (and the Python, Kotlin, Scala, Rust, PHP and C# forms) is resolved in `type_hierarchy`, `method_implementations` and `change_impact`. Only the renamed import's own module is followed, so a second type with the original name is not picked. `find_references` lists the import under the original name with its alias. Not resolved: default imports, names renamed by a re-export, C# `global using` aliases from another file and a Rust `impl` whose own type is renamed
- [x] C# partial classes: `type_hierarchy` and `method_implementations` treat all parts of a partial class, struct, record or interface as one type, matched by full name (namespace, outer types, number of type parameters), and list the other parts. An index built by an older version needs one `repolens index` run. Not joined: `symbol_context` still asks for a path, and two projects with the same full name are not told apart
- [x] Overrides in change impact: `change_impact` and `review_summary` name the methods in other files that implement or override a changed method, at any inheritance depth, including removed methods in the review. Constructors are left out. M22 is complete

### M23 Precise symbols
- [x] One-line types: `class Base { void Run() { } }` keeps the class and its method. Symbols on exactly the same lines are numbered (`ordinal`) and the number is part of the chunk id only from the second one on, so all other ids stay the same. Such a file was also embedded again on every run, because its ids never matched the stored ones; that is fixed too. A changed line that holds several symbols lists all of them in `changed_symbols`
- [x] Interface methods in change impact: `change_impact --symbol Shape.area` finds a method that the interface only declares, with its callers and the implementations in other files. Properties stay unknown symbols. Not found: a declaration that comes after the first method with a body in a class, because the class chunk ends there (see M24)
- [x] Partial classes in `symbol_context`: a C# partial type is described with the code, calls, callers and tests of all its parts; `path` picks one part. M23 is complete

### M24 Whole types
- [x] Members after the first method: what a type declares below its first method or nested type (a C# property after the constructor, a C++ pure virtual after an inline method, a Ruby constant) is kept in chunks of kind `members`, in every language with class bodies. Search finds them, `get_symbol` and `symbol_context` show them with their type, `change_impact` and `method_implementations` find methods declared there, and a changed line in them counts as a change of the type. TypeScript decorators now belong to the method below them (`@Get('/users')` was in no chunk). Needs one `repolens index` run, which embeds only the files that have such code
- [x] Types nested in an interface: Java and C# interfaces are searched for nested types, which get their own chunks with the interface as parent
- [x] Partial methods in `symbol_context`: a method written in several parts of one C# partial type is described with the code, calls, callers and tests of all its places. M24 is complete

### M25 Exact edges
- [ ] Trailing comments: in `int count; // note` directly above a method, the comment is taken for the method's own, so the field line lands in the method's chunk instead of with the type. Only a comment that starts its line should count as leading (every `startRowWithComments`)
- [ ] Deleted members: when a diff deletes a whole run of members (the only property below the constructor), `changed_symbols` counts it as a line outside symbols instead of a change of the type, so `review_summary` does not show the subtypes
- [ ] Wrapped methods: Ruby `private def x` and methods in `class << self`, Java compact record constructors, and Python methods inside an `if` in a class are kept as members but are not symbols that can be looked up
- [ ] Rust `impl` constants and associated types: they are in no chunk, because an `impl` block has none of its own
