# Configuration

repolens reads all settings from environment variables (see `.env.example`). Nothing secret is stored in the repo.

| Variable                            | Meaning                                                                                                                            | Default    |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `QDRANT_URL`                        | Qdrant REST URL, e.g. `http://localhost:6333`. Required by every command except `index --dry-run` and `bench` (without `--qdrant`) | none       |
| `QDRANT_API_KEY`                    | API key for a secured Qdrant                                                                                                       | none       |
| `REPOLENS_INDEX`                    | Index to use when `--index` is not given (it wins over `repolens.json`): 1-48 letters, digits, `-` or `_`, not ending in `_graph`  | `repolens` |
| `REPOLENS_HTTP_TOKEN`               | Bearer token that clients of `repolens serve --http` must send. Required when `--host` is not a loopback address                   | none       |
| `REPOLENS_EMBEDDINGS`               | `auto`, `azure` or `local` (see [providers](providers.md))                                                                         | `auto`     |
| `AZURE_OPENAI_ENDPOINT`             | Azure OpenAI resource URL                                                                                                          | none       |
| `AZURE_OPENAI_API_KEY`              | Azure OpenAI key                                                                                                                   | none       |
| `AZURE_OPENAI_EMBEDDING_DEPLOYMENT` | Deployment name of `text-embedding-3-small`                                                                                        | none       |

Each index name maps to two Qdrant collections: `<name>` holds the chunks and `<name>_graph` the symbol graph. The name comes from `--index`, then `REPOLENS_INDEX`, then the `index` key of `repolens.json`, then `repolens`. It must start with a letter or digit and must not end in `_graph`. Start Qdrant with `docker compose up -d qdrant`.

## Commands

| Command                                  | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `repolens doctor`                        | Checks Node, Qdrant and the embedding configuration. Exits 1 if a check fails                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `repolens index <path>`                  | Chunks and embeds a directory, re-embedding only changed files and removing deleted ones                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `repolens index <path> --dry-run`        | Only walks the directory and counts files per language (no Qdrant, no embeddings)                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `repolens watch <path>`                  | Indexes once, then re-indexes changed files as you edit; `--debounce <ms>` (default 300)                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `repolens search "<query>"`              | Hybrid search; `-n` result count, `--path` prefix, `--language`, `--semantic` (no name boost)                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `repolens serve`                         | Serves the index over MCP on stdio, or over HTTP with `--http [port]` (default 7420) and `--host <host>` (see [below](#serving-over-http)); `--project <path>` (repeatable, with `--http`) serves [several projects](#several-projects-on-one-server); `--watch <path>` indexes and keeps it fresh; `--root <path>` for `change_hotspots`, `co_change_pairs`, `file_experts`, `changed_symbols`, `review_summary` and `untested_changes`; `--tools <names>` serves only some tools (see [choosing tools](#choosing-tools)) |
| `repolens tools [names]`                 | Lists the MCP tools by group, which ones `serve` offers with this `repolens.json` (or with the given names) and the size of their definitions; `--json` for scripts                                                                                                                                                                                                                                                                                                                                                        |
| `repolens map`                           | Writes a self-contained HTML dependency map; `-o` output file, `--path` prefix filter                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `repolens deps <file>`                   | Files a file imports and files that import it; `--direction imports\|importers\|both`, `--depth` 1 to 5 (default 1), `--json`                                                                                                                                                                                                                                                                                                                                                                                              |
| `repolens impact <file>`                 | What a change to a file or symbol can reach; `--symbol <name>`, `--depth` 1 to 5 (default 1), `--json`                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `repolens tests <files...>`              | Test files to run after changing files; `--changed [ref]` takes them from git, `--root`, `--depth` 1 to 5 (default 3), `--json`                                                                                                                                                                                                                                                                                                                                                                                            |
| `repolens hotspots`                      | Files git changed most, weighted by importers; `--root`, `--since <date>`, `--path`, `--language`, `--limit`, `--json`                                                                                                                                                                                                                                                                                                                                                                                                     |
| `repolens cochange`                      | Files git changes together without importing each other; `--root`, `--since <date>`, `--path`, `--language`, `--include-tests`, `--include-linked`, `--min-together`, `--min-coupling`, `--limit`, `--json`                                                                                                                                                                                                                                                                                                                |
| `repolens experts [path]`                | Who wrote and maintains a file or directory, ranked by commits; `--root`, `--since <date>`, `--language`, `--include-tests`, `--limit`, `--json`                                                                                                                                                                                                                                                                                                                                                                           |
| `repolens changes [ref]`                 | Symbols changed in the working tree (or since the merge base with `ref`) and how many files call them; `--root`, `--path`, `--language`, `--include-tests`, `--json`                                                                                                                                                                                                                                                                                                                                                       |
| `repolens review [ref]`                  | One review page: called symbols, changed files by importers and tests to run; `--root`, `--path`, `--language`, `--include-tests`, `--depth` 1 to 5 (default 3), `--limit` 1 to 50 (default 10), `--json`                                                                                                                                                                                                                                                                                                                  |
| `repolens untested [ref]`                | Changed functions no test calls, and those tests call only by name; `--root`, `--path`, `--language`, `--depth` 1 to 5 (default 3), `--limit` 1 to 50 (default 20), `--json`                                                                                                                                                                                                                                                                                                                                               |
| `repolens context <name>`                | One symbol's code with what it calls, who calls it and which tests call it; `--path`, `--depth` 1 to 5 (default 3), `--limit` 1 to 50 (default 20), `--json`                                                                                                                                                                                                                                                                                                                                                               |
| `repolens boundaries`                    | Checks the import links against the `boundaries` rules in `repolens.json`; `--path`, `--include-tests`, `--json`. Exits 1 on violations, 2 when no rules are configured                                                                                                                                                                                                                                                                                                                                                    |
| `repolens callpath <from> <to>`          | Shortest call chains from one symbol to another; `--path`, `--max-depth` 1 to 8 (default 5), `--limit` 1 to 10 (default 3), `--json`                                                                                                                                                                                                                                                                                                                                                                                       |
| `repolens hierarchy <name>`              | What a type extends or implements and what extends or implements it; `--path`, `--direction`, `--depth` 1 to 10 (default 3), `--limit` 1 to 200 (default 50), `--json`                                                                                                                                                                                                                                                                                                                                                     |
| `repolens implementations <Type.method>` | Methods that implement or override a method, and the ones it overrides; `--path`, `--depth` 1 to 10 (default 10), `--limit` 1 to 200 (default 50), `--json`                                                                                                                                                                                                                                                                                                                                                                |
| `repolens bench <path> --queries <file>` | Index time, search latency and recall; `--mode hybrid\|semantic` (see [benchmarks](benchmarks.md))                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `repolens status`                        | Shows file, chunk and language counts, provider, vector size and warnings for one index; `--json`                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `repolens init [path]`                   | Writes `repolens.json` with an index named after the directory; `--index <name>`, `--mcp` also adds the server to `.mcp.json`, `--mcp --http [port]` adds a shared HTTP server instead, `--force` overwrites existing entries                                                                                                                                                                                                                                                                                              |
| `repolens indexes`                       | Lists the indexes in Qdrant with chunk, file and dimension counts                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `repolens drop <name> --yes`             | Deletes an index and its graph; refuses without `--yes`                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Every command that reads or writes the index takes `--index <name>` (see above). `index --max-file-size <bytes>` (also accepted by `watch`) skips larger files (default 1 MiB). The walker respects nested `.gitignore` files and skips binary files.

## Project config (repolens.json)

A `repolens.json` file gives a project its own defaults, so you do not repeat flags. `repolens init` writes one.

```json
{
  "index": "my-project",
  "maxFileSize": 524288,
  "boundaries": [
    {
      "from": "src/ui",
      "disallow": ["src/db", "src/internal"],
      "allow": ["src/db/types"],
      "description": "The UI talks to the API layer, never to the database"
    }
  ]
}
```

Keys:

- `index`: the index name, with the same rules as `--index`.
- `maxFileSize`: default for `--max-file-size`, in bytes (a positive integer).
- `boundaries`: up to 100 import rules for `repolens boundaries` and the `boundary_violations` tool (see below).
- `tools`: the MCP tools `repolens serve` offers, as tool or group names, for example `["core", "call_graph"]` (see [choosing tools](#choosing-tools)). Without it every tool is served.
- `$schema`: optional string, accepted and ignored (for editors).

Lookup: `index` and `watch` start at their path argument, `serve --watch <path>` starts at that path, `serve --project <path>` starts at each project, and every other command starts at the current directory. repolens looks for `repolens.json` there, then in each parent directory, and stops at the directory that contains `.git`. `init`, `indexes` and `drop` never read it.

Precedence:

- Index: `--index`, then `REPOLENS_INDEX` (if not empty), then `repolens.json`, then `repolens`.
- Tools: `--tools`, then `repolens.json`, then every tool.
- Max file size: `--max-file-size`, then `repolens.json`, then the built-in default.

Unknown keys, invalid JSON and invalid values are errors: the command prints the file path and the problem, exits with code 1 and does not run.

### Boundaries

Each rule says which directories may not import which: files under `from` must not import files under any `disallow` directory, except files under an `allow` directory. `description` is optional and is shown with the violations.

- `from`, `disallow` and `allow` are directories relative to the repo root, written with `/` (a leading `./` and a trailing `/` are fine). They match whole path segments, so `src/ui` covers `src/ui/a.ts` and not `src/uikit/a.ts`. `from` may be `.` to cover the whole repo; `disallow` and `allow` entries may not be the root. Absolute paths and `..` segments are errors.
- `disallow` is a non-empty array. `allow` lists exceptions inside a disallowed directory, such as `src/db/types` above.
- Unknown keys inside a rule are errors, and every message names the rule, for example `repolens.json: "boundaries[2].disallow" must be a non-empty array of strings`.
- Test files are skipped as importers unless `--include-tests` (or `include_tests`) is set. An import of a file by itself never counts.
- A rule whose `from` matches no indexed file gets a warning, since it is usually a typo.

`repolens boundaries` prints the violations and exits with code 1, so it can gate CI after `repolens index`. `repolens serve` reads the same rules for the `boundary_violations` tool.

A `.repolensignore` file keeps files out of the index without touching `.gitignore`. It uses the same syntax, works in any directory and is applied after the `.gitignore` in that directory, so its patterns win there. A `!` pattern re-includes a file that a `.gitignore` ignored, as long as the file's parent directory is not itself excluded. `watch` reloads it and re-indexes when it changes.

```gitignore
# .repolensignore
docs/generated/
*.snap
!dist/keep.js
```

## Choosing tools

An MCP client usually gives its model the definition of every tool the server lists, so tools you never use still take up context. All 30 definitions are about 32,000 characters, roughly 8,100 tokens. Serve only what you need, with `tools` in `repolens.json` or on the command line:

```bash
repolens serve --tools core,review
repolens tools                # every tool by group, which ones serve offers here, and their size
repolens tools core,review    # preview another selection
```

| Group     | Tools                                                                                                                          |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `core`    | `search_code`, `get_symbol`, `list_files`, `file_context`, `symbol_outline`, `index_status`                                    |
| `context` | `task_context`, `file_brief`, `symbol_context`                                                                                 |
| `graph`   | `find_references`, `call_graph`, `call_path`, `type_hierarchy`, `method_implementations`, `file_dependencies`, `change_impact` |
| `review`  | `changed_symbols`, `review_summary`, `untested_changes`, `affected_tests`                                                      |
| `audit`   | `unused_symbols`, `unimported_files`, `import_cycles`, `hub_files`, `boundary_violations`, `similar_code`, `duplicate_code`    |
| `history` | `change_hotspots`, `co_change_pairs`, `file_experts`                                                                           |

Group and tool names can be mixed, and `all` selects everything, which undoes a selection in `repolens.json`. An unknown name is an error. A tool that is left out is not listed, and calling it returns an error. The three prompts always work, because they run their analysis on the server. `repolens tools` needs no Qdrant; its token counts are estimates (4 characters per token), since the real number depends on the client's model. Restart the server after changing the selection.

## Serving over HTTP

`repolens serve --http [port]` serves the same tools and prompts at `http://127.0.0.1:7420/mcp` (MCP Streamable HTTP) instead of stdio, so several editors and agents share one process, one watcher and one loaded embedding model. It works together with `--watch`, `--root` and `--index`. The URL is printed to stderr.

- It listens on `127.0.0.1` by default. `--host` with any address that is not loopback is refused unless `REPOLENS_HTTP_TOKEN` is set.
- When `REPOLENS_HTTP_TOKEN` is set, every request must send `Authorization: Bearer <token>`; others get a 401. The token is read from the environment only, so it does not show up in the process list.
- On a loopback address the `Host` header must be a loopback name, and an `Origin` header must always be one, so a web page cannot read the index through your browser. Other values get a 403.
- The server is stateless: each POST stands alone, and GET and DELETE return 405. Request bodies are limited to 4 MiB.
- Traffic is plain HTTP, so the token and your code are readable on the network. Beyond your own machine, put a TLS proxy or an SSH tunnel in front of it.

### Several projects on one server

```bash
repolens serve --http --project ~/code/web --project ~/code/api
```

Each `--project` directory is indexed, watched and served at `/mcp/<index>`, for example `http://127.0.0.1:7420/mcp/web`. All of them share one process and one embedding model.

- Each project uses its own `repolens.json`: `index`, `maxFileSize`, `boundaries` and `tools` (`--tools` applies to all projects and wins). Without an `index` key the index is named after the directory, as `repolens init` does. `REPOLENS_INDEX` is ignored here, because one name cannot fit several projects.
- Two projects with the same index name are an error, because each index pass would delete the other project's files. Rename one with `repolens init <path> --index <name> --force`.
- `/mcp` without an index name answers 404 when several projects are served, so a client never reads the wrong project by accident. With one index, `/mcp` and `/mcp/<index>` both work.
- `--project` needs `--http` and cannot be combined with `--watch`, `--root` or `--index`. One server takes up to 20 projects.
- Projects are indexed one after the other before the server starts to answer, so the first start on large repositories takes a while.
- Everyone who can reach the server and has the token can read every project on it.

`repolens init [path] --mcp --http [port]` writes the matching entry to the project's `.mcp.json`:

```json
{
  "mcpServers": {
    "repolens": {
      "type": "http",
      "url": "http://127.0.0.1:7420/mcp/web",
      "headers": { "Authorization": "Bearer ${REPOLENS_HTTP_TOKEN:-}" }
    }
  }
}
```

The token is a variable reference, so the file can be committed. Set `REPOLENS_HTTP_TOKEN` in the environment of both the server and Claude Code, or leave it unset on localhost.

## Supported languages

TypeScript, TSX, JavaScript and JSX, Python, C#, Java, Go, Rust, Ruby, PHP, Kotlin, Swift, C, Scala and C++ are chunked per function, method and class, and their imports and calls go into the symbol graph. Other text files are split into 60-line windows and are searchable but have no graph edges.
