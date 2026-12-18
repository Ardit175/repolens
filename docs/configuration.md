# Configuration

repolens reads all settings from environment variables (see `.env.example`). Nothing secret is stored in the repo.

| Variable                            | Meaning                                                                                                                            | Default    |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `QDRANT_URL`                        | Qdrant REST URL, e.g. `http://localhost:6333`. Required by every command except `index --dry-run` and `bench` (without `--qdrant`) | none       |
| `QDRANT_API_KEY`                    | API key for a secured Qdrant                                                                                                       | none       |
| `REPOLENS_INDEX`                    | Index to use when `--index` is not given: 1-48 letters, digits, `-` or `_`, not ending in `_graph`                                 | `repolens` |
| `REPOLENS_EMBEDDINGS`               | `auto`, `azure` or `local` (see [providers](providers.md))                                                                         | `auto`     |
| `AZURE_OPENAI_ENDPOINT`             | Azure OpenAI resource URL                                                                                                          | none       |
| `AZURE_OPENAI_API_KEY`              | Azure OpenAI key                                                                                                                   | none       |
| `AZURE_OPENAI_EMBEDDING_DEPLOYMENT` | Deployment name of `text-embedding-3-small`                                                                                        | none       |

Each index name maps to two Qdrant collections: `<name>` holds the chunks and `<name>_graph` the symbol graph. The name comes from `--index`, then `REPOLENS_INDEX`, then `repolens`. It must start with a letter or digit and must not end in `_graph`. Start Qdrant with `docker compose up -d qdrant`.

## Commands

| Command                                  | What it does                                                                                                                                                                                                          |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `repolens doctor`                        | Checks Node, Qdrant and the embedding configuration. Exits 1 if a check fails                                                                                                                                         |
| `repolens index <path>`                  | Chunks and embeds a directory, re-embedding only changed files and removing deleted ones                                                                                                                              |
| `repolens index <path> --dry-run`        | Only walks the directory and counts files per language (no Qdrant, no embeddings)                                                                                                                                     |
| `repolens watch <path>`                  | Indexes once, then re-indexes changed files as you edit; `--debounce <ms>` (default 300)                                                                                                                              |
| `repolens search "<query>"`              | Hybrid search; `-n` result count, `--path` prefix, `--language`, `--semantic` (no name boost)                                                                                                                         |
| `repolens serve`                         | Serves the index over MCP on stdio; `--watch <path>` indexes and keeps it fresh; `--root <path>` for `change_hotspots`, `co_change_pairs`, `file_experts`, `changed_symbols`, `review_summary` and `untested_changes` |
| `repolens map`                           | Writes a self-contained HTML dependency map; `-o` output file, `--path` prefix filter                                                                                                                                 |
| `repolens deps <file>`                   | Files a file imports and files that import it; `--direction imports\|importers\|both`, `--depth` 1 to 5 (default 1), `--json`                                                                                         |
| `repolens impact <file>`                 | What a change to a file or symbol can reach; `--symbol <name>`, `--depth` 1 to 5 (default 1), `--json`                                                                                                                |
| `repolens tests <files...>`              | Test files to run after changing files; `--changed [ref]` takes them from git, `--root`, `--depth` 1 to 5 (default 3), `--json`                                                                                       |
| `repolens hotspots`                      | Files git changed most, weighted by importers; `--root`, `--since <date>`, `--path`, `--language`, `--limit`, `--json`                                                                                                |
| `repolens cochange`                      | Files git changes together without importing each other; `--root`, `--since <date>`, `--path`, `--language`, `--include-tests`, `--include-linked`, `--min-together`, `--min-coupling`, `--limit`, `--json`           |
| `repolens experts [path]`                | Who wrote and maintains a file or directory, ranked by commits; `--root`, `--since <date>`, `--language`, `--include-tests`, `--limit`, `--json`                                                                      |
| `repolens changes [ref]`                 | Symbols changed in the working tree (or since the merge base with `ref`) and how many files call them; `--root`, `--path`, `--language`, `--include-tests`, `--json`                                                  |
| `repolens review [ref]`                  | One review page: called symbols, changed files by importers and tests to run; `--root`, `--path`, `--language`, `--include-tests`, `--depth` 1 to 5 (default 3), `--limit` 1 to 50 (default 10), `--json`             |
| `repolens untested [ref]`                | Changed functions no test calls, and those tests call only by name; `--root`, `--path`, `--language`, `--depth` 1 to 5 (default 3), `--limit` 1 to 50 (default 20), `--json`                                          |
| `repolens context <name>`                | One symbol's code with what it calls, who calls it and which tests call it; `--path`, `--depth` 1 to 5 (default 3), `--limit` 1 to 50 (default 20), `--json`                                                          |
| `repolens bench <path> --queries <file>` | Index time, search latency and recall; `--mode hybrid\|semantic` (see [benchmarks](benchmarks.md))                                                                                                                    |
| `repolens status`                        | Shows file, chunk and language counts, provider, vector size and warnings for one index; `--json`                                                                                                                     |
| `repolens indexes`                       | Lists the indexes in Qdrant with chunk, file and dimension counts                                                                                                                                                     |
| `repolens drop <name> --yes`             | Deletes an index and its graph; refuses without `--yes`                                                                                                                                                               |

Every command that reads or writes the index takes `--index <name>` (see above). `index --max-file-size <bytes>` (also accepted by `watch`) skips larger files (default 1 MiB). The walker respects nested `.gitignore` files and skips binary files.

A `.repolensignore` file keeps files out of the index without touching `.gitignore`. It uses the same syntax, works in any directory and is applied after the `.gitignore` in that directory, so its patterns win there. A `!` pattern re-includes a file that a `.gitignore` ignored, as long as the file's parent directory is not itself excluded. `watch` reloads it and re-indexes when it changes.

```gitignore
# .repolensignore
docs/generated/
*.snap
!dist/keep.js
```

## Supported languages

TypeScript, TSX, JavaScript and JSX, Python, C#, Java, Go, Rust, Ruby, PHP, Kotlin, Swift, C, Scala and C++ are chunked per function, method and class, and their imports and calls go into the symbol graph. Other text files are split into 60-line windows and are searchable but have no graph edges.
