# Architecture

repolens is a codebase indexing system designed to prepare source code for LLM consumption. It extracts code symbols, embeds them, and serves them through an MCP server.

## Modules

- **cli**: Command-line interface (entry point, built on commander)
- **walker**: Walks a directory, honouring nested .gitignore files and skipping binary and oversized files
- **language**: Detects a file's language from its extension or shebang
- **chunker**: `chunkFile(path, language, source)` returns symbol-level chunks (function, method, class, interface, type, enum) with path, language, name, kind, parent, line range and content hash. `parser.ts` loads tree-sitter WASM grammars once; one adapter per language extracts symbols (TS/JS, Python, C#, Java, Go, Rust, Ruby, PHP, Kotlin, Swift, C, Scala, C++); `fallback.ts` splits other files into 60-line windows
- **embeddings**: `EmbeddingProvider` converts text to vectors. `AzureEmbeddingProvider` (fetch, 1536 dims) and `LocalEmbeddingProvider` (transformers.js, 384 dims) share `embedInBatches` for batching and retry with backoff. `createEmbeddingProvider` picks one from `REPOLENS_EMBEDDINGS`
- **store**: `VectorStore` interface (upsert, deleteByPath, listIdsByPath for incremental indexing, filtered search) with `InMemoryVectorStore` for tests and `QdrantVectorStore` over the Qdrant REST API. Both pass one shared contract test; chunk ids come from `chunkId`
- **indexer**: `indexRepository` walks, chunks and embeds a directory into a store. A file is re-embedded only when its set of chunk ids (path, start line, content hash) differs from the stored set; deleted files are removed. Embedding happens before the old chunks are deleted, so a failed run leaves the previous index intact
- **watch**: `watchRepository` listens to a recursive `fs.watch` on the root and reruns an indexing pass after a quiet period (debounce). Passes never overlap: events during a pass trigger exactly one follow-up pass, `.git` changes and paths matched by `isIgnored` (the CLI passes `loadIgnoreFilter` from the walker, reloaded after each pass, so the watcher skips exactly what the walker skips) are ignored, and a failing pass goes to `onError` without stopping the watcher. A failed fs watcher is restarted with a catch-up pass, at most `MAX_WATCH_RESTARTS` (3) times, then `onFatal` runs and the CLI exits 1. `repolens watch <path>` and `repolens serve --watch <path>` use it
- **status**: `getIndexStatus` summarises an index from the `VectorStore` (stored vector size, file and chunk counts, per-language counts with `other` for unknown languages), the `GraphStore` (symbol graph file count) and the embedding provider, and adds the runtime's `WatchState` when `serve --watch` or `watch` runs. A missing collection counts as empty. It also builds the warnings (empty index, vector size mismatch with the current provider, failed last watcher pass). `formatIndexStatus` renders it for `repolens status`; the `index_status` MCP tool and the CLI both use it
- **search**: `searchIndex` embeds a query and asks the store for the nearest chunks (path and language filters). In `hybrid` mode (the default) `extractIdentifiers` pulls code-like tokens (`parseConfig`, `load_settings`, `AuthService.login`) out of the query and looks them up by exact symbol name with `findChunks`, which applies the path, language and `Class.method` parent filters in the store before its limit; name matches are ranked first (those the vector search also found, by score, then the rest), followed by the remaining vector hits. `semantic` mode skips the name lookup. `formatHits` renders hits for the terminal
- **doctor / runtime**: `runDoctor` checks Node, Qdrant and the embedding config; `createRuntime` builds the Qdrant store and embedding provider from environment variables, and picks the collections from the index name (`--index`, then `REPOLENS_INDEX`, then `repolens`)
- **indexes**: `resolveIndexName` picks the index name (option, then `REPOLENS_INDEX`, then `repolens`) and checks it against the naming rule. An index is a collection pair: `<name>` holds the chunks and `graphCollection` gives its graph collection, `<name>_graph`. `listIndexes` reports each index with its chunk count, graph file count and vector size; `dropIndex` deletes both collections of one index and reports which of them existed. The `indexes` and `drop` commands use them, and `drop` runs only with `--yes`
- **mcp**: `createServer` registers fifteen read-only tools on `@modelcontextprotocol/sdk` (`search_code`, `get_symbol`, `list_files`, `file_context`, `find_references`, `call_graph`, `index_status`, `file_dependencies`, `change_impact`, `affected_tests`, `unused_symbols`, `import_cycles`, `unimported_files`, `hub_files`, `symbol_outline`) with zod input schemas. The tool logic lives in `tools.ts` as plain functions over a `Runtime`; `server.ts` only validates input and turns failures into MCP error results. `repolens serve` connects it to stdio. Tools read chunks through `VectorStore.findChunks` (exact path and/or name), `listIdsByPath` and `search`; the two graph tools read edges through `GraphStore.findEdges`
- **graph**: `GraphStore` holds import and call edges (`GraphEdge`: path, kind, target name, optional module, enclosing symbol and line) extracted per file by tree-sitter adapters for TS/JS, Python, C#, Java, Go, Rust, Ruby, PHP, Kotlin, Swift, C, Scala and C++. `InMemoryGraphStore` and `QdrantGraphStore` share a contract test; `findEdges` does exact lookups by kind, target, from and path. Targets are names as written, not resolved, so every query is name-based
- **map**: `buildMapData` turns the index into file nodes and weighted import links. `links.ts` holds `loadFileLinks(store, graph)`, which reads the index and graph and resolves every import edge into `resolved` file-to-file links and `unresolved` edges; `buildMapData` and the deps module both use it. Each language has an `ImportResolver` (`paths.ts` holds the contract and helpers): `resolve.ts` covers TS/JS, Python, C/C++ includes, Ruby requires and PHP `use`/`require`; `resolve-modules.ts` covers Java/Kotlin/Scala class paths, Go packages and Rust `crate`/`self`/`super` paths. Resolution is by path alone against the indexed files (no disk access); Go module paths come from indexed `go.mod` files read back from the store. A resolver may return several files (a Go package, a JVM wildcard). Packages, C# namespaces and Swift modules are counted as unresolved. `renderMapHtml` renders that data as one self-contained HTML page with an inline force-directed layout, zoom, search and language filter. `repolens map` writes it to a file
- **deps**: `getFileDependencies(store, graph, { path, direction, depth })` walks the links from `loadFileLinks` breadth first, forward (imports), backward (importers) or both, up to `depth` levels (1 to 5, default 1). A file is listed once at its smallest depth, with the file it was reached via and the line and module of the first import that links them. Each level keeps at most 100 files and sets `truncated` when it drops any. An unknown path raises `UnknownFileError`, which suggests indexed paths with the same file name. `formatFileDependencies` renders the text output of `repolens deps`; `--json` prints the raw result. The MCP `file_dependencies` tool uses the same function
- **affected-tests**: `getAffectedTests(store, graph, { paths, depth? })` answers which test files to run after changing files. It calls `getChangeImpact` for each changed path and keeps the affected files that are tests (`isTestFile`: naming conventions of common languages, or a `tests`, `test`, `spec` or `__tests__` directory, never under fixture, test data or snapshot directories). It adds a `name` reason for indexed tests named after the changed file, keeping only those closest by directory. Each test carries its reasons (`changed`, `imports`, `calls`, `name`), ordered changed, direct import or caller, name, transitive import, name-only caller. At most 50 paths, depth 1 to 5 (default 3) and 200 tests; a cut or an impact limit sets `truncated`. It reads the impact with `unbounded: true`, so the per-level and 100-file caps of `file_dependencies` and `change_impact` never hide a test. With `skipUnknown` (used by `repolens tests --changed`) unindexed paths go to `skipped` instead of raising. `formatAffectedTests` renders the text output of `repolens tests`; `--json` prints the raw result. The MCP `affected_tests` tool uses the same function
- **unused**: `getUnusedSymbols(store, graph, { pathPrefix?, language?, includeTests? })` lists the functions and methods that no call edge and no named import edge (both from `loadFileLinks`) targets by name. Calls from inside the symbol itself do not count, so recursion alone leaves it unused. The filters only limit what is reported; usage is counted over the whole index. Test files (`isTestFile`) are not reported unless `includeTests`, but their calls still count. Names that frameworks or the language call implicitly (`main`, constructors, `__init__` and other dunders, `toString`, Go `TestXxx` and so on) are never reported. Symbols are ordered by path then line and cut at 200; `total` and `truncated` report the cut. Matching is by name only, so results are candidates, not proof. `formatUnusedSymbols` renders the text output of `repolens unused`; `--json` prints the raw result. The MCP `unused_symbols` tool uses the same function
- **orphans**: `getUnimportedFiles(store, graph, { pathPrefix?, language?, includeTests?, links? })` lists indexed files that are the target of no resolved import in `loadFileLinks`. Only languages used through a path-resolved import are considered (`CHECKED_LANGUAGES`: TS/JS, Python, Ruby, Go, C and C++, where C and C++ sources are skipped as compiled and only headers are checked); JVM, PHP, Rust, C# and Swift files are counted as `skipped`. Test files and entry points (conventional stems such as `main` and `index`, `bin/`, `scripts/` and `examples/` directories, `*.config.*` files, and Go files next to a `main.go`) are left out. Each result carries the number of imports the file makes itself, results are ordered by path and cut at 200, with `total`, `checked` and `truncated` reporting the cut. `formatUnimportedFiles` renders the text of `repolens orphans`; the MCP `unimported_files` tool uses the same function
- **hubs**: `getHubFiles(store, graph, { pathPrefix?, language?, includeTests?, limit?, links? })` ranks files by how many other files import them. It deduplicates the resolved edges of `loadFileLinks` to distinct (from, to) pairs, drops self-edges and, unless `includeTests` is set, every edge that involves a test file. `importers` is the number of distinct direct importers, `reach` a breadth-first walk over the importer direction with a visited set (so cycles end and never count the file itself), and `imports` the number of files it imports. Only files with at least one importer are listed, ordered by importers, reach, then path, and cut to `limit` (clamped to 1..100, default 20). The path and language filters choose what is reported while counting stays global. The result also records `testsCounted` and `filtered`, so `formatHubFiles` renders the text of `repolens hubs` and the MCP `hub_files` tool from the result alone
- **outline**: `getSymbolOutline(store, { path?, language?, kinds? })` lists the symbols (name, kind, parent, line range, no code) of one indexed file or of every indexed file under a directory. Files come from `listIdsByPath` (so files with only fallback chunks are listed, with no symbols) and chunks from `findChunks` per file. A path that is exactly an indexed file outlines that file; otherwise it is a directory and matches whole segments (`src` does not match `srcx/`). Files are ordered by path and cut at 200, symbols by start line and cut at 500 in total, with `totalFiles`, `totalSymbols` and `truncated` reporting the cut. `formatSymbolOutline` renders members under a container of the same file and prints other members as `Parent.name`; it is the text of `repolens outline`, and the MCP `symbol_outline` tool uses the same function
- **cycles**: `getImportCycles(store, graph, { pathPrefix?, links? })` finds the groups of files that import each other in a ring. It takes the first import edge per file pair from `firstEdges(loadFileLinks)` and runs an iterative Tarjan search for strongly connected components (an explicit stack, so a long import chain cannot overflow the call stack); components of 2 or more files are cycles. Each cycle carries one shortest loop, found by breadth first search from its first file (sorted by path) inside the component, with the line and module of each import. Cycles are ordered by size (largest first) then first file; a path prefix keeps a cycle when any member file matches, and at most 50 are returned, with `total`, `filesInCycles` and `truncated` reporting the cut. Resolution is by path, so packages, C# namespaces and Swift modules are not linked. `formatImportCycles` renders the text output of `repolens cycles`; `--json` prints the raw result. The MCP `import_cycles` tool uses the same function
- **git**: `changedFiles(root, ref?)` lists the files changed in a working tree with `execFile` (no shell, refs starting with `-` rejected): `git diff --name-only --relative -z` against `HEAD` or the merge base of `ref` and `HEAD`, plus untracked files that are not ignored, relative to `root`. Failures become `GitError` (not a repository, unknown ref). Only the CLI uses it, since the MCP server needs no source checkout
- **impact**: `getChangeImpact(store, graph, { path, symbol?, depth? })` answers what a change to a file, or to one of its symbols, can reach. Importers come from `getFileDependencies` in the `importers` direction, up to `depth` levels. Call sites come from `GraphStore.findEdges` by symbol name, skipping edges in the file itself, for each symbol defined in the file (or only the requested one; an unknown symbol raises `UnknownSymbolError`). Each affected file is linked `direct` (imports the file), `transitive` (imports it through other files) or `name-only` (calls a symbol by name without importing the file, so it may be unrelated). Files are ordered direct, transitive, name-only, then by call count and path. At most 100 files are returned and at most 1000 call edges are read per symbol; either limit sets `truncated`. `formatChangeImpact` renders the text output of `repolens impact`; `--json` prints the raw result. The MCP `change_impact` tool uses the same function
- **bench**: `runBenchmark` indexes a directory into a given store, then runs a list of `{ query, expect }` questions through `searchIndex` and reports index time, search latency percentiles, Recall@k and MRR. `repolens bench` uses an in-memory store by default so a benchmark never touches the real index

## Data Flow

```mermaid
graph LR
  Files[Files on disk]
  Walker[Walker]
  Language[Language<br/>Detection]
  Chunker[Chunker]
  Embeddings[Embeddings<br/>Azure OpenAI /<br/>transformers.js]
  Store[Vector Store<br/>Qdrant]
  Graph[Graph Store<br/>import & call edges]
  MCP[MCP Server]
  LLM[LLM Queries]

  Files -->|Directory traversal| Walker
  Walker -->|Code files| Language
  Language -->|Files with language| Chunker
  Chunker -->|Code chunks| Embeddings
  Walker -->|Source files| Graph
  Embeddings -->|Vectors| Store
  Store -->|Search & lookup| MCP
  Graph -->|References & call graph| MCP
  Store -->|Counts & vector size| Status[Status]
  Graph -->|Symbol graph size| Status
  Watcher[Watch state] -->|Passes & errors| Status
  Status -->|index_status & repolens status| MCP
  Graph -->|Import links| Map[Map HTML]
  Store -->|Indexed files| Map
  Graph -->|Import links| Deps[File dependencies]
  Store -->|Indexed files| Deps
  Deps -->|Imports & importers| MCP
  Deps -->|Importers| Impact[Change impact]
  Graph -->|Call sites| Impact
  Impact -->|change_impact| MCP
  Impact -->|Affected files| Tests[Affected tests]
  Store -->|Indexed test files| Tests
  Tests -->|affected_tests| MCP
  Store -->|Function & method chunks| Unused[Unused symbols]
  Graph -->|Call & import targets| Unused
  Unused -->|unused_symbols| MCP
  Graph -->|Import links| Cycles[Import cycles]
  Store -->|Indexed files| Cycles
  Cycles -->|import_cycles| MCP
  Graph -->|Import links| Orphans[Unimported files]
  Store -->|Indexed files| Orphans
  Orphans -->|unimported_files| MCP
  Graph -->|Import links| Hubs[Hub files]
  Store -->|Indexed files| Hubs
  Hubs -->|hub_files| MCP
  Store -->|Chunks per file| Outline[Symbol outline]
  Outline -->|symbol_outline| MCP
  MCP -->|Results| LLM
```
