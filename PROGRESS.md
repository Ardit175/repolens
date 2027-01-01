# Progress

One entry per scheduled run, newest last.

## 2026-10-05 Setup
- Built: plan, working rules and decisions from the setup interview.
- Next: M1 scaffold.
- LinkedIn: Started repolens, a tool that indexes a codebase so AI assistants can search and navigate it like a developer would.

## 2026-10-05 M1 scaffold
- Built: TypeScript project with ESLint, Prettier and Vitest; `repolens index <path>` CLI; a walker that honours nested .gitignore files; language detection by extension and shebang; CI, gitleaks, CodeQL, PR title check and Dependabot config; ARCHITECTURE.md.
- Next: finish M0 leftovers (pre-commit hooks, release workflow), then M2 chunking.
- Design decision: the walker applies each .gitignore only beneath its own directory and lets deeper files override shallower ones, and it never enters an ignored directory. This matches git and avoids reading huge ignored trees like build output.
- LinkedIn: repolens can now walk a repository the way git does, skipping ignored and binary files, and report which languages it contains.

## 2026-10-07 Foundation leftovers
- Built: a pre-commit hook (lint, format check, typecheck) installed by `npm ci`, a release-please workflow for versions and release notes, and docker-compose for Qdrant.
- Next: M2 chunking, starting with the web-tree-sitter parser layer.
- Design decision: the pre-commit hook is a plain script in `.githooks/` rather than husky. It adds no dependency and runs the same fast checks as CI, so it is easy to read and explain.
- LinkedIn: repolens now checks code quality before every commit and prepares versioned releases automatically from commit messages.

## 2026-10-09 M2 chunking, TS/JS
- Built: web-tree-sitter parser layer, TypeScript/TSX/JavaScript/JSX chunker (functions, arrow functions, classes, methods, interfaces, types, enums), chunk metadata with SHA-256 hashes, fallback line-window chunking, fixtures and tests. Found the Release workflow failing on main (Actions may not open PRs); added a Needs Ardit item.
- Next: Python and C# adapters, then M3 embeddings and storage.
- Design decision: a class chunk stops before its first method and each method is its own chunk with a parent name. Embedding the whole class and every method would store the same code twice and blur search results, so each line of code lives in exactly one chunk.
- LinkedIn: repolens can now cut TypeScript and JavaScript files into function and class sized pieces using a real parser, which is what makes search results point at the right code.

## 2026-10-12 M2 chunking, Python and C#
- Built: Python adapter (functions, classes, methods, decorators, comments) and C# adapter (classes, structs, records, interfaces, enums, constructors, methods, nested types, block and file-scoped namespaces), with fixtures and tests. M2 is complete.
- Next: M3 embeddings and storage, starting with the EmbeddingProvider interface and the in-memory vector store. The Release workflow permission question is still open under Needs Ardit.
- Design decision: each language gets its own small adapter that returns the same plain symbol shape, and one shared function turns symbols into chunks. Adding a language then means writing one extraction function, and chunk rules like hashing and line numbers stay in one place.
- LinkedIn: repolens now splits Python and C# code into function and class sized pieces the same way it does for TypeScript, so search works across all three languages.

## 2026-10-14 M3 embeddings and vector store
- Built: `EmbeddingProvider` with Azure OpenAI and local transformers.js providers, auto selection, batching and retry with backoff; `VectorStore` with in-memory and Qdrant backends and a shared contract test; Qdrant service container added to CI.
- Next: `repolens doctor`, incremental re-index by file hash, then `repolens search`. Docker Hub rate-limited the Qdrant pull in this run, so CI is the first real Qdrant run. The Release workflow permission question is still open under Needs Ardit.
- Design decision: both stores are tested by one shared contract function, so the in-memory fake that most tests use is held to exactly the same behaviour as real Qdrant. Azure and Qdrant are called with plain fetch instead of SDKs, which keeps dependencies small and makes the request shapes easy to test with a fake fetch.
- LinkedIn: repolens can now turn code chunks into vectors with either Azure OpenAI or a local model and store them in Qdrant, and the same tests run against a fake store and the real one.

## 2026-10-16 M3 incremental index, search and doctor
- Built: `repolens index` now embeds into Qdrant and re-embeds only changed files (deleted files are removed); `repolens search` with `--path`, `--language` and `-n`; `repolens doctor`; an end-to-end integration test against real Qdrant for CI; `.env.example`. The old language summary moved to `index --dry-run`. Only the opt-in Azure smoke test is left in M3.
- Next: M4 MCP server (`repolens serve`, search_code, get_symbol, list_files, file_context). Docker Hub rate-limited the Qdrant pull again, so the real-Qdrant tests run first in CI. The Release workflow permission question is still open under Needs Ardit.
- Design decision: the store now lists chunk ids per file instead of content hashes. An id is built from path, start line and hash, so a file whose code only moved to other lines is re-indexed and search results never show stale line numbers, while a plain hash comparison would have missed that.
- LinkedIn: repolens can now be re-run on a repository and only re-embeds the files that changed, then answers plain-language searches from the command line.

## 2026-10-19 M4 MCP server
- Built: `repolens serve` on the MCP SDK with `search_code`, `get_symbol`, `list_files` and `file_context`; `VectorStore.findChunks` (in-memory and Qdrant); contract tests through an in-process client and through a real stdio process; README setup for Claude Code and Claude Desktop. M4 is complete.
- Next: M5 symbol graph (imports and call references for TS/JS, Python and C#). The Release workflow permission question is still open under Needs Ardit. The Azure smoke test still needs a run with the key.
- Design decision: the tool logic is plain functions that take a store and an embedder and return text, and the MCP server file only validates input and wraps results. That keeps most tests free of any protocol code, and one small test set talks to the server through a real client to prove the wiring. A missing symbol returns an error result instead of throwing, so the model reads the message and can try search instead.
- LinkedIn: repolens now runs as an MCP server, so an AI assistant can search a codebase by meaning and pull up a function or file by name.

## 2026-10-21 M5 symbol graph
- Built: import and call extraction for TS/JS, Python and C#; a graph store (in-memory and Qdrant) updated per file only when its edge set changes; `find_references` and `call_graph` MCP tools (callers or callees, depth limit, cycle guard); README and ARCHITECTURE updated. M5 is complete.
- Next: M6 `repolens map` (interactive HTML graph). The Release workflow permission question is still open under Needs Ardit, and the Azure smoke test still needs a run with the key. The real-Qdrant graph test runs first in CI.
- Design decision: graph edges store the name written at the call site and are matched by name, with no type resolution. Real resolution needs a language server per language, while name matching is cheap, works on all three languages and is honest about its limits, so the tool output says matches are by name only.
- LinkedIn: repolens can now answer who calls a function and what a function calls, so an AI assistant can follow code across files instead of only searching it.

## 2026-10-23 M6 map
- Built: `repolens map` writes a self-contained interactive HTML graph of files and their imports (zoom, pan, search, language filter, click a file to see what it imports and what imports it); `buildMapData` resolves imports to indexed files; tested in a real browser with 60 and 1500 nodes. M6 is complete.
- Next: M7 polish (docs folder, benchmark on a real repo, demo GIF, npm publish setup, which needs an NPM_TOKEN). The Release workflow permission question is still open under Needs Ardit, and the Azure smoke test still needs a run with the key.
- Design decision: imports are linked to files by matching paths against the indexed file list only, never by touching disk or guessing at packages. That keeps the map identical whether or not the source checkout is present, and imports it cannot place are counted and shown as unresolved instead of silently drawn wrong.
- LinkedIn: repolens can now draw your codebase as an interactive map of which files import which, in a single HTML file you can open anywhere.

## 2026-10-24 M7 bench and docs
- Built: `repolens bench` (index time, search latency p50/p95, Recall@k, MRR from a JSON question file, in-memory store by default, `--qdrant` to include Qdrant); a docs/ folder with configuration, providers, MCP tools and benchmark method; README and ARCHITECTURE updated.
- Next: run the benchmark on a real repo (blocked on an embedding provider, see Needs Ardit), npm publish setup (needs NPM_TOKEN), demo GIF, then M8 Java. The Release workflow permission question is still open.
- Design decision: the benchmark scores a hit by file path, not by chunk. Chunk boundaries change whenever the chunker improves, so a chunk-level score would make old and new results incomparable, while a file-level score stays meaningful across versions.
- LinkedIn: repolens can now measure how well its own search finds the right file for a set of questions, so changes to the search can be judged by numbers instead of by feel.

## 2026-10-25 M8 Java
- Built: Java chunking (classes, records, interfaces, enums, methods, constructors, nested types, Javadoc and annotations included) and Java imports and calls in the symbol graph, with a fixture and tests. `find_references`, `call_graph` and `search` now work on Java repos.
- Next: still blocked on the Needs Ardit items (Release permission, embedding provider for the real-repo benchmark, NPM_TOKEN for publish, demo GIF). After those, new languages such as Go.
- Design decision: Java reuses the C# adapter's shape instead of a shared generic walker. The two grammars name nodes differently, so a generic walker would need a config table that is harder to read than two short files, and each adapter stays easy to test on its own.
- LinkedIn: repolens now understands Java projects too, so an AI assistant can search them and follow who calls what.

## 2026-10-27 M8 Go
- Built: Go chunking (functions, methods tied to their receiver type, structs, interfaces, aliases and grouped type blocks, doc comments included) and Go imports and calls in the symbol graph, with a fixture and tests. Recorded Ardit's answers and added a new Needs Ardit item: the cloud network policy blocks the Azure host.
- Next: blocked on the Needs Ardit items (allow `*.openai.azure.com` for the smoke test and real-repo benchmark, NPM_TOKEN for publish, demo GIF). After those, another language such as Rust.
- Design decision: Go methods are declared outside their type, so the Go adapter does not shorten the type chunk the way the Java and C# adapters do. Each method becomes its own chunk with the receiver type as parent, which keeps `get_symbol` and `call_graph` lookups working the same as in the other languages.
- LinkedIn: repolens now reads Go projects too, so an AI assistant can search them and follow who calls what.

## 2026-10-28 release pin
- Built: nothing new to build, every open PLAN item is blocked on Needs Ardit (Azure network policy, NPM_TOKEN, demo GIF). The release PR (#13) proposed 1.0.0 from 0.0.0, so I pinned the first release to 0.1.0 with `release-as` in the release-please config. Merging the updated release PR cuts v0.1.0.
- Next: merge the updated release PR, remove `release-as`, then Rust once the blocked items clear.
- Design decision: pin the version with `release-as` instead of editing the manifest by hand. The manifest is release-please's own state, and a config pin is removed in one line once the first release exists.
- LinkedIn: repolens is ready for its first tagged release, with a changelog written from the commit history.

## 2026-10-29
- Built: cut the v0.1.0 release. Merged the release-please PR after running the full check locally (bot-opened PRs get no CI), and fixed the format check so release-please's manifest no longer fails it. Removed the `release-as` pin from the release config.
- Next: the remaining M7 items all need Ardit (Azure network policy for the benchmark and smoke test, an npm token for publishing) or a recorded demo GIF.
- Design decision: PRs opened by the default GITHUB_TOKEN do not trigger workflows, so the release PR shows no checks. Rather than merge it blind, I ran `npm run check` against its branch, which caught a Prettier failure that would have turned main red after the merge, and fixed it first.
- LinkedIn: Shipped v0.1.0 of repolens, an MCP server that gives LLMs search and a symbol graph over a codebase, with chunking for TypeScript, Python, C#, Java and Go.

## 2026-10-31 M8 Rust
- Built: Rust chunking (functions, impl and trait-impl methods, structs, enums, traits, type aliases, doc comments and attributes included) and Rust `use` imports and calls in the symbol graph, with a fixture and tests. Added a Needs Ardit item for the npm token.
- Next: still blocked on Ardit (allow `*.openai.azure.com` for the smoke test and real-repo benchmark, NPM_TOKEN for publish, demo GIF). After those, another language such as Ruby or PHP.
- Design decision: Rust methods live in `impl` blocks apart from the type, so, like Go, the adapter leaves the struct chunk whole and emits each method with the implemented type as its parent. A trait impl and an inherent impl are treated the same, so `get_symbol` finds `Circle.area` no matter which block defines it.
- LinkedIn: repolens now reads Rust projects too, so an AI assistant can search them and follow who calls what.

## 2026-11-01 M8 Ruby
- Built: merged the open release PR (v0.2.0) after a local full check, then added Ruby chunking (classes, modules, methods, singleton methods, comments included) and Ruby `require` imports and calls in the symbol graph, with a fixture and tests.
- Next: still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN, demo GIF). After those, another language such as PHP.
- Design decision: a Ruby class chunk stops before its first method or its first nested class, not just the first method. A module that only wraps nested classes would otherwise embed every nested class a second time, which skews search results.
- LinkedIn: repolens now reads Ruby projects too, so an AI assistant can search them and follow who calls what.

## 2026-11-02 M8 PHP
- Built: PHP chunking (classes, interfaces, traits, enums, methods, functions, comments included) and PHP `use`/`require` imports and calls in the symbol graph, with a fixture and tests.
- Next: still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN, demo GIF). After those, another language such as Kotlin.
- Design decision: PHP built-ins like `count` and `array_map` are filtered out of the call edges. They appear in nearly every file, so keeping them would bury the calls to the project's own functions in `find_references` results.
- LinkedIn: repolens now reads PHP projects too, so an AI assistant can search them and follow who calls what.

## 2026-11-04 M8 Kotlin
- Built: merged the open release PR (v0.3.0), then added Kotlin chunking (classes, enum classes, interfaces, objects, companion objects, functions, methods, KDoc included) and Kotlin imports and calls in the symbol graph, with a fixture and tests.
- Next: still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN, demo GIF). After those, another language such as Swift or Scala.
- Design decision: the Kotlin grammar attaches a comment to whichever node ends just before it, so a KDoc block can sit inside the previous import. Instead of trusting `previousSibling`, the chunker maps comment end rows to start rows across the whole tree and walks upward from each declaration.
- LinkedIn: repolens now reads Kotlin projects too, so an AI assistant can search them and follow who calls what.

## 2026-11-05 M8 Swift
- Built: Swift chunking (classes, structs, enums, actors, protocols, extensions, functions, methods, init and deinit, doc comments and attributes included) and Swift imports and calls in the symbol graph, with a fixture and tests.
- Next: still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN, demo GIF). After those, another language such as Scala or C.
- Design decision: Swift uses one grammar node for class, struct, enum, actor and extension, so the chunker tells them apart by the keyword child. An extension is named after the type it extends, which lets `get_symbol` find methods added in an extension next to the ones in the original type.
- LinkedIn: repolens now reads Swift projects too, so an AI assistant can search them and follow who calls what.

## 2026-11-06 M8 C
- Built: merged the open release PR (v0.4.0) after a local full check, then added C chunking (functions, structs, unions, enums, typedef'd types, comments included) and C `#include` imports and calls in the symbol graph, with a fixture and tests.
- Next: still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN, demo GIF). After those, another language such as Scala or C++.
- Design decision: `typedef struct {...} Name;` has no tag, so the chunker names it after the typedef, the name code actually uses. The `.h` extension maps to C only; guessing C versus C++ from file content would be unreliable, so C++ waits for its own adapter.
- LinkedIn: repolens now reads C projects too, so an AI assistant can search them and follow who calls what.

## 2026-11-08 M8 Scala
- Built: Scala chunking (classes, case classes, traits, objects, package objects, methods, scaladoc included) and Scala imports and calls in the symbol graph, with a fixture and tests.
- Next: still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN, demo GIF). After those, another language such as C++.
- Design decision: the bundled Scala grammar cannot parse Scala 3 `enum`, and it turns the broken part into an ERROR node. Guessing line ranges from an ERROR node would produce wrong chunks, so enums are left out and the limit is written down instead of shipping a half version.
- LinkedIn: repolens now reads Scala projects too, so an AI assistant can search them and follow who calls what.

## 2026-11-09 M8 C++
- Built: merged the open release PR (v0.5.0) after a local full check, then added C++ chunking (functions, classes, structs, unions, enums, templates, in-class and out-of-class methods, comments included) and C++ includes and calls in the symbol graph, with fixtures and tests.
- Next: still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN, demo GIF). No unblocked items remain in PLAN.md.
- Design decision: a method defined outside its class (`Box::get`) is chunked as its own method with the class as parent, instead of being merged into the class chunk. C++ splits declaration and definition across files, so this keeps `get_symbol` pointing at the real body and keeps the class chunk small.
- LinkedIn: repolens now reads C++ projects too, so an AI assistant can search them and follow who calls what.

## 2026-11-12 M9 Map import resolution
- Built: `repolens map` now draws import links for C/C++, Ruby, PHP, Java/Kotlin/Scala, Go and Rust, not just TS/JS and Python. Resolution moved into per-language resolvers (`src/map/resolve.ts`, `src/map/resolve-modules.ts`) with unit tests, plus an end-to-end test that indexes a small multi-language repo and checks every link.
- Next: still blocked on Ardit (allow `*.openai.azure.com` for the smoke test and real-repo benchmark, NPM_TOKEN for publish). The demo GIF can follow once a real embedding provider is reachable, so it shows real search results.
- Design decision: Go imports are resolved through the module path in `go.mod`, read back from the index, instead of matching the last path segments against folder names. Matching by suffix would link `github.com/x/log` to any local `log` folder by accident; with the module path, standard library and third-party imports simply never match.
- LinkedIn: The repolens dependency map now links files across nine more languages, so a Go, Rust or Java project shows its real structure instead of a cloud of unconnected dots.

## 2026-11-13 M10 Watch mode
- Built: merged the release PR (v0.7.0) after a local full check, then added `repolens watch <path>` and `repolens serve --watch <path>`. A debounced watcher (`src/watch.ts`) reruns the incremental index pass when files change, so `search_code` and the graph tools stay current while you edit. Unit tests drive a fake watcher; one test uses the real `fs.watch` with the real indexer.
- Next: still blocked on Ardit (allow `*.openai.azure.com` for the smoke test, real-repo benchmark and demo GIF; NPM_TOKEN for publish). Without those, a useful next slice is hybrid search that boosts exact identifier matches.
- Design decision: the watcher does not try to re-index only the file named in the event. It reruns the whole incremental pass, which already skips files whose chunks did not change. File events are unreliable (editors save through temp files and renames, and some platforms give no filename), so reusing the one tested code path is simpler and always correct, at the cost of re-reading files.
- LinkedIn: repolens can now watch a project while you code and update its index on every save, so an AI assistant always searches the current version of your code.

## 2026-11-14 M10 Hybrid search
- Built: merged the release PR (v0.8.0) after a local full check, then made search hybrid. Identifiers in a query (`parseConfig`, `load_settings`, `AuthService.login`, or a one-word query) are looked up by exact symbol name and ranked ahead of the semantic hits in `repolens search`, the `search_code` MCP tool and `repolens bench`. `--semantic` (CLI), `mode: "semantic"` (MCP) and `bench --mode` switch it off, so both modes can be compared on the same questions.
- Next: still blocked on Ardit (allow `*.openai.azure.com` for the smoke test, real-repo benchmark and demo GIF; NPM_TOKEN for publish). With a provider reachable, the first real benchmark can record hybrid and semantic side by side.
- Design decision: name matches are put first by a fixed rule rather than blended with vector scores through reciprocal rank fusion. Fusion would let a strong semantic hit outrank the exact function the caller named, and its scores are hard to explain in the output. The fixed rule keeps the real cosine score where there is one and labels the rest `name match`, so the output says why each result is there.
- LinkedIn: repolens search now finds a function first when you type its name, and still falls back to search by meaning for plain-language questions.

## 2026-11-16 M10 Review fixes
- Built: fixed the three review findings and finished M10. Hybrid search now filters exact-name lookups by path, language and `Class.method` parent inside the store, so a match within `--path` is no longer cut off when a name occurs in more than 20 places. Watch mode skips `node_modules` and gitignored paths using the walker's own rules, and a failed file watcher is restarted with a catch-up pass, up to three times, before `watch` and `serve --watch` exit with code 1. The Qdrant integration tests ran locally against a real Qdrant for the first time.
- Next: cut v0.9.0 for M10. The remaining M3 and M7 items are still blocked on Ardit (allow `*.openai.azure.com` for the smoke test, real-repo benchmark and demo GIF; NPM_TOKEN for publish).
- Design decision: when the file watcher fails for good, `serve --watch` exits instead of logging and carrying on. A server that keeps answering from an index that silently stopped updating gives an AI assistant wrong answers with no sign that anything is wrong, while a stopped server is noticed and restarted. The watcher first retries three times, so a single hiccup does not kill the session.
- LinkedIn: I fixed three bugs a code review found in repolens, including one where watch mode could quietly stop updating the index and keep serving old code.

## 2026-11-17 M10 Named indexes
- Built: named indexes. `--index <name>`, then `REPOLENS_INDEX`, then the default `repolens` picks a pair of Qdrant collections (`<name>` for chunks, `<name>_graph` for the graph) for `index`, `search`, `watch`, `serve`, `map` and `bench --qdrant`. `repolens indexes` lists them with chunk, file and dimension counts, and `repolens drop <name> --yes` deletes one. Before this, indexing a second repository deleted the first one's chunks, and switching embedding provider meant wiping the Qdrant volume.
- Next: still blocked on Ardit (allow `*.openai.azure.com` for the smoke test, real-repo benchmark and demo GIF; NPM_TOKEN for publish). Without those, cut the next release and consider an index_status MCP tool so a model can see which index it is talking to.
- Design decision: each index gets its own collection pair instead of a repository field in one shared collection. The indexer's stale-path cleanup and the vector size both work per collection, so separate collections keep repositories and providers apart without changing the store or the indexer.
- LinkedIn: repolens can now keep several projects in one Qdrant instance under separate names, so indexing one project no longer wipes another.

## 2026-11-18 M10 Index status
- Built: merged the release PR (v0.10.0), then added the `index_status` MCP tool and `repolens status [--json]`. Both show which index is in use, the embedding provider and stored vector size, file, chunk and per-language counts and the symbol graph size. They also warn about an empty index, a vector size that no longer matches the provider, or a failed watcher pass. Under `serve --watch` the tool also reports how many passes ran and when the last one finished. A missing graph collection now reads as empty instead of failing.
- Next: still blocked on Ardit (allow `*.openai.azure.com` for the smoke test, real-repo benchmark and demo GIF; NPM_TOKEN for publish). Without those, a useful next slice is showing the index name and freshness in `search_code` results when the index looks stale.
- Design decision: the status is computed from the stores every time it is asked for, instead of saving counts and a timestamp as index metadata after each pass. Saved metadata can drift from the real data when a pass fails halfway or someone drops a collection, while counting on request is always right. The only state kept in memory is the watcher's own pass history, because no store knows it.
- LinkedIn: repolens now has an index_status tool, so an AI assistant can check which project it is searching, how big the index is and whether it is up to date before it trusts the answers.

## 2026-11-20 M11 File dependencies
- Built: merged the release PR (v0.11.0) after a local full check, then added the `file_dependencies` MCP tool and `repolens deps <file>`. They list which indexed files a file imports and which files import it, up to five levels, with the line and module of each import, the file each one was reached through, and the file's own unresolved imports. The map's import resolution moved into a shared `loadFileLinks` so both features use the same links. Checked end to end against a real Qdrant on repolens's own source.
- Next: still blocked on Ardit (allow `*.openai.azure.com` for the smoke test, real-repo benchmark and demo GIF; NPM_TOKEN for publish). A useful next slice is a `symbol_outline` style view or an impact summary that combines file dependencies with call references.
- Design decision: the dependency tool reuses the exact resolution code behind the map instead of writing a second, simpler lookup. Two resolvers would sooner or later disagree, and a model would then see a link on the map that the tool denies. Moving the shared part into `loadFileLinks` first, as a pure refactor with the map tests unchanged, made the new feature a thin breadth-first walk on top.
- LinkedIn: repolens can now tell an AI assistant which files depend on the one it is about to change, so it can check the impact before editing.

## 2026-11-21 M11 Change impact
- Built: merged the release PR (v0.12.0) after a local full check against a real Qdrant, then added the `change_impact` MCP tool and `repolens impact <file>`. For a file, or one symbol in it with `--symbol`, they list the files that import it (direct or transitive, up to five levels) and every call to its symbols from other files, with line and enclosing function. Callers are grouped as direct importers, transitive importers and name-only callers, ordered by how many calls they make.
- Next: still blocked on Ardit (allow `*.openai.azure.com` for the smoke test, real-repo benchmark and demo GIF; NPM_TOKEN for publish). A useful next slice is a `symbol_outline` view or using the impact data to suggest which test files to run after a change.
- Design decision: a caller whose file does not import the changed file is shown as "name-only" instead of being dropped. The graph matches calls by name, so such a caller may be an unrelated function with the same name, but dropping them would hide real callers in Go packages and C# namespaces where no import is ever visible. Labelling the confidence lets the model decide instead of the tool guessing.
- LinkedIn: repolens can now tell an AI assistant which files and call sites a change to a function will touch, and how sure it is about each one.

## 2026-11-22 M11 Affected tests
- Built: merged the release PR (v0.13.0) after a local full check against a real Qdrant, then added the `affected_tests` MCP tool and `repolens tests <files...>`. Given the changed files, they list the test files to run and why each was picked: it is changed itself, imports a changed file (directly or through other files), calls its symbols, or is named after it (`foo.test.ts`, `test_foo.py`, `FooTest.java`, `foo_test.go` and more). Checked end to end on repolens's own source in a real Qdrant. Dependency and impact lookups can now reuse file links that are already loaded, so ten changed files cost one load instead of ten.
- Next: still blocked on Ardit (allow `*.openai.azure.com` for the smoke test, real-repo benchmark and demo GIF; NPM_TOKEN for publish). A useful next slice is a `symbol_outline` view of a file or directory, or taking the changed files straight from `git diff`.
- Design decision: a name match on a common file name like `index.ts` keeps only the tests closest to the changed file by directory. Without that rule, changing `src/api/index.ts` would pick every `index.test.ts` in the repository, and a long list of wrong tests is worse than a short list, because the model stops trusting it. Import and call links are not limited this way, since they are real references.
- LinkedIn: repolens can now tell an AI assistant which test files to run after a change, and why each one is on the list.

## 2026-11-24 M11 Tests from git
- Built: merged the release PR (v0.14.0) after a local full check against a real Qdrant. Fixed the review finding in affected tests: they now read every importer and caller before filtering to test files, so a widely imported file no longer loses the tests that sort after the first 100 files. Added `repolens tests --changed [ref]`, which takes the changed files from git (against `HEAD`, or against the merge base with a branch such as `main`, plus untracked files) and lists changed files that are not indexed as skipped. Checked end to end on repolens's own source in a real Qdrant.
- Next: still blocked on Ardit (allow `*.openai.azure.com` for the smoke test, real-repo benchmark and demo GIF; NPM_TOKEN for publish). The next item is the new review finding about noisy name-only reasons when a changed file is a test, then a `symbol_outline` view.
- Design decision: with a ref, the changed files are the diff against the merge base of that ref and `HEAD`, not against the ref itself. Diffing against `main` directly would count every commit that landed on `main` since the branch started as a change on this branch. The merge base gives the same file list a pull request shows, which is what a developer expects.
- LinkedIn: repolens can now read the changed files straight from git and tell you which tests to run for your branch.

## 2026-11-25 M11 Unused symbols
- Built: fixed the open review item, so `repolens tests --changed` no longer lists other tests just because they share helper names like `write` with a changed test. Then added the `unused_symbols` MCP tool and `repolens unused`, which list functions and methods that nothing in the index calls or imports by name. Self-calls do not count, test files are skipped unless asked for, and names that frameworks call on their own (`main`, constructors, Python dunders, Go `TestXxx`) are never listed.
- Next: merge the release PR. The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN). Without those, a next navigation step could be listing indexed files that nothing imports.
- Design decision: the unused check looks only at functions and methods, not classes. The symbol graph stores calls and imports but not type references, so a class used only as a type annotation would look unused, and the list would fill with false positives that teach people to ignore it.
- LinkedIn: repolens can now point an AI assistant at functions nothing calls, which is a quick first pass when cleaning up dead code.

## 2026-11-26 M11 Import cycles
- Built: the `import_cycles` MCP tool and `repolens cycles [--path] [--json]`. They find groups of indexed files that import each other in a ring, directly or through other files, and show each group with one shortest import loop and the line and module of every import in it, largest group first. Checked end to end against a real Qdrant: repolens's own source has no cycles, and a small TypeScript and Python repo with planted cycles reports both rings with the right lines.
- Next: merge the release PR (v0.16.0). Then fix the Python resolver gap found during the check (`from pkg import mod` with `pkg/mod.py` only links to `pkg/__init__.py`). The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: the tool reports each strongly connected component once, with one shortest loop, instead of listing every cycle. Ten files that all import each other contain a huge number of distinct cycles, and listing them would bury the answer; the component says which files are tangled and the shortest loop gives one concrete import to cut. Tarjan's algorithm runs in linear time and is written with an explicit stack so very long import chains cannot overflow the call stack.
- LinkedIn: repolens can now show an AI assistant which files import each other in a circle, with the exact import lines to look at when untangling them.

## 2026-11-28 M11 Python submodule imports and unimported files
- Built: fixed the Python resolver gap from the last run, so `from pkg import mod` and `from .pkg import mod` link to `pkg/mod.py` when that file is indexed; the map, deps and cycles now see those links, checked end to end with a planted Python cycle. Then added the `unimported_files` MCP tool and `repolens orphans`, which list TS/JS, Python, Ruby, Go and C/C++ header files that nothing else imports, with test files and entry points left out. M11 is complete, so the v0.16.0 release PR was merged.
- Next: the M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN). A next slice could be a `symbol_outline` view of a file or directory.
- Design decision: the unimported check only looks at languages where a file has to be imported by its path before anything can use it. Java classes in the same package, autoloaded PHP classes, Rust modules declared with `mod` and compiled C sources are all used without such an import, so checking them would mostly list live files. Those are counted as skipped and the output says so, which keeps the list short enough to trust.
- LinkedIn: repolens can now point out source files that nothing imports, and it skips languages where that check would mostly be wrong.

## 2026-11-29 M12 Symbol outline and hub files
- Built: merged the v0.16.0 release PR. Added the `symbol_outline` MCP tool and `repolens outline [path]`, which list the symbols of a file or a whole directory with kind and line range but no code, methods nested under their class (also inside nested classes). Then added the `hub_files` MCP tool and `repolens hubs`, which rank files by how many other files import them, with transitive reach and the file's own import count. Checked both end to end against a real Qdrant on repolens's own source: the top hub is `src/graph/types.ts` with 34 direct importers.
- Next: the M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN). With M12 done, the release PR for it can be merged next run.
- Design decision: hub files are ranked by a plain count of distinct direct importers, with transitive reach only as a tie-break, instead of a PageRank-style score. A count can be checked by hand and explained in one sentence, which matters when a model or a person decides what to read first. Test files are left out of the count by default, because a helper imported by many tests is not what makes a file central to the product.
- LinkedIn: repolens can now give an AI assistant a code-free outline of a folder and a ranked list of the files the rest of the code depends on most.


## 2026-11-30 M11 and M12 review fixes
- Built: fixed the four bugs from the last review. `repolens tests --changed` now sees moved files under their old path (`git diff --no-renames`), so the tests of a renamed file are no longer missed. Python `from config import settings` links to `config.py` instead of an unrelated `x/config/settings.py`: the module is resolved first, and a submodule is only taken from inside the resolved package. `repolens outline .` and `--path .` on `unused`, `orphans`, `hubs` and `cycles` now cover the whole index. `repolens indexes` skips a collection dropped while it is listing. Each fix has a test that fails without it; the full check passed against a real Qdrant. M11 and M12 are complete.
- Next: merge the release PR for M11 and M12. The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN); with every other milestone done, the next run should propose a new milestone in PLAN.md.
- Design decision: the old Python resolver tried the submodule guess first and fell back to the module, which let a suffix match anywhere in the repo win over the real module next to the importer. Resolving the module first and only then looking for a submodule inside that package keeps every guess anchored to something already found, so a wrong link needs two mistakes instead of one.
- LinkedIn: I spent today's repolens session fixing four bugs a review found, each with a test that fails before the fix.

## 2026-12-02 M13 Similar code
- Built: a new milestone, M13 Reuse, since every earlier item is done or blocked. Added `VectorStore.getVectors` (memory and Qdrant, in the shared store contract) and, on top of it, the `similar_code` MCP tool and `repolens similar <file>`. Given a file or one symbol in it, they list the code elsewhere in the index that is closest in meaning, each match with its score and the part of the file it resembles. Tested with unit tests, the MCP client, the CLI, and an integration test against a real Qdrant.
- Next: fix the path prefix bug found during review (`search --path src` without a slash finds nothing on Qdrant), then the `duplicate_code` tool. The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: the tool reuses the vectors already in the index instead of sending the code to the embedding provider again. That makes it free, fast and usable offline, and it compares exactly what search already sees. The cost was one new method on the store interface, which every store implementation now has to support and the shared contract test checks.
- LinkedIn: repolens can now show an AI assistant existing code that does much the same thing as the function it is looking at, before it writes a new one.

## 2026-12-03 M13 Duplicate code and the path prefix fix
- Built: fixed `search --path src` (and `search_code` with `path: "src"`), which found nothing on Qdrant because the store matches whole directories; the prefix is now read as `src/`, and the in-memory test store behaves like Qdrant so the gap cannot hide again. Added the `duplicate_code` MCP tool and `repolens duplicates`, which list groups of near-identical code across the index from the stored vectors, with no embedding call. Tested with unit tests, the store contract and an integration test against a real Qdrant, the MCP client and the CLI. M13 is complete.
- Next: merge the v0.18.0 release PR, then M14 (churn hotspots from git history). The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: the bug survived because the in-memory store used in unit tests matched any string prefix, while Qdrant only matches whole directories, so the tests passed where real use failed. Fixing only the caller would have left the same trap for the next feature, so the fake store was changed to match Qdrant and a shared contract test now runs the same check on both. A test double is only useful if it fails in the same places as the real thing.
- LinkedIn: repolens can now list groups of near-identical functions across a codebase, which makes it easier to find code worth merging before adding more.

## 2026-12-04 M14 Churn hotspots
- Built: the `change_hotspots` MCP tool and `repolens hotspots`. They read how often git changed each indexed file (non-merge commits, lines and the last change date, optionally `--since "6 months ago"`) and weight it by how many files import it, so a file that changes often and that much of the code depends on comes first. `repolens serve --root <path>` tells the MCP server where the checkout is (`--watch` sets it too). Tested with a pure parser test, real temporary git repos (merges, renames, binary files, subdirectory roots, `--since`), the in-process MCP client, the CLI, and a run on repolens's own history against a real Qdrant: `src/language.ts` came out on top with 8 commits in 3 months and 19 importers.
- Next: co-change pairs (files that change in the same commits without an import link), which finishes M14. The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: the score is commits times (importers + 1). It counts commits rather than lines, because one large reformat should not outrank a file someone touches every week, and the + 1 keeps files that nothing imports in the list by their commits alone. A plain product is easy to check by hand, which matters more for a ranking a person will act on than a tuned formula would.
- LinkedIn: repolens can now show which files change most often and how much of the codebase depends on each of them, which is a good first list of places to test harder or refactor.

## 2026-12-06 M14 Co-change pairs
- Built: the `co_change_pairs` MCP tool and `repolens cochange`. They read which files each commit changed and list pairs of indexed files that git usually changes together although neither imports the other, ranked by shared commits and a coupling score. Tested with a pure log parser test, real temporary git repos, unit tests for thresholds, ranking, filters and skipped commits, the in-process MCP client, the CLI, the full suite against a real Qdrant, and a run on repolens's own history: adding a language touches `src/chunker/parser.ts`, `src/language.ts` and `src/map/html.ts` together, with no import between them. M14 is complete.
- Next: merge the release PR for M14, then plan the next milestone. The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: coupling is shared commits divided by commits that changed either file (Jaccard), not by the commits of the less busy file. With the second formula a file changed twice, both times next to a file that changes every day, looks fully coupled, which is noise. Commits that touch more than 50 files are skipped from every count, so one formatting run cannot make the whole codebase look coupled.
- LinkedIn: repolens can now point out files that always change together even though the code never links them, which is often where a hidden dependency lives.

## 2026-12-07 M14 File experts and dependency audit
- Built: the `file_experts` MCP tool and `repolens experts`, which rank who wrote and maintains an indexed file or directory from non-merge commits, then lines changed, with each author's share of commits, lines, first and last change, the bus factor and how many changed files have a single author. Also `npm audit --omit=dev --audit-level=high` in CI, in the weekly Security workflow and in `npm run check`; the lockfile was updated so the audit passes (body-parser, cross-spawn, fast-uri and hono had advisories).
- Next: the remaining items are blocked on Needs Ardit (the Azure network policy and the npm token), plus the README demo GIF; otherwise, more history tools.
- Design decision: ownership counts commits instead of lines, because one large generated or reformatting commit should not make someone the owner, and lines only break ties. Author names come from `.mailmap` and emails are never read, so no personal address reaches the model.
- LinkedIn: repolens can now tell an AI assistant who knows a part of the codebase best, using only git history.

## 2026-12-08 M15 Changed symbols
- Built: a new milestone, M15 Review, and its first tool: `changed_symbols` (MCP) and `repolens changes [ref]`. They read the line-level git diff of the working tree (or of a branch since its merge base, plus untracked files) and list the functions, methods and classes it touches, whether each was added, modified or removed, how many lines changed in it, and how many other files call it. Merged the v0.20.0 release PR for M14. Tested with a diff parser test, real temporary git repos (renames, binary and untracked files, subdirectory roots, refs), unit tests for line attribution, filters and the out-of-date check, the in-process MCP client and the CLI. Qdrant could not be pulled locally (Docker Hub rate limit), so the Qdrant integration tests ran in CI only.
- Next: more review tooling in M15 (for example naming the symbols removed from a file by chunking its old version from git). The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: a changed line is credited to the smallest symbol that contains it, so editing one method lists that method instead of the method and its whole class. And instead of trusting that the index is current, the tool compares each stored chunk with the file on disk and says "index out of date" when they differ, because wrong line numbers that look right are worse than a warning.
- LinkedIn: repolens can now tell an AI assistant which functions a pending change touches and how many other files call each one, which is a quick way to see how risky a diff is before review.

## 2026-12-10 M15 Removed symbols
- Built: `changed_symbols` and `repolens changes` now name the functions, methods and classes deleted from a file that still exists, which were only counted as lines outside symbols before. The tool reads the file at the diff base with `git show`, chunks it with the same parsers as the index, and lists each symbol that is gone with its old line range and the other files that still call it by name. Tested with parser, git, domain, CLI and MCP tests on real temporary repositories.
- Next: more review tooling in M15 (for example a review summary that combines changed symbols, affected tests and change impact in one call). The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: old and current symbols are matched as a multiset by kind, parent and name, not by line position. Lines shift whenever code above them changes, so matching by position would call a moved function removed; counting names means a function only shows as removed when the file really has fewer of it than before, and a rename shows up as the old name removed plus the new one added.
- LinkedIn: repolens now tells you which functions a change deleted and which other files still call them, by reading the old version of the file from git.

## 2026-12-11 M15 Review summary
- Built: the `review_summary` MCP tool and `repolens review [ref]`. One call now answers the three questions a reviewer asks about a diff: which changed functions other files call (most calling files first), which changed files the most files import, and which test files to run, with warnings for files whose index is out of date or that are not indexed. Tested with unit tests on in-memory stores (100% of lines in `src/review.ts`), the in-process MCP client and CLI tests on real temporary git repos. Dependencies could not be installed in this session, so CI was the test gate; it caught a table formatting issue and two expected strings, which were fixed on the branch.
- Next: more review tooling in M15 (for example flagging changed symbols that have no test calling them). The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: the summary is built from the existing changed symbols and affected tests functions instead of a new query, and the file links are loaded once and passed to both. Composing tested pieces keeps the numbers identical to what `repolens changes` and `repolens tests` print, so the tools never disagree, and passing the links in avoids reading the whole index twice.
- LinkedIn: repolens can now give an AI assistant a one-page review of a pending change: which functions it touches that others depend on, and which tests to run.

## 2026-12-12 M15 Untested changes
- Built: the `untested_changes` MCP tool and `repolens untested [ref]`. For a pending change they list the changed functions and methods that no test calls, ranked by how many files call them, and separately those that tests call only by name without importing their file. Tested with unit tests on in-memory stores (100% of lines in `src/untested.ts`), the in-process MCP client and CLI tests on real temporary git repos; the full `npm run check` passed locally. Docker Hub rate-limited the Qdrant image pull, so the Qdrant integration tests ran in CI only. M15 is complete.
- Next: merge the release PR for M15. The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN); after that, a new milestone needs planning.
- Design decision: a test that calls a function's name only counts as testing it when the test file also imports that function's file, directly or a few levels away. Names repeat across a codebase (`parse`, `load`, `run`), so trusting the name alone would mark risky code as tested; those cases are listed apart as "by name only" so a person can check them instead of the tool guessing.
- LinkedIn: repolens can now tell you which functions a pending change touches that no test calls, before you open the pull request.


## 2026-12-14 M15 review fix and M16 Symbol context
- Built: a fix for git configs with `diff.noprefix` or mnemonic prefixes, which made changed_symbols, review_summary and untested_changes report nothing (the diff is now read with explicit `a/` and `b/` prefixes). Then the `symbol_context` MCP tool and `repolens context <name>`: one call returns a symbol's code, the names it calls with where each is defined, the places that call it and the tests that call it, each link labelled same file, imported or name only. Tested with unit tests on in-memory stores (100% of lines in `src/context.ts`), the in-process MCP client and CLI tests; the full `npm run check` passed locally. Docker Hub rate-limited the Qdrant image again, so the Qdrant integration tests ran in CI only.
- Next: more M16 context tools (for example a file-level context pack). The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: when a name is defined in more than one file, the tool returns an error listing the candidates instead of picking one. A model that gets the wrong function's callers and tests will edit with confidence in the wrong place, while an error costs it one more call with a path.
- LinkedIn: repolens can now hand an AI assistant one function together with what it calls, who calls it and which tests cover it, so it can edit without five separate lookups.

## 2026-12-15 M16 File brief
- Built: the `file_brief` MCP tool and `repolens brief <file>`. One call now tells a model what it needs before editing a file: each symbol with how many other files call it (files that import it, files that only match by name, and tests), what the file imports and which imports do not resolve, which files import it directly and within a few levels, and which tests to run. Tested with unit tests on in-memory stores (100% of lines in `src/brief.ts`), the in-process MCP client and CLI tests; the full `npm run check` passed locally. Docker was not available, so the Qdrant integration tests ran in CI only.
- Next: more M16 context tools, or plan the next milestone. The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: usage is counted in distinct calling files, not call sites. A file that calls a function twenty times is still one place to check when the function changes, so files are the honest measure of how far an edit reaches. The tool also reuses the change impact, dependency and affected test functions instead of its own query, so it can never disagree with them.
- LinkedIn: repolens can now give an AI assistant a one-page brief of a file before it edits it: which functions others depend on, who imports it and which tests to run.

## 2026-12-16 M16 Task context
- Built: the `task_context` MCP tool and `repolens task "<description>"`. Given a task in plain words, one call returns the files to look at first with the functions that matched in each, how many files import each one, how those files import each other, and which tests to run. Tested with unit tests on in-memory stores with real chunks and a deterministic fake embedder (100% of lines in `src/task.ts`), the in-process MCP client, the stdio contract test and CLI tests; the full `npm run check` passed locally. Docker was not available, so the Qdrant integration tests ran in CI only. M16 is complete.
- Next: merge the release PR for M16 (v0.23.0). The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN); after that, a new milestone needs planning.
- Design decision: files are ranked by where their first hit appears in the search results, not by adding up the scores of all their hits. Adding scores rewards large files that contain many loosely related chunks, while the first hit keeps the file with the exact or closest match on top, which is what a model needs to start editing.
- LinkedIn: repolens can now take a task written in plain words and tell an AI assistant which files to open first, how they connect and which tests to run.

## 2026-12-18 M17 Project control
- Built: `.repolensignore` files, which keep paths out of the index (or bring gitignored ones back with `!`) without editing `.gitignore`, in the walker and in watch mode. Also three MCP prompts, `review_change`, `start_task` and `before_editing`, which Claude Code shows as slash commands: each one runs `review_summary`, `task_context` or `file_brief` and hands the model one message with short instructions and the real output. Tested with walker unit tests, the in-process MCP client (including a review on a real temporary git repo) and the stdio contract test; the full `npm run check` passed locally. Docker was not available, so the Qdrant integration tests ran in CI only.
- Next: more M17 project control (for example a project config file for default index name and filters). The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: the prompts run the tools and include their output instead of only telling the model which tools to call. That saves the model a round trip and makes the slash command show exactly what the tools would return, and because the prompts call the same functions as the tools, the two can never disagree.
- LinkedIn: repolens now gives Claude Code slash commands that hand the model a ready review of a pending change, or a starting point for a task, in one step.

## 2026-12-19 M17 Project config and repolens init
- Built: a per-project `repolens.json` that sets the index name and the max file size for every command run in or under the project, and `repolens init [--mcp]`, which writes it with an index named after the directory and adds a `repolens serve --watch .` server to Claude Code's `.mcp.json` without touching other servers. Tested with unit tests on real temp directories (100% of lines in `src/config.ts` and `src/init.ts`), CLI tests for the precedence, lookup, errors and init, and a manual run of the built CLI; the full `npm run check` passed locally. Docker was not available, so the Qdrant integration tests ran in CI only. M17 is complete.
- Next: merge the release PR for M17. The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN); after that, a new milestone needs planning.
- Design decision: the config lookup starts from the directory a command works on and stops at the git root. Running `repolens index ../other` from inside another repo must not reuse this repo's index name, because the incremental pass would then delete this repo's chunks as "removed files". Stopping at the git root also keeps a stray file in the home directory from changing every project.
- LinkedIn: repolens now sets itself up per project with one command, so each repository gets its own index and Claude Code finds the server without manual config.

## 2026-12-20 M18 Architecture guard
- Built: `call_path` / `repolens callpath`, which shows the shortest chains of calls from one symbol to another with the call site of each step, and import boundary rules: a `boundaries` list in `repolens.json` checked by `repolens boundaries` (exit 1 on a violation, so it can gate CI) and the `boundary_violations` MCP tool. Two builders worked in parallel worktrees; call path shipped in PR #83 and boundaries in the follow-up PR after merging main and resolving the doc conflicts. The full `npm run check` passed locally (1569 tests). Docker Hub rate-limited the Qdrant image here, so the Qdrant integration tests ran in CI only. M18 is complete.
- Next: merge the release PR for M18 (v0.25.0). The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN); after that, a new milestone needs planning.
- Design decision: the boundaries command uses two failure exit codes, 1 when rules are broken and 2 when no rules are configured. A CI job that runs `repolens boundaries` should fail loudly when someone deletes the rules, but a log reader should still be able to tell "the architecture is broken" apart from "the check is not set up". Reusing one code for both would hide the second case behind the first.
- LinkedIn: repolens can now enforce simple architecture rules, such as the UI never importing the database layer, and fail a CI build when a change breaks one.

## 2026-12-22 M18 review fix and M19 MCP over HTTP
- Built: main was red because `call_path` ran one store query for every name it visited, up to 5000 in a row, and timed out on CI. It now reads a whole search level with one query (PR #87), and the slow test went from 7.4 s on CI to about 0.2 s locally. Then `repolens serve --http`, which serves the same tools and prompts over HTTP so several clients can share one server, with Host and Origin checks and a bearer token that is required beyond localhost. Tested with unit tests on real sockets, the MCP client SDK, CLI tests and a contract test against a real process. Two sections that appeared twice in docs/tools.md were removed. Docker Hub rate-limited the Qdrant image, so the Qdrant integration tests ran in CI only.
- Next: more M19 work (for example `repolens init --mcp` writing an HTTP entry). The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: the HTTP server keeps no sessions; every request is answered on its own. All repolens tools only read the index, so a session would store nothing useful, while it would need expiry, cleanup and handling for clients that come back after a restart. The cost is that the server cannot push messages to clients, which no tool needs today.
- LinkedIn: repolens can now run as one shared local server, so several AI assistants can read the same code index without each starting its own copy.

## 2026-12-23 M19 Several projects on one server
- Built: `repolens serve --http --project <path>`, which can be repeated to index, watch and serve several repositories from one process, each at its own URL (`/mcp/<index>`), and `repolens init --mcp --http`, which writes the matching entry into a project's `.mcp.json`. Also two fixes: `serve --watch` now honours `maxFileSize` from `repolens.json`, and a server that cannot start (for example because the port is taken) closes its file watchers so the process exits. Tested with unit tests, CLI tests, the MCP client SDK and an end-to-end test on real Qdrant with two watched projects. M19 is complete.
- Next: merge the release PR for M19, then plan a new milestone. The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: the project is part of the URL and not an argument on each tool. With an argument, a model could forget it and get answers from the wrong repository, and all 28 tool schemas would grow. With a URL per project, the client's config picks the repository once and every tool works unchanged.
- LinkedIn: repolens can now serve several repositories from one local process, and each AI assistant connects to exactly the project it is working on.

## 2026-12-24 M20 Tool selection
- Built: `repolens serve --tools core,review` and a `tools` key in `repolens.json`, which limit the MCP tools a server offers, and `repolens tools`, which lists every tool by group with the size of its definition. All 28 definitions are about 7,400 tokens (estimated at 4 characters per token); `core,review` is about 2,200. Tested with unit tests, CLI tests, the in-process MCP client and a real stdio process. M20 is complete.
- Next: merge the release PR for M20, then plan a new milestone. The M3 smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN); the proxy still answered 403 for Azure today.
- Design decision: all tools stay on by default and a project opts into fewer. A smaller default would save context for everyone, but existing users would lose tools after an update without knowing why. The `repolens tools` command shows the cost instead, so the choice is made with numbers.
- LinkedIn: repolens can now serve only the tools a project needs, because every tool an AI assistant can see takes up part of its working memory.

## 2026-12-26 M21 Type hierarchy
- Built: the symbol graph now records which types extend or implement which (TS/JS, Python, C#, Java, Kotlin, Scala, Swift, PHP, Ruby, Rust, C++), and the `type_hierarchy` MCP tool and `repolens hierarchy <name>` list a type's supertypes and subtypes several levels deep. `find_references` lists subtypes too. An index built by an older version needs one `repolens index` run; only the graph is rewritten, nothing is embedded again.
- Fixed: the PR title check had been failing at startup without blocking anything, so titles went unchecked. It is now one small shell step.
- Next: M21 method implementations (which methods implement `Shape.area`), then subtypes in change impact. The Azure smoke test and the M7 items are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN); the proxy still answered 403 for Azure today.
- Design decision: the graph stores only the base type's name as written, and works out which `Base` is meant when the question is asked, using the imports of the file. Storing the resolved file would be faster to read, but moving one file would leave wrong links in files that did not change. Reading all inheritance edges once per question keeps it fast enough.
- LinkedIn: repolens can now tell an AI assistant every class that implements an interface before it changes that interface, across eleven languages.

## 2026-12-27 M21 Method implementations and subtypes in change impact
- Built: the `method_implementations` MCP tool and `repolens implementations Shape.area` list every method that implements or overrides a method, the base methods it overrides, and the subtypes that have no version of their own. `change_impact`, `file_brief` and `review_summary` now count the files whose types extend or implement a changed type, and `affected_tests` picks test fakes that implement a changed interface. This finishes M21.
- Next: M22, starting with renamed imports (`import { A as B }`) in the type links. The Azure smoke test, the real-repo benchmark and npm publishing are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN); the proxy still answered 403 for Azure today.
- Design decision: overrides are computed when the question is asked and not stored in the index. Storing them would make reads a little faster, but editing a base class would leave wrong links in files that did not change. The lookup only touches the relatives of one type, so it stays fast without that risk.
- LinkedIn: repolens can now list every implementation of an interface method, and every class that is still missing one, before you change the interface.

## 2026-12-28 M22 Renamed imports, and a fix for method implementations
- Built: a class that extends a type under another name (`import { Shape as Base }`, then `extends Base`) is now linked to `Shape` in `type_hierarchy`, `method_implementations` and `change_impact`, for TypeScript, Python, Kotlin, Scala, Rust, PHP and C#. `find_references` lists the import under the original name and shows the new one. An index built by an older version needs one `repolens index` run; nothing is embedded again.
- Fixed: `method_implementations` no longer takes a field such as `size = area(this)` for an implementation of `area`.
- Next: M22 C# partial classes, then overriding methods in change impact. The Azure smoke test, the real-repo benchmark and npm publishing are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: the new name is translated back to the original while the file is indexed, not when a question is asked. That is safe because the import and the class using it sit in the same file, so they always change together. Links between files are still worked out at question time, because those can go stale.
- LinkedIn: repolens now follows a class to its real base type even when the import gives that type a different name.

## 2026-12-30 M22 C# partial classes and overrides in change impact
- Built: `type_hierarchy` and `method_implementations` now treat the parts of a C# partial class as one type, so a method written in `Circle.Area.cs` counts when `Circle.cs` names the base class. `change_impact` and `review_summary` name the methods in other files that override a changed method, at any inheritance depth. Tested with unit tests, the MCP client and a run against real Qdrant. An index built by an older version needs one `repolens index` run; nothing is embedded again. M22 is complete.
- Next: M23, starting with types written on one line, whose class chunk is lost today because it gets the same id as its method. The Azure smoke test, the real-repo benchmark and npm publishing are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN); the proxy still answered 403 for Azure today.
- Design decision: the parts of a class are joined by their full name, including the namespace, and not by the class name alone. Many C# projects have several classes called `Order` or `Settings`, and joining those would give confident wrong answers. The full name is saved in the symbol graph, which can be rebuilt without paying for new embeddings.
- LinkedIn: repolens now tells you which methods override the one you just changed, even when a C# class is split across several files.

## 2026-12-31 M23 Precise symbols
- Built: a class and its method written on one line are now both in the index, where before one replaced the other and the file was embedded again on every run. `change_impact` answers for a method that an interface only declares, with its callers and implementations. `symbol_context` describes a C# partial class with the code, calls, callers and tests of all its parts. Tested with unit tests, the MCP client and a run against real Qdrant. The next `repolens index` run embeds only the files that have several symbols on the same lines. M23 is complete.
- Next: M24, starting with the class members written after the first method, which are in no chunk today. The Azure smoke test, the real-repo benchmark and npm publishing are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: each piece of code is stored under an id made from its file, line and content, and two symbols on one line got the same id. The simple fix is to add the symbol name to every id, but then every existing index would have to be embedded, and paid for, again. A number is added only from the second symbol on a line, so all other ids stay the same.
- LinkedIn: repolens can now tell you who calls and who implements an interface method before you change it, and it shows a C# class that is split over several files as one class.

## 2027-01-01 M24 Whole types
- Built: code that a class declares below its first method (properties, fields, constants) was in no chunk and could not be found. It is now indexed in every language with class bodies, and `get_symbol`, `symbol_context`, `change_impact` and `changed_symbols` treat it as part of its class. Types nested in Java and C# interfaces have their own chunks, TypeScript decorators belong to their method, and `symbol_context` shows a method that is spread over the files of a C# partial class. Checked with unit tests, the MCP client, real Qdrant, and about 1,400 real source files in which no such chunk overlapped another. The next `repolens index` run embeds only the files that contain such code. M24 is complete.
- Fixed after the release: the CI run of the 0.32.0 release commit failed on a timeout in a `duplicate_code` test with 2,000 chunks. Grouping walked long chains of similar code again and again; it now shortens them as it goes, and that test has a longer time limit.
- Next: M25, starting with comments at the end of a field line, which pull that line into the method below. The Azure smoke test, the real-repo benchmark and npm publishing are still blocked on Ardit (allow `*.openai.azure.com`, NPM_TOKEN).
- Design decision: the late members became small chunks of their own instead of being added to the class chunk. A chunk is always an exact slice of a file, and several tools depend on that, for example to notice that the index is out of date. Keeping that rule meant teaching the tools one new kind of chunk, but every line number they report stays true.
- LinkedIn: repolens skipped the properties written below the first method of a class, and now it finds them and shows them with the class.
