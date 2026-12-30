# repolens

Index a codebase into embeddings and a symbol graph so LLMs can search and navigate it fast. Ships as an MCP server.

## Quick start

**Requirements:** Node 22+

```bash
npm ci
npm run dev -- index <path>
npm run check  # runs everything CI runs: dependency audit, lint, format check, typecheck, coverage, build
```

`npm ci` also installs the git pre-commit hook (lint, format check and typecheck) from `.githooks/`.

## Usage

Start Qdrant, check your setup, index a repository and search it:

```bash
docker compose up -d qdrant
export QDRANT_URL=http://localhost:6333   # see .env.example for all variables
npm run dev -- doctor                     # checks Node, Qdrant and the embedding provider
npm run dev -- index <path>               # embeds changed files only; safe to re-run
npm run dev -- search "where do we open the database?" --language typescript --path src/ -n 5
npm run dev -- watch <path>               # index once, then re-index changed files while you edit
npm run dev -- map -o repolens-map.html   # interactive dependency map, open it in a browser
```

- `search` is hybrid by default: code-like words in the query (`parseConfig`, `load_settings`, `AuthService.login`, or a single word such as `login`) are looked up by exact symbol name and those chunks come first, then the closest chunks by meaning. Results found by name say `name match`. `--semantic` turns the name lookup off.
- `index` re-embeds only files whose chunks changed and removes files that were deleted. `--dry-run` just summarises files by language without Qdrant or embeddings.
- `watch` runs the same incremental pass once, then reruns it a short moment after files change (`--debounce <ms>`, default 300). Changes in paths the indexer skips (`.git`, `node_modules` and anything matched by a `.gitignore` or `.repolensignore`) do not start a pass. A failed pass prints an error and keeps watching. If the file watcher itself fails, it is restarted up to three times; after that the command prints the error and exits with code 1, so `serve --watch` never keeps serving a stale index silently. Stop it with Ctrl+C.
- Embeddings use Azure OpenAI when `AZURE_OPENAI_*` is set, otherwise a local model that needs no key (the first run downloads it). Force one with `REPOLENS_EMBEDDINGS=azure|local`.

- `map` writes one self-contained HTML file (no network needed to view it) with a zoomable graph of files and their imports. Search by path, filter by language, click a file to see what it imports and what imports it. `--path src/` limits it to a directory. Imports are linked by path for TS/JS, Python (`from pkg import mod` links to `pkg/mod.py` when that file exists), C/C++ (`#include`), Ruby (`require`), PHP (`use` and `require`), Java/Kotlin/Scala (class paths under any source root), Go (packages of modules declared in an indexed `go.mod`) and Rust (`crate::`, `self::` and `super::` paths). Third-party packages, standard libraries, C# namespaces and Swift modules are counted as unresolved, not drawn.

- `deps <file>` lists the indexed files a file imports and the files that import it, with the line and module of each import (`--direction imports|importers|both`, `--depth 1..5` default 1, `--json`). It uses the same path-based links as `map`, so packages, C# namespaces and Swift modules are not linked.

- `impact <file>` shows what a change to a file, or to one symbol of it (`--symbol <name>`), can reach: the files that import it up to `--depth 1..5` (default 1) the files with types that extend its types or methods that override its methods, and the files that call its symbols, grouped by link (`--json`). Name-only callers match by symbol name and may be unrelated.

- `tests <files...>` lists the test files to run after changing files: tests that import a changed file up to `--depth 1..5` (default 3), call its symbols, are named after it (`foo.test.ts`, `test_foo.py`, `FooTest.java`, `foo_test.go`) or are changed themselves, each with the reasons (`--json`). Name-only callers match by symbol name and may be unrelated. With `--changed` the files come from git instead: the working tree against `HEAD`, or with `--changed main` against the merge base with `main`, plus untracked files; `--root <path>` (default `.`) is the indexed root, and changed files that are not indexed (docs, config) are listed as skipped.

- `unused` lists functions and methods that nothing in the index calls or imports by name, as candidates for dead code (`--path <prefix>`, `--language <lang>`, `--include-tests`, `--json`). Usage is counted across the whole index, test files are skipped unless `--include-tests` (their calls still count), and entry points and implicit methods such as `main`, constructors and `__init__` are never listed. Matching is by name only, so check before deleting.

- `orphans` lists source files that no other indexed file imports, as dead-file candidates, with how many imports each makes (`--path <prefix>`, `--language <lang>`, `--include-tests`, `--json`). Test files and entry points such as `main`, `index`, `cli`, `bin/` and `scripts/` files are left out. Only TS/JS, Python, Ruby, Go and C/C++ headers are checked, and imports resolve by path, so files reached through packages or framework conventions can show up.
- `hubs` ranks files by how many other files import them, with their transitive reach and how many files each imports, as a guide to the central files to read first or change carefully (`--path <prefix>`, `--language <lang>`, `--include-tests`, `--limit <n>` from 1 to 100, `--json`). Test files are not counted unless `--include-tests` is set, and imports resolve by path, so files used through packages have lower counts than they should.
- `boundaries` checks the import links against the `boundaries` rules in `repolens.json` (for example `src/ui` must not import `src/db`) and lists each import that breaks one (`--path <prefix>`, `--include-tests`, `--json`). It exits with code 1 on violations, so it can gate CI, and with code 2 when no rules are configured. Test files are skipped as importers unless `--include-tests`; imports resolve by path only.
- `hotspots` ranks files by how often git changed them, weighted by how many files import them (`commits × (importers + 1)`), so code that changes often and that much depends on stands out (`--root <path>` default `.`, `--since <date>` such as `"6 months ago"`, `--path <prefix>`, `--language <lang>`, `--include-tests`, `--limit <n>` from 1 to 100, `--json`). Renames are not followed and test files are not counted unless `--include-tests` is set.
- `cochange` lists pairs of indexed files that git usually changes in the same commits but where neither imports the other, as candidates for hidden coupling (`--root <path>` default `.`, `--since <date>`, `--path <prefix>`, `--language <lang>`, `--include-tests`, `--include-linked`, `--min-together <n>` at least 2, default 3, `--min-coupling <x>` from 0 to 1, default 0.5, `--limit <n>` from 1 to 100, `--json`). Commits that change more than 50 indexed files are skipped, and pairs with an import link are left out unless `--include-linked` is set.
- `experts [path]` shows who wrote and maintains an indexed file or directory, from git history: authors ranked by non-merge commits that touched it, then lines changed, each with their share of commits, lines added and deleted, and first and last change, plus the bus factor (`--root <path>` default `.`, `--since <date>`, `--language <lang>`, `--include-tests`, `--limit <n>` from 1 to 50, default 10, `--json`). With no path the whole index is the scope. Commits that change more than 50 indexed files are skipped, renames are not followed, and author names follow `.mailmap` while emails are never read.
- `changes [ref]` lists the functions, methods and classes changed in the working tree (or since the merge base with `<ref>`), whether each was added, modified or removed, and how many other files call them (`--root <path>` default `.`, `--path <path>`, `--language <lang>`, `--include-tests`, `--json`). Use it to review a change before committing. The index should be current, and call sites match by name only.
- `review [ref]` prints one review page for the working tree (or since the merge base with `<ref>`): the changed symbols that other files call (most callers first), the changed types and methods that other files extend or override, the changed files ranked by how many files import them, and the test files to run (`--root <path>` default `.`, `--path <path>`, `--language <lang>`, `--include-tests`, `--depth <n>` from 1 to 5, `--limit <n>` from 1 to 50, `--json`). The index should be current, and call sites match by name only.
- `untested [ref]` lists the functions and methods changed in the working tree (or since the merge base with `<ref>`) that no test calls, and those that tests call only by name without importing their file (`--root <path>` default `.`, `--path <path>`, `--language <lang>`, `--depth <n>` from 1 to 5, `--limit <n>` from 1 to 50, `--json`). Use it before committing. The index should be current, and calls match by name only.
- `context <name>` shows one symbol's code with what it calls, who calls it and which tests call it (`--path <file>` when the name is defined in several files, `--depth <n>` from 1 to 5, `--limit <n>` from 1 to 50, `--json`). Use it before editing a symbol. Calls match by name, so name-only links may point at another symbol.
- `brief <file>` shows what to know before editing a file: its symbols with how many files use each, what it imports, who imports it and which tests to run (`--depth <n>` from 1 to 5, `--limit <n>` from 1 to 50, `--json`). Use it before editing a file. Calls match by name, so name-only counts may include unrelated symbols.
- `callpath <from> <to>` shows how one symbol reaches another through calls: the shortest chains with the call site of each step (`--path <file>` when `from` is defined in several files, `--max-depth <n>` from 1 to 8, `--limit <n>` from 1 to 10, `--json`). It exits 0 when there is no path. Calls match by name, so a path may pass through another symbol with the same name.
- `hierarchy <name>` shows what a class, interface, type or enum extends or implements and what extends or implements it (`--path <file>` when it is defined in several files, `--direction supertypes|subtypes|both`, `--depth <n>` from 1 to 10, `--limit <n>` from 1 to 200, `--json`). Types match by name, narrowed by imports, and the parts of a C# partial class count as one type.
- `implementations <Type.method>` shows which methods in subtypes implement or override a method, which base methods it overrides and which subtypes have none of their own (`--path <file>` when the type is defined in several files, `--depth <n>` from 1 to 10, `--limit <n>` from 1 to 200, `--json`). Types match by name, narrowed by imports.
- `task <description>` finds where to start for a task written in plain words: the best matching files with the symbols that matched in each, how those files import each other and which tests to run (`--files <n>` from 1 to 20, default 5, `--depth <n>` from 1 to 5, `--path <prefix>`, `--language <name>`, `--semantic`, `--include-tests`, `--json`). Test files are left out unless `--include-tests`. Matches are semantic and name based, links are resolved by path and test reasons by import or name.
- `similar <file>` finds code elsewhere in the index that is close in meaning to a file or one of its symbols, from the vectors already stored (`--symbol <name>` such as `AuthService.login`, `--scope <prefix>`, `--language <lang>`, `--include-same-file`, `--limit <n>` from 1 to 50, `--min-score <x>` from 0 to 1, default 0.8, `--json`). Use it to find code that already does what you are about to write, or copy-pasted code. A high score means similar meaning, not a proven duplicate.
- `duplicates` lists groups of near-duplicate code across the index, from the vectors already stored (`--path <prefix>`, `--language <lang>`, `--include-tests`, `--min-score <x>` from 0 to 1, default 0.95, `--limit <n>` groups from 1 to 50, `--json`). Use it to find copy-pasted code and refactoring candidates. A high score means near-identical meaning, so read the members before merging them.
- `outline [path]` lists the symbols (kind and line range, no code) of a file or of every indexed file under a directory, with methods under their class, as a cheap overview before reading code (`--language <lang>`, `--kind <kinds>` such as `class,function`, `--json`). At most 200 files and 500 symbols are shown.
- `cycles` lists groups of files that import each other in a ring, each with one shortest import loop and its lines, largest first, at most 50 (`--path <prefix>` keeps cycles that touch a file under it, `--json`). Imports resolve by path, so packages, C# namespaces and Swift modules are not linked.

- `bench <path> --queries <file>` measures index time, search latency and recall on a question set, without touching your index (see docs/benchmarks.md). More detail is in [docs/](docs/README.md).

### Several repositories

Each index name has its own pair of Qdrant collections, so indexing a second repository does not delete the first one, and a different embedding provider can use its own index. Pick the index with `--index <name>` on `index`, `search`, `watch`, `serve`, `map` and `bench --qdrant`, with `REPOLENS_INDEX`, or with the `index` key of a `repolens.json` (see [docs/configuration.md](docs/configuration.md)). Without any of them, the name is `repolens`.

```bash
npm run dev -- index ~/code/web --index web
npm run dev -- search "where is the cart total computed?" --index web
npm run dev -- indexes                    # every index, with chunk and file counts
npm run dev -- status --index web         # one index: counts, languages, embeddings, warnings (--json for raw output)
npm run dev -- deps src/auth.ts --index web --depth 2   # what src/auth.ts imports and what imports it (--json for raw output)
npm run dev -- impact src/auth.ts --symbol AuthService.login --depth 2   # who is affected by a change (--json for raw output)
npm run dev -- tests src/auth.ts src/db.ts --depth 2   # which tests to run after a change (--json for raw output)
npm run dev -- tests --changed main --index web        # the same for every file changed on this branch
npm run dev -- drop web --yes             # deletes the index and its graph
```

To serve one index to an MCP client, pass the same name to `serve`:

```bash
claude mcp add web --env QDRANT_URL=http://localhost:6333 -- npx -y @ardit175/repolens serve --index web
```

## Use with an MCP client

`repolens serve` exposes the index over stdio. It needs the same `QDRANT_URL` (and embedding variables) as `search`, and an index built with `repolens index`. Add `--watch <path>` (for example `repolens serve --watch .`) to index that directory first and keep the index fresh while the server runs. Progress goes to stderr so the MCP stream on stdout stays clean.

| Tool                     | What it does                                                                                                                                                                                                                                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_code`            | Hybrid search; arguments `query`, optional `limit` (1-20), `path`, `language`, `mode` (`hybrid` or `semantic`)                                                                                                                                                                                                               |
| `get_symbol`             | Code of a function, method, class or type by exact name (`AuthService.login` works); optional `path`                                                                                                                                                                                                                         |
| `list_files`             | Indexed files, optionally under a `path` prefix, with a `limit`                                                                                                                                                                                                                                                              |
| `file_context`           | One file as an outline of its symbols followed by their code                                                                                                                                                                                                                                                                 |
| `find_references`        | Every import of, call to and subtype of a name, with file, line and calling symbol; optional `limit` (1-200)                                                                                                                                                                                                                 |
| `call_graph`             | Callers or callees of a function as an indented tree; `direction` (`callers` default, `callees`), `depth` (1-5, default 2)                                                                                                                                                                                                   |
| `change_impact`          | Files that import a file (up to `depth` levels) files that call its symbols, extend its types or override its methods; optional `symbol`, `depth` (1-5, default 1)                                                                                                                                                           |
| `file_dependencies`      | Files a file imports and files that import it, with line and module of each import; `direction` (`imports`, `importers` or `both`, default `both`), `depth` (1-5, default 1)                                                                                                                                                 |
| `affected_tests`         | Test files to run after changing `paths` (1-50): tests that import a changed file (up to `depth` levels), call its symbols, are named after it or are changed, with reasons; optional `depth` (1-5, default 3)                                                                                                               |
| `unused_symbols`         | Functions and methods no call or named import refers to (likely dead code, matched by name); optional `path` prefix, `language`, `include_tests`                                                                                                                                                                             |
| `import_cycles`          | Groups of files that import each other in a ring, each with a shortest import loop; optional `path` prefix                                                                                                                                                                                                                   |
| `unimported_files`       | Source files no other indexed file imports (likely dead files; TS/JS, Python, Ruby, Go, C/C++ headers); optional `path` prefix, `language`, `include_tests`                                                                                                                                                                  |
| `hub_files`              | Files ranked by direct importers with transitive reach, as a guide to central files; optional `path`, `language`, `include_tests`, `limit`                                                                                                                                                                                   |
| `boundary_violations`    | Imports that break the `boundaries` rules in `repolens.json`; optional `path`, `include_tests`                                                                                                                                                                                                                               |
| `change_hotspots`        | Files git changed most, weighted by their direct importers; needs `serve --root <path>` or `--watch`; optional `since`, `path`, `language`, `include_tests`, `limit`                                                                                                                                                         |
| `co_change_pairs`        | Pairs of files git usually changes together with no import link between them (hidden coupling); needs `serve --root <path>` or `--watch`; optional `since`, `path`, `language`, `include_tests`, `include_linked`, `min_together`, `min_coupling`, `limit`                                                                   |
| `file_experts`           | Who wrote and maintains an indexed file or directory from git history, with commit shares, bus factor and single-author files; needs `serve --root <path>` or `--watch`; optional `path`, `since`, `language`, `include_tests`, `limit`                                                                                      |
| `changed_symbols`        | Functions, methods and classes changed in the working tree or since a branch point, with how many files call each; needs `serve --root <path>` or `--watch`; optional `ref`, `path`, `language`, `includeTests`                                                                                                              |
| `review_summary`         | One review page for a pending change: changed symbols that other files call (most callers first), changed types and methods that others extend or override, changed files by importers, and the tests to run; needs `serve --root <path>` or `--watch`; optional `ref`, `path`, `language`, `includeTests`, `depth`, `limit` |
| `untested_changes`       | Functions and methods changed in a pending change that no test calls, and those tests call only by name; needs `serve --root <path>` or `--watch`; optional `ref`, `path`, `language`, `depth`, `limit`                                                                                                                      |
| `symbol_context`         | One symbol's code with what it calls, who calls it and which tests call it; `name` (or `Class.method`); optional `path`, `depth`, `limit`                                                                                                                                                                                    |
| `file_brief`             | One file's symbols with how many files use each, its imports, its importers and the tests to run; `path`; optional `depth`, `limit`                                                                                                                                                                                          |
| `call_path`              | The shortest chains of calls from one symbol to another with the call site of each step; `from`, `to`; optional `path`, `maxDepth`, `limit`                                                                                                                                                                                  |
| `type_hierarchy`         | What a type extends or implements and what extends or implements it; `name`; optional `path`, `direction`, `depth`, `limit`                                                                                                                                                                                                  |
| `method_implementations` | The methods that implement or override a method and the base methods it overrides; `name` (`Type.method`); optional `path`, `depth`, `limit`                                                                                                                                                                                 |
| `task_context`           | Where to start for a task in plain words: the best matching files with the symbols that matched, how they import each other and the tests to run; `query`; optional `path`, `language`, `mode`, `files`, `depth`, `include_tests`                                                                                            |
| `similar_code`           | Code elsewhere in the index that is close in meaning to a file or one of its symbols, from stored vectors (no embedding call); optional `symbol`, `scope`, `language`, `include_same_file`, `limit`, `min_score`                                                                                                             |
| `duplicate_code`         | Groups of near-duplicate chunks across the index, from stored vectors (no embedding call); optional `path`, `language`, `include_tests`, `min_score`, `limit`                                                                                                                                                                |
| `symbol_outline`         | Symbols (kind and line range, no code) of a file or of every file under a directory; optional `path`, `language`, `kinds`                                                                                                                                                                                                    |
| `index_status`           | Index name, embedding provider, file and chunk counts, watcher state and warnings (no arguments)                                                                                                                                                                                                                             |

The server also offers three prompts, which Claude Code shows as slash commands (`/mcp__repolens__review_change`, ...): `review_change` (optional `ref`, `focus`) runs `review_summary` and asks for a review, `start_task` (`task`, optional `path`) runs `task_context` and asks for a plan, and `before_editing` (`file`) runs `file_brief` before an edit. See [docs/tools.md](docs/tools.md).

`find_references` and `call_graph` match by name only. repolens does not resolve types or modules, so two unrelated functions with the same name are reported together.

Claude Code:

```bash
claude mcp add repolens --env QDRANT_URL=http://localhost:6333 -- npx -y @ardit175/repolens serve
```

Or let repolens set up the project: `repolens init --mcp` writes `repolens.json` (an index named after the directory, used by every command run in or under it) and a `.mcp.json` that starts `repolens serve --watch .`. Commit both files so the whole team shares the setup.

```bash
npx -y @ardit175/repolens init --mcp
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "repolens": {
      "command": "npx",
      "args": ["-y", "@ardit175/repolens", "serve"],
      "env": { "QDRANT_URL": "http://localhost:6333" }
    }
  }
}
```

Every tool definition takes up context in the client's model. `repolens tools` shows what each one costs, and `repolens serve --tools core,review` (or `"tools": ["core", "review"]` in `repolens.json`) serves only the groups you use. See [choosing tools](docs/configuration.md#choosing-tools).

To share one server between several clients, serve over HTTP. This keeps one watcher and one loaded embedding model instead of one per client:

```bash
export REPOLENS_HTTP_TOKEN=$(openssl rand -hex 32)   # optional on localhost, required with --host
repolens serve --http --watch .                      # http://127.0.0.1:7420/mcp
claude mcp add --transport http repolens http://127.0.0.1:7420/mcp --header "Authorization: Bearer $REPOLENS_HTTP_TOKEN"
```

One server can also hold several projects. Each one is indexed, watched and served at its own URL, `/mcp/<index>`, and `repolens init --mcp --http` writes the matching `.mcp.json` entry in a project:

```bash
repolens init ~/code/web --mcp --http
repolens init ~/code/api --mcp --http
repolens serve --http --project ~/code/web --project ~/code/api   # /mcp/web and /mcp/api
```

See [Serving over HTTP](docs/configuration.md#serving-over-http) for the port, host and security rules.

The package is not on npm yet (see M7), so until then build it (`npm run build`) and use `"command": "node", "args": ["/path/to/repolens/dist/cli.js", "serve"]`. The server writes only protocol messages to stdout; errors go to stderr.

## Status

M1 to M2 are done (walker, language detection, chunking for TS/JS, Python and C#). M8 adds Java, Go, Rust, Ruby, PHP, Kotlin, Swift, C, Scala and C++ chunking and symbol graph. M3 is done except the opt-in Azure smoke test: embeddings, Qdrant storage, incremental `index`, `search` and `doctor`. M4 adds `repolens serve` with the MCP tools. M5 adds the symbol graph and the `find_references` and `call_graph` tools. M6 adds `repolens map`. M7 (polish) has the docs folder and the `bench` command; the real-repository benchmark, demo GIF and npm publish are still open.
