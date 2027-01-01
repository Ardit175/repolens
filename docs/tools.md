# MCP tools

`repolens serve` registers thirty read-only tools. All of them return text. A missing symbol or file comes back as an MCP error result (not a protocol error), so the model can read the message and try something else. `serve --tools` or `tools` in `repolens.json` limits which ones are served (see [choosing tools](configuration.md#choosing-tools)).

| Tool                     | Arguments                                                                                                                                                                                                                | Returns                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_code`            | `query`; optional `limit` (1-20, default 5), `path`, `language`, `mode`                                                                                                                                                  | Closest chunks with location, symbol, score and a code preview                                                                                                  |
| `get_symbol`             | `name` (`Class.method` works); optional `path`                                                                                                                                                                           | Full code of each matching function, method, class or type, with the members below its methods                                                                  |
| `list_files`             | optional `path` prefix, `limit` (default 200, max 1000)                                                                                                                                                                  | Indexed files                                                                                                                                                   |
| `file_context`           | `path`                                                                                                                                                                                                                   | An outline of the file's symbols, then their code                                                                                                               |
| `find_references`        | `name`; optional `limit` (1-200, default 50)                                                                                                                                                                             | Every import of, call to and subtype (`base type of X`) of the name, with file, line and calling symbol                                                         |
| `call_graph`             | `name`; optional `direction` (`callers` or `callees`), `depth` (1-5, default 2)                                                                                                                                          | An indented tree of callers or callees, with a cycle guard                                                                                                      |
| `file_dependencies`      | `path`; optional `direction` (`imports`, `importers` or `both`, default `both`), `depth` (1-5, default 1)                                                                                                                | The files it imports and the files that import it, each with line and module; its unresolved imports                                                            |
| `change_impact`          | `path`; optional `symbol`, `depth` (1-5, default 1)                                                                                                                                                                      | The files that import it, call its symbols, extend its types or override its methods, grouped by how they are linked                                            |
| `affected_tests`         | `paths` (1-50); optional `depth` (1-5, default 3)                                                                                                                                                                        | The test files to run after changing those files, each with the reasons it was picked                                                                           |
| `unused_symbols`         | optional `path` prefix, `language`, `include_tests`                                                                                                                                                                      | Functions and methods that no call and no named import refers to: likely dead code                                                                              |
| `import_cycles`          | optional `path` prefix                                                                                                                                                                                                   | Groups of files that import each other in a ring, each with one shortest import loop                                                                            |
| `unimported_files`       | optional `path` prefix, `language`, `include_tests`                                                                                                                                                                      | Source files that no other indexed file imports: likely dead files                                                                                              |
| `hub_files`              | optional `path` prefix, `language`, `include_tests`, `limit` (1-100, default 20)                                                                                                                                         | The files most other files import, ranked by direct importers, with transitive reach                                                                            |
| `boundary_violations`    | optional `path` prefix, `include_tests`; needs `boundaries` in `repolens.json`                                                                                                                                           |
| `change_hotspots`        | optional `since`, `path` prefix, `language`, `include_tests`, `limit` (1-100, default 20); needs `serve --root` or `--watch`                                                                                             | Files git changed most, weighted by their direct importers (commits × (importers + 1))                                                                          |
| `co_change_pairs`        | optional `since`, `path` prefix, `language`, `include_tests`, `include_linked`, `min_together` (2 or more, default 3), `min_coupling` (0-1, default 0.5), `limit` (1-100, default 20); needs `serve --root` or `--watch` | Pairs of files that git usually changes in the same commits but that do not import each other (hidden coupling)                                                 |
| `file_experts`           | optional `path` (a file or a directory, default the whole index), `since`, `language`, `include_tests`, `limit` (1-50, default 10); needs `serve --root` or `--watch`                                                    | Who wrote and maintains it: authors with commit share, lines and dates, the bus factor and how many files have a single author                                  |
| `changed_symbols`        | optional `ref`, `path` (file or directory), `language`, `includeTests`; needs `serve --root` or `--watch`                                                                                                                | The functions, methods and classes changed in the working tree (or since a branch point), added, modified or removed, with how many other files call each       |
| `review_summary`         | optional `ref`, `path` (file or directory), `language`, `includeTests`, `depth` (1-5, default 3), `limit` (1-50, default 10); needs `serve --root` or `--watch`                                                          | One review page for a pending change: changed symbols that other files call, types they extend, methods they override, changed files by importers, tests to run |
| `untested_changes`       | optional `ref`, `path` (file or directory), `language`, `depth` (1-5, default 3), `limit` (1-50, default 20); needs `serve --root` or `--watch`                                                                          | Functions and methods changed in a pending change that no test calls, and those tests call only by name                                                         |
| `symbol_context`         | `name` (or `Class.method`); optional `path`, `depth` (1-5, default 3), `limit` (1-50, default 20)                                                                                                                        | One symbol's code with what it calls, who calls it and which tests call it, in one call                                                                         |
| `file_brief`             | `path`; optional `depth` (1-5, default 3), `limit` (1-50, default 20)                                                                                                                                                    | One file's symbols with how many files use each, its imports, its importers and the tests to run, in one call                                                   |
| `call_path`              | `from` (or `Class.method`), `to`; optional `path`, `maxDepth` (1-8, default 5), `limit` (1-10, default 3)                                                                                                                | The shortest chains of calls from one symbol to another, with the call site of every step, in one call                                                          |
| `type_hierarchy`         | `name` (or `Parent.name`); optional `path`, `direction` (`supertypes`, `subtypes` or `both`, default `both`), `depth` (1-10, default 3), `limit` (1-200, default 50)                                                     | What the type extends or implements and what extends or implements it                                                                                           |
| `method_implementations` | `name` (`Type.method`); optional `path`, `depth` (1-10, default 10), `limit` (1-200, default 50)                                                                                                                         | The methods that implement or override the method, the ones it overrides and the subtypes without their own                                                     |
| `task_context`           | `query`; optional `path`, `language`, `mode` (`hybrid` or `semantic`), `files` (1-20, default 5), `depth` (1-5, default 3), `include_tests`                                                                              | The best matching files with the symbols that matched in each, how those files import each other and the tests to run, in one call                              |
| `similar_code`           | `path`; optional `symbol`, `scope`, `language`, `include_same_file`, `limit` (1-50, default 10), `min_score` (0-1, default 0.8)                                                                                          | Code elsewhere in the index that is close in meaning to a file or one of its symbols, with scores                                                               |
| `duplicate_code`         | optional `path` prefix, `language`, `include_tests`, `min_score` (0-1, default 0.95), `limit` (1-50, default 20)                                                                                                         | Groups of near-duplicate chunks across the index, with the best and weakest score of each group                                                                 |
| `symbol_outline`         | optional `path` (file or directory), `language`, `kinds`                                                                                                                                                                 | The symbols of a file or of every file under a directory, with kind and lines but no code                                                                       |
| `index_status`           | none                                                                                                                                                                                                                     | Index name, embedding provider, counts, watcher state and warnings                                                                                              |

## file_dependencies

Takes a `path` relative to the indexed root, for example `src/auth.ts`. It walks the import links between indexed files outward from that file, breadth first: `imports` follows what the file imports, `importers` follows what imports it, and `both` (the default) does both. `depth` sets how many levels to follow in each direction (1 to 5, default 1).

Each file is listed once, at its smallest depth. A file reached more than one level away shows the file it was reached via. Every import line shows the line number and the module specifier as written. The file's own imports that match no indexed file are listed under unresolved imports, with their line numbers. Each level shows at most 100 files; when files are left out, the level is marked truncated.

Links come from the same path-based resolvers as `repolens map`. Packages, C# namespaces and Swift modules are not linked, so their imports appear as unresolved.

```text
src/a.ts
Imports (2):
  src/b.ts  line 1  './b'
  src/c.ts  line 2  './c'  (depth 2 via src/b.ts)
Imported by (1):
  src/main.ts  line 3  './a'
Unresolved imports (1): react (line 4)
Imports resolve by path only; packages, C# namespaces and Swift modules are not linked.
```

An unknown path is an error result. The message suggests indexed paths with the same file name, so the model can retry with the right one.

The same output is available from the terminal with `repolens deps <file> [--direction imports|importers|both] [--depth 1..5] [--json] [--index <name>]`.

## change_impact

Takes a `path` relative to the indexed root, for example `src/db.ts`, and answers what a change to that file can reach. Importers come from the same links as `file_dependencies`, followed up to `depth` levels (1 to 5, default 1). Call sites come from the symbol graph: for each symbol defined in the file, every call to that name in another file. Pass `symbol` (`name` or `Class.method`) to look at one symbol only. For each class, interface, type or enum in the file, the types in other files that directly extend or implement it are listed too, even when nothing imports or calls it (for example Java classes of the same package). Use `type_hierarchy` for deeper levels.

For each method in the file, the methods in other files that implement or override it are named, at any inheritance depth. Constructors are left out. A method that a type only declares, like those of an interface, has no chunk in most languages, so it is not among the symbols of the whole file. Ask for it by name (`symbol: "Shape.area"`) to get its callers and implementations; its line is read from the code of the type. Implementations in the same file are not listed, `method_implementations` shows those too.

Each affected file is listed once, with its link: `direct import`, `transitive` (with its depth and the file it was reached via), `subtype` (holds a direct subtype but does not import the file within `depth`), `override` (only holds an overriding method) or `name-only caller`. Name-only callers call a symbol of the file by name without importing it. Call targets are stored as names only, so these may be unrelated functions that share a name. Files are ordered direct, transitive, subtype, override, then name-only, then by number of call sites, subtypes and overrides, then by path. Files with subtypes show a line for each, with how the base type name was matched (a `name-only` match may be another type with that name), and the symbol and summary lines then count subtypes. Overrides are shown the same way, for example `line 3  Circle.area overrides or implements Shape.area  (imported, depth 2)`. At most 100 files are listed and at most 1000 calls are read per symbol; when either limit is hit the output is marked truncated.

```text
src/db.ts
Symbols (1):
  openDatabase (function) lines 1-3  2 call sites
Affected files (2): 1 direct importer, 0 transitive, 1 name-only caller; 2 call sites
  src/auth.ts  direct import
    line 3  openDatabase  in AuthService.login
  scripts/seed.py  name-only caller
    line 2  openDatabase  in seed_database
Links resolve by import path; name-only callers match by symbol name and may be unrelated.
```

An unknown path or a symbol that the file does not define is an error result. The message suggests similar paths, or lists the symbols of the file.

The same output is available from the terminal with `repolens impact <file> [--symbol <name>] [--depth 1..5] [--json] [--index <name>]`.

## affected_tests

Takes `paths`, one to 50 changed files relative to the indexed root, for example `["src/auth.ts"]`, and answers which test files to run. `depth` sets how many import levels to follow (1 to 5, default 3). Every test is listed once with the reasons it was picked:

- **changed**: the test file is one of the changed paths.
- **imports**: the test imports a changed file directly, or through other files up to `depth` levels (the output names the file it was reached via).
- **extends**: a type in the test file, such as a fake, directly extends or implements a type of a changed file. It is marked by name only when every base type was matched by name alone, and then it is skipped for a changed test file.
- **calls**: the test calls a symbol defined in a changed file. A test that does not import the file is marked as a name-only caller, because call targets are stored as names only and it may be unrelated. When the changed file is itself a test, name-only callers are skipped, because test helpers such as `write` or `run` share names across test files.
- **name**: the test is named after a changed file. Among tests with the same name and language, only those sharing the most leading directories with the changed file are kept, so a common name such as `index` does not match tests all over the repository.

A path is a test when its file name follows a convention (`foo.test.ts`, `foo.spec.js`, `test_foo.py`, `foo_test.py`, `foo_test.go`, `foo_spec.rb`, `foo_test.rb`, `test_foo.rb`, `foo_test.rs`, `foo_test.c`, `foo_test.cc`, `foo_test.cpp`, `test_foo.c`, `FooTest.java`, `FooTests.cs`, `FooSpec.scala`, and the same for `.kt`, `.swift` and `.php`) or when it sits in a `__tests__`, `tests`, `test` or `spec` directory. Files under `fixtures`, `__fixtures__`, `testdata` and `__snapshots__` are never tests.

Tests are ordered by their strongest reason: changed, then a direct import, a direct (non-name-only) caller or subtype, then a name match, then a transitive import, then a name-only caller or subtype. Ties go to the test with more reasons, then to the path. At most 200 tests are listed, and the output says when it is cut or when an impact lookup left links out because of a limit.

```text
Changed (1): src/auth.ts
Tests to run (1):
  src/auth.test.ts
    imports src/auth.ts directly
    makes 1 call into src/auth.ts
Picked by import links, subtypes and call sites (matched by name) and test file naming conventions.
```

An unknown path, an empty or too long `paths` list and a `depth` outside 1 to 5 are error results. The message for an unknown path suggests indexed paths with the same file name.

The same output is available from the terminal with `repolens tests <files...> [--depth 1..5] [--json] [--index <name>]`. `repolens tests --changed [ref] [--root <path>]` takes the changed files from git instead of the arguments: the working tree (staged, unstaged and untracked files) against `HEAD`, or against the merge base of `ref` and `HEAD`, so a branch's own commits count but newer commits on `ref` do not. A moved or renamed file counts under its old and its new path, so the tests of the old, still indexed path are found. Paths are relative to `--root` (default `.`), which should be the indexed root. Changed files that are not indexed are listed under `Skipped` instead of failing; with no changes it prints `No changed files compared to <ref>.` and more than 50 changed files is an error.

Every importer and caller is considered before the list is filtered to tests, so the 100-file cap of `change_impact` never hides a test file.

## unused_symbols

Takes no required arguments and lists the functions and methods that nothing in the index calls or imports by name, as candidates for dead code. `path` (a directory prefix such as `src/`) and `language` (such as `typescript`) limit which symbols are reported; usage is always counted across the whole index, so a function in `src/` called from `scripts/` is not listed. `include_tests` (default false) also reports symbols defined in test files; calls made from test files count as uses either way.

A symbol is used when any call edge or any named import has its name as the target. A call from inside the symbol itself does not count, so a function that only calls itself is listed. Because matching is by name only, a same-named method of another class counts as a use, while dynamic dispatch, reflection, callbacks passed by reference and callers outside the index are invisible. Read the list as candidates and check before deleting.

Names that a framework or the language calls implicitly are never listed: `main`, `constructor`, `init`, `deinit`, `__init__` and other Python dunders, `toString`, `equals`, `hashCode`, `String`, `Error`, `ServeHTTP`, `setUp`, `tearDown`, and Go `TestXxx`, `BenchmarkXxx` and `ExampleXxx` functions. Symbols are ordered by path then line, and at most 200 are listed; the output says when it is cut.

```text
Unused symbols (2) of 14 functions and methods checked:
  scripts/seed.py:1-2  function  seed_database
  src/auth.ts:5-7  method  AuthService.logout
Matched by name: a symbol called only through dynamic dispatch, reflection, callbacks passed by reference or from outside the index shows up here too, so check before deleting.
```

The same output is available from the terminal with `repolens unused [--path <prefix>] [--language <lang>] [--include-tests] [--json] [--index <name>]`.

## import_cycles

Takes no required arguments and lists the groups of indexed files that import each other in a ring, directly or through other files. Each group is a strongly connected component of the file import graph with two or more files, shown with one shortest import loop that starts and ends at its first file (sorted by path) and the line and module of every import in it. `path` (a directory prefix such as `src/`) keeps a cycle when any of its files is under that prefix; the graph itself always covers the whole index. Groups are ordered by size, largest first, then by first file, and at most 50 are listed; the output says when it is cut.

Imports resolve by path against the indexed files, so packages, C# namespaces and Swift modules are not linked and cycles through them are not shown.

```text
Import cycles (1) covering 3 files:
  1. 3 files: src/a.ts, src/b.ts, src/c.ts
     src/a.ts:1 imports ./b.js -> src/b.ts
     src/b.ts:2 imports ./c.js -> src/c.ts
     src/c.ts:1 imports ./a.js -> src/a.ts
Imports resolve by path only; packages, C# namespaces and Swift modules are not linked, so cycles through them are not shown.
```

The same output is available from the terminal with `repolens cycles [--path <prefix>] [--json] [--index <name>]`.

## unimported_files

Takes no required arguments and lists the indexed source files that no other indexed file imports, as candidates for dead files. `path` (a directory prefix such as `src/`) and `language` (such as `typescript`) limit which files are reported; imports are always counted across the whole index. `include_tests` (default false) also reports test files; imports made from test files count as uses either way. Each line ends with how many imports the file itself makes, which tells a leaf file from the root of a whole unused subtree.

Only languages where a file is used through an import that resolves to its path are checked: TypeScript and JavaScript, Python, Ruby, Go, and C and C++ headers (`.h`, `.hpp`, `.hh`, `.hxx`). Java, Kotlin and Scala classes in one package are used without an import, PHP classes in one namespace need no `use`, Rust modules are reached by `mod x;` (not stored as an import), C# and Swift have no path resolution, and C and C++ sources are compiled, never included. Those files and non-code files are not listed; the output counts them as skipped. Files that are run or loaded by convention rather than imported are never listed: stems `main`, `index`, `cli`, `app`, `server`, `__main__`, `__init__`, `setup`, `conftest`, `manage`, `wsgi`, `asgi`, `lib` and `mod`, any file under a `bin/`, `scripts/` or `examples/` directory, `*.config.*` files, and Go files in a directory that has a `main.go`. Files are ordered by path and at most 200 are listed; the output says when it is cut.

Imports resolve by path only, so a file reached through a package, a dynamic import or a framework convention can show up here. Read the list as candidates and check before deleting.

```text
Unimported files (2) of 14 files checked:
  src/legacy/report.ts (typescript, imports 3)
  src/old-helpers.ts (typescript, imports 0)
Skipped 2 files whose language or kind is used without a path-resolvable import (for example JVM, PHP, Rust, C#, Swift, C/C++ sources).
Only TS/JS, Python, Ruby, Go and C/C++ headers are checked, and imports resolve by path only, so files reached through packages, dynamic imports or framework conventions can show up here. They are candidates, not proof.
```

The same output is available from the terminal with `repolens orphans [--path <prefix>] [--language <lang>] [--include-tests] [--json] [--index <name>]`.

## hub_files

Ranks indexed files by how many other files import them, as a guide to the central files: the ones worth reading first and the ones to change carefully. Each line shows the direct importers (distinct files that import it), the reach (distinct files that depend on it directly or through any chain of imports, never counting the file itself, so a cycle does not inflate it) and how many files it imports itself. Files are ordered by importers, then reach, then path, and only files with at least one importer are listed. `limit` sets how many are shown (1 to 100, default 20); the header reads "N of TOTAL" when the list is cut.

`path` (a directory prefix such as `src/`) and `language` (such as `typescript`) limit which files are reported; counting always covers the whole index, so a file under the prefix that is imported from outside it still counts those importers. Test files are not counted and not listed unless `include_tests` is true: an import from a test does not make a file central. A result with no importers is normal text, not an error.

Imports resolve by path only, so files used through packages, C# namespaces or Swift modules have lower counts than they should.

```text
Hub files (3 of 3 files with importers, ranked by direct importers):
  src/util.ts (typescript): 4 importers, reach 6, imports 0
  src/db.ts (typescript): 2 importers, reach 5, imports 1
  src/config.ts (typescript): 1 importer, reach 1, imports 0
Counted over 9 linked files. Imports resolve by path only, so files used through packages, C# namespaces or Swift modules have lower counts than they should; test files are not counted.
```

The same output is available from the terminal with `repolens hubs [--path <prefix>] [--language <lang>] [--include-tests] [--limit <n>] [--json] [--index <name>]`.

## boundary_violations

Checks the import links against the architecture rules under `boundaries` in `repolens.json` (see [configuration](configuration.md#boundaries)) and lists every import that breaks one. A violation is an import from a file under a rule's `from` directory to a file under one of its `disallow` directories and not under any `allow` directory. Each line shows the importing file and line, the imported file and the module as written. Violations are ordered by rule, importing file and line, and at most 500 are listed; the header reads "N of TOTAL" when the list is cut.

`path` (a directory prefix such as `src/`) limits which importing files are checked. Test files are not checked as importers unless `include_tests` is true. A rule whose `from` matches no indexed file produces a warning. When the server has no rules the tool returns an error that explains how to add them. `repolens serve` loads the rules from `repolens.json` when it starts, so restart it after editing them.

Imports resolve by path only, so imports through packages, C# namespaces or Swift modules are not seen.

```text
Boundary violations (2 violations across 1 rule):
boundaries[0] (UI must not import the database layer): 2 violations
  src/ui/cart.ts:3 imports src/db/orders.ts ("../db/orders.js")
  src/ui/cart.ts:9 imports src/db/users.ts ("../db/users.js")
Test files were not checked as importers.
```

The same output is available from the terminal with `repolens boundaries [--path <prefix>] [--include-tests] [--json] [--index <name>]`. The command exits with code 1 when there are violations and 2 when no rules are configured.

## change_hotspots

Ranks indexed files by how often git changed them, weighted by how many other indexed files import them: `score = commits × (importers + 1)`. A file that changes often and that much of the code depends on is where bugs, merge conflicts and refactoring pay off most, so it ranks first; a file that changes often but nothing imports still shows up through its commit count. Each line shows the non-merge commits, the lines added plus deleted, the direct importers (counted like `hub_files`), the score and the date of the last change. Ties go to more commits, then more lines, then the path.

`since` limits the history to newer commits and is passed to git as `--since`, so `"6 months ago"`, `"2 weeks ago"` and `"2026-01-01"` all work; without it the newest 5000 commits that touch the root are read. Renames are not followed, so a moved file counts from the move on and its old path is no longer indexed. `path` (a whole directory, so `src` never matches `srcx/`) and `language` limit what is reported; importer counting stays global. Test files are neither reported nor counted as importers unless `include_tests` is true. Changed paths that are not in the index (deleted files, ignored files) are counted in the closing note.

The tool reads git history from the checkout the index was built from, so the server must know where it is: start it with `repolens serve --root <path>` or `repolens serve --watch <path>`. Without one, or when the path is not a git repository, the tool returns an error result that says so.

```text
Change hotspots since 3 months ago (3 of 85 changed files, ranked by commits × (importers + 1)):
  src/language.ts (typescript): 8 commits, 101 lines, 19 importers, score 160, last 2026-11-09
  src/deps.ts (typescript): 6 commits, 271 lines, 14 importers, score 90, last 2026-12-03
  src/store/types.ts (typescript): 5 commits, 64 lines, 17 importers, score 90, last 2026-12-03
Importers resolve by path only, so files used through packages have lower counts than they should; test files are not counted.
```

The same output is available from the terminal with `repolens hotspots [--root <path>] [--since <date>] [--path <prefix>] [--language <lang>] [--include-tests] [--limit <n>] [--json] [--index <name>]`, where `--root` (default `.`) is the indexed repository root.

## co_change_pairs

Finds pairs of indexed files that git usually changes in the same commits, although neither file imports the other. These are candidates for hidden coupling: a shared data format, config, copy-pasted logic or a convention that the code does not show. Pairs are ranked by the number of commits that changed both files (`together`), then by coupling, then by path. Coupling is the Jaccard index of the two files' commit sets, `together / (commitsA + commitsB - together)`, rounded to 2 decimals, so 1 means the two files always change together.

Only non-merge commits are read, without rename detection. The newest 5000 commits that touch the root are used, and `since` limits them the same way as in `change_hotspots`. A commit that changes more than 50 indexed files (a mass rename, a format run) is skipped entirely, so it adds nothing to any count, and the closing note says how many were skipped. Test files are not counted unless `include_tests` is true.

A pair is reported when both files changed in at least `min_together` commits (2 or more, default 3) and its coupling is at least `min_coupling` (0 to 1, default 0.5). Pairs where one file imports the other are left out and counted in the note, unless `include_linked` is true, in which case they are reported and marked `[imports]`. `path` (a whole directory) and `language` keep a pair when either of its files matches. `limit` sets how many pairs are shown (1 to 100, default 20).

The tool reads git history from the checkout the index was built from, so the server must know where it is: start it with `repolens serve --root <path>` or `repolens serve --watch <path>`. Without one, or when the path is not a git repository, the tool returns an error result that says so.

```text
Co-change pairs since 3 months ago (5 of 6 pairs changed together in at least 3 commits with coupling >= 0.5, no import link between them):
  src/chunker/parser.ts <-> src/language.ts: 7 commits together (a 8, b 7), coupling 0.88, last 2026-11-09
  src/chunker/parser.ts <-> src/map/html.ts: 7 commits together (a 8, b 7), coupling 0.88, last 2026-11-09
  src/chunker/index.ts <-> src/map/html.ts: 6 commits together (a 8, b 7), coupling 0.67, last 2026-11-09
  src/store/contract.ts <-> src/store/memory.ts: 4 commits together (a 4, b 4), coupling 1, last 2026-12-03
  src/store/contract.ts <-> src/store/qdrant.ts: 3 commits together (a 4, b 4), coupling 0.6, last 2026-12-02
2 commits with more than 50 indexed files have been skipped. 7 pairs with an import link left out. Renames are not followed; test files are not counted.
```

The same output is available from the terminal with `repolens cochange [--root <path>] [--since <date>] [--path <prefix>] [--language <lang>] [--include-tests] [--include-linked] [--min-together <n>] [--min-coupling <x>] [--limit <n>] [--json] [--index <name>]`, where `--root` (default `.`) is the indexed repository root.

## file_experts

Finds who wrote and maintains an indexed file or a directory, from git history. Authors are ranked by the number of non-merge commits that touched the scope, then by lines changed (added plus deleted), then by name. Each author gets their share of the scope's commits, lines added and deleted, and the dates of their first and last counted change. For a directory the output also shows how many files each author touched. `path` is an indexed file or a directory prefix such as `src/`; without it, the whole index is the scope.

The bus factor is the fewest top-ranked authors whose commits together are more than half of the scope's commits. It is computed over all authors, not only the ones shown. The result also counts how many changed files have a single author, which shows where ownership rests on one person.

Ownership counts commits rather than lines, so one large generated or reformatting commit does not make someone the owner; lines only break ties. Only non-merge commits are read, without rename detection, from the newest 5000 commits that touch the root, and `since` limits them the same way as in `change_hotspots`. A commit that changes more than 50 indexed files is skipped entirely, as in `co_change_pairs`. Test files are not counted unless `include_tests` is true, but a test file given as `path` is always counted. `language` keeps only files of that language and is not applied to a single file. `limit` sets how many authors are shown (1 to 50, default 10).

Author names are the ones `.mailmap` maps them to. Email addresses are never read, so no personal address reaches the model.

The tool reads git history from the checkout the index was built from, so the server must know where it is: start it with `repolens serve --root <path>` or `repolens serve --watch <path>`. Without one, or when the path is not a git repository, the tool returns an error result that says so.

```text
Experts for src/auth.ts (file, 12 commits, bus factor 1):
  Alice Smith: 9 commits (75%), +120 -40, 2026-01-02 to 2026-11-30
  Bob: 3 commits (25%), +14 -6, 2026-05-10 to 2026-09-01
Renames are not followed; test files are not counted.
```

A directory lists each author's file count and ends with a `Single-author files` line. The same output is available from the terminal with `repolens experts [path] [--root <path>] [--since <date>] [--language <lang>] [--include-tests] [--limit <n>] [--json] [--index <name>]`, where `--root` (default `.`) is the indexed repository root.

## changed_symbols

Lists the functions, methods and classes changed in the working tree, or since the merge base with a branch, and how many other files call each of them. Use it to review a change, or to decide what to check before committing. It reads `git diff` (line level, no context) and maps the changed lines of the new version onto the line ranges of the indexed chunks, so the index should be current: run `repolens serve --watch`, or `repolens index` after editing.

`ref` is a branch or commit; the tool compares the working tree with the merge base of `ref` and `HEAD`, so a feature branch shows only its own changes. Without `ref` it compares with `HEAD` (staged, unstaged and untracked files). `path` limits the result to a file or a directory prefix and `language` to one language. Test files are skipped unless `includeTests` is true, and the text says how many were skipped.

Rules:

- A changed line belongs to the innermost symbol that contains it, so a changed method is listed without its class. A class is listed only when one of its own lines changed (a field, a decorator, the signature), also when that line is below its methods.
- A symbol is `added` when all of its lines are new, `removed` when its lines were deleted, and `modified` otherwise. A symbol deleted from a file that still exists is no longer in the index, so it is found in the base version: the file is read at the base with `git show`, chunked like an indexed file, and the old symbols that lost at least one line are matched against the current ones as a multiset by kind, parent and name. The surplus ones are listed as `removed` with their lines in the base version (`lines 10-12 in base`) and the number of those lines that were deleted, plus call sites from other files, which are the likely breakages. A symbol moved within the file is not removed, and a rename shows as the new name added or modified plus the old name removed. If the base version cannot be read, such symbols are not named.
- Changed lines that are not in any symbol (imports, top-level code, and a pure deletion that is not inside a symbol) are reported as lines outside symbols. A file that is not in the index is listed under `Not indexed:`.
- If the indexed chunks of a file do not match the file on disk, the file is marked `index out of date: re-run repolens index` because the line ranges may be off.
- Call sites are counted from the call graph by symbol name only, in other files, so an unrelated function with the same name is counted too.
- At most 100 files and 300 symbols are listed; the counts in the header are taken before the cut and the text says when the list was truncated.

The tool reads git from the checkout the index was built from, so the server must be started with `repolens serve --root <path>` or `--watch <path>`. Without one, with an unknown `ref`, or when the path is not a git repository, the tool returns an error result that says so.

```text
Changed symbols against main: 2 files, 2 symbols (0 added, 2 modified, 0 removed), 3 call sites from other files
src/auth.ts (modified, +4 -1)
  AuthService.login (method) lines 2-8  modified, 4 changed lines  3 call sites in 2 files
src/session.ts (modified, +1 -1)
  + 1 changed line outside symbols
Not indexed: docs/notes.md
Call sites match by symbol name and may be unrelated. Symbols removed from a file that still exists are named from its base version when git can read it; a pure deletion also counts as one line at its position.
```

The same output is available from the terminal with `repolens changes [ref] [--root <path>] [--path <path>] [--language <lang>] [--include-tests] [--json] [--index <name>]`, where `--root` (default `.`) is the indexed repository root.

## review_summary

One review page for a pending change, the working tree or the branch since its merge base. It builds on `changed_symbols` and `affected_tests` and answers five questions in one call: which changed symbols do other files call (most calling files first), which changed types do other files extend or implement, which changed methods do other files override, which changed files do the most files import, and which test files should run.

Arguments are `ref`, `path`, `language` and `includeTests` as in `changed_symbols`, plus `depth` (import levels followed for affected tests, 1 to 5, default 3) and `limit` (how many called symbols, extended types, overridden methods and files to list, 1 to 50, default 10). An out-of-range `depth` or `limit` returns an error result.

Rules:

- Called symbols are the changed symbols with at least one caller in another file, ordered by calling files, then call sites, then path and line. Files are ordered by direct importers (test files do not count), then changed lines, then path.
- Extended types are the added, modified or removed classes, interfaces, types and enums that a type in another file directly extends or implements. A type whose methods alone changed counts as modified. A removed type is listed when types still name it as their base. They are ordered by files, then subtypes, then path and line, and matched by name. The section is left out when there are none.
- Overridden methods are the added, modified or removed methods that a method in another file implements or overrides, at any inheritance depth, found as in `change_impact`. Each lists up to 5 overrides, the nearest first. They are ordered by files, then overrides, then path and line. The section is left out when there are none.
- Tests are looked up for every indexed changed file that passes the `path` and `language` filters, and a changed test file is listed even when `includeTests` is false, because it must run. At most 50 files are looked up and 50 tests are listed.
- Call sites and name-based test matches are found by name only and may be unrelated. The text says when a list was cut, which files have an out-of-date index and which are not indexed.

The tool needs the server to be started with `repolens serve --root <path>` or `--watch <path>`.

```text
Review of the working tree against HEAD: 2 files, 2 symbols changed (0 added, 2 modified, 0 removed), 3 call sites from other files, 1 test to run.
Changed symbols called from other files:
  src/auth.ts:2-8  AuthService.login (method, modified)  3 call sites in 2 files
Changed files by importers:
  src/auth.ts (modified, +4 -1, 1 symbol) imported by 2 files
  src/session.ts (modified, +1 -1, 1 symbol) imported by 0 files
Tests to run:
  src/auth.test.ts  imports src/auth.ts directly
Call sites and name-based test matches are found by name only and may be unrelated.
```

The same output is available from the terminal with `repolens review [ref] [--root <path>] [--path <path>] [--language <lang>] [--include-tests] [--depth <n>] [--limit <n>] [--json] [--index <name>]`, where `--root` (default `.`) is the indexed repository root.

## untested_changes

Lists the functions and methods changed in the working tree, or since the merge base with a branch, that no test calls, and those that tests call only by name. Use it before committing to see what a change leaves untested. It builds on `changed_symbols` and `affected_tests`.

Arguments are `ref`, `path` and `language` as in `changed_symbols`, plus `depth` (import levels followed from a test file to the changed file, 1 to 5, default 3) and `limit` (symbols per list, 1 to 50, default 20). Test files are never checked. An out-of-range `depth` or `limit` returns an error result.

Rules:

- Only added and modified functions and methods in non-test files are checked.
- A symbol is tested when a test file that imports its file within `depth` levels calls its name. It is name-only when the only tests that call the name do not import its file, and untested when no test calls it.
- Calls are matched by name only and may be unrelated, so a tested symbol may only share its name with something a test calls. The text says when a list was cut, which files have an out-of-date index and which are not indexed.

The tool needs the server to be started with `repolens serve --root <path>` or `--watch <path>`.

The same output is available from the terminal with `repolens untested [ref] [--root <path>] [--path <path>] [--language <lang>] [--depth <n>] [--limit <n>] [--json] [--index <name>]`, where `--root` (default `.`) is the indexed repository root.

## symbol_context

Gives one symbol's code together with what an editor needs to know before changing it: the symbols it calls and where they are defined, the places that call it, and the test files that call it. It replaces chaining `get_symbol`, `find_references` and `affected_tests`.

Arguments are `name` (a plain name, or `Class.method` to pick a method of one class), `path` (only the definition in that file), `depth` (import levels followed from the symbol's file to its callers and tests, 1 to 5, default 3) and `limit` (entries per section, 1 to 50, default 20). An out-of-range `depth` or `limit` returns an error result.

Rules:

- A name that is not indexed returns an error. A name defined in more than one file returns an error that lists up to 10 places and asks for `path`. Several definitions in one file (overloads) resolve to the first, and the count of the others is shown.
- A C# partial class, struct, record or interface is described as one symbol: the code of its parts (the first 10, the places of the rest), and the calls, callers and tests of all of them, each call with its file. Pass `path` to look at one part; the others are then listed by place. If another symbol has the same name, a `path` is still needed.
- A method written in several parts of one partial type (a `partial` method, or overloads split over the files) is described as one symbol too, with the code of every place. Methods of unrelated classes that share a name still ask for a `path`.
- A type is shown with the members written after its first method, such as a property below the constructor, under a `more members of <type>` line. Calls in them count as calls of the type.
- Calls: each name the symbol calls, with the line of the first call and the number of calls. A call is `same-file` when the name is defined in the same file, `imported` when it is defined in a file the symbol's file imports directly, `name-only` when it is defined elsewhere, and `unresolved` when no indexed symbol has that name. At most 3 definitions are listed per call.
- Called from: every call site outside the symbol's own body, test files left out, as `same-file`, `imported` (the caller's file imports the symbol's file within `depth` levels, with the level) or `name-only`, in that order.
- Tests: test files that call the name. The evidence is `imported` when the test file imports the symbol's file within `depth` levels (for Go, sits in the same directory) and `name-only` otherwise.
- Calls are matched by name, so a `name-only` link may point at a different symbol with the same name. The text says when a section was cut to `limit`.

The same output is available from the terminal with `repolens context <name> [--path <file>] [--depth <n>] [--limit <n>] [--json] [--index <name>]`.

## file_brief

Gives what an editor needs to know before changing one indexed file, in one call. Use it to size up a file; use `file_context` when you need its code and `symbol_context` for one symbol.

Arguments are `path` (the indexed file), `depth` (import levels followed to importers and tests, 1 to 5, default 3) and `limit` (entries per section, 1 to 50, default 20). An out-of-range `depth` or `limit` returns an error result, and so does a file that is not indexed (the message suggests close paths).

Rules:

- Symbols: every function, method and class of the file in source order (up to 200) with its lines and counts of distinct files, not call sites: files that call the name and import this file within `depth` levels, files that call the name without importing it, test files that call the name, and, for types, non-test files with a type that directly extends or implements it (`extended by`).
- Imports: the file's direct imports that resolve to an indexed file, by line, and the imports that do not resolve.
- Imported by: direct importers that are not test files, with the count of non-test files that import the file within `depth` levels. Test files that import it directly are counted on a separate line.
- Tests to run: the test files `affected_tests` would pick for this file, each with its strongest reason.
- Calls are matched by name, so counts may include unrelated symbols with the same name, most often the name-only ones. The text says when a section was cut to `limit`.

The same output is available from the terminal with `repolens brief <file> [--depth <n>] [--limit <n>] [--json] [--index <name>]`.

## call_path

Shows how one symbol ends up calling another: "how does `handleRequest` reach `writeAudit`?". It searches the call edges breadth first from `from`, stops at the shallowest depth that reaches `to`, and returns up to `limit` distinct shortest paths. It replaces walking `call_graph` level by level.

Arguments are `from` (a plain name, or `Class.method`), `to` (a name or `Class.method`; it must be defined in the index or called somewhere), `path` (only the `from` definition in that file), `maxDepth` (calls to follow, 1 to 8, default 5) and `limit` (paths to list, 1 to 10, default 3). An out-of-range value returns an error result.

Output, one line per path with the file and line of each call:

```
src/a.ts:1-9  handleRequest (function, typescript)
2 paths to writeAudit, 2 calls each:
  handleRequest → validate (src/a.ts:3) → writeAudit (src/a.ts:12)
  handleRequest → save (src/a.ts:4) → writeAudit (src/store.ts:30)
```

Rules:

- A `from` that is not indexed returns an error. A `from` defined in more than one file returns an error that lists up to 10 places and asks for `path`. A `to` that is neither defined nor called returns an error, and so does a `to` with the same name as `from`.
- Finding no path within `maxDepth` is a normal result ("No call path from X to Y within N calls"), not an error.
- Every hop has the caller (with its class when it has one), the callee, the call site, and whether the callee is defined in the index. The first call site of a pair is the one shown. Callees without an indexed definition (library calls, for example) are listed under the paths.
- Calls are matched by name only. Symbols that share a name are one node, so a path may pass through a different symbol than the one meant. The search follows at most 5000 names; the text says when it stopped early and the paths may not be the shortest.

The same output is available from the terminal with `repolens callpath <from> <to> [--path <file>] [--max-depth <n>] [--limit <n>] [--json] [--index <name>]`. It exits 0 when no path is found.

## type_hierarchy

Answers "what does this type extend or implement, and what extends or implements it?" for a class, interface, type or enum. Use it before changing a base class or an interface.

Arguments are `name` (a plain name, or `Parent.name` for a nested type), `path` (only the definition in that file), `direction` (`supertypes`, `subtypes` or `both`, default `both`), `depth` (inheritance levels, 1 to 10, default 3) and `limit` (entries per direction, 1 to 200, default 50). An out-of-range value returns an error result.

Output, one line per related type with its definition, how it was linked and where the relation is written:

```
src/shapes.ts:3-9  Shape (interface, typescript)
Supertypes (1):
  Named (interface)  src/named.ts:1-3  imported  at src/shapes.ts:3
Subtypes (2):
  Circle (class)  src/circle.ts:4-20  imported  at src/circle.ts:4
  Disc (class)  src/disc.ts:1-8  imported  at src/disc.ts:1  (depth 2 via Circle)
```

Rules:

- A name that is not indexed, or is only a function or method, returns an error. A type defined in more than one file returns an error that lists up to 10 places and asks for `path`.
- A type name is tied to the definition in the same file (`same-file`), else one reached through up to 3 levels of imports, so barrel files work (`imported`), else every definition with that name (`name-only`). A base type with no definition in the index, such as a library type, is listed as `external` and not followed.
- Each type is listed once, at its smallest depth, so diamonds and cycles are safe.
- A base type written under the alias of a renamed import (`import { A as B }`, and the same in Python, Kotlin, Scala, Rust, PHP and C#) is listed under its original name. Only the module of that import is followed, and a type of the same file with the original name is never meant.
- Still listed under the name in the file: default imports (`import Base from`), names renamed by a re-export (`export { A as B } from`), C# `global using` aliases from another file, and a Rust `impl` whose own type is renamed.
- The parts of a C# partial type are one type: the bases of every part are listed, the type appears once, and no `path` is needed when all definitions of the name are its parts. A line under the first one names the other parts. Parts are matched by full name (namespace, outer types and number of type parameters), so `A.Order`, `B.Order` and `Order<T>` stay apart. Two projects that declare the same full name are not told apart.
- An index with no inheritance data says so instead of listing nothing. An index built by an older version needs `repolens index` again, also to join partial types; only the graph is rewritten, nothing is embedded again.

The same output is available from the terminal with `repolens hierarchy <name> [--path <file>] [--direction <direction>] [--depth <n>] [--limit <n>] [--json] [--index <name>]`.

## method_implementations

Answers "which methods implement or override this one, and which does it override?" for a method such as `Shape.area`. Use it before changing a method's signature or behaviour.

Arguments are `name` (`Type.method`, where the type may be `Outer.Inner`), `path` (only the type defined in that file), `depth` (inheritance levels, 1 to 10, default 10) and `limit` (entries per list, 1 to 200, default 50). An out-of-range value or a name without a type returns an error result.

Output:

```
src/shape.ts:3-9  Shape.area (interface, typescript), declared at line 5
Overrides (0):
  (none)
Implementations (1):
  Circle.area  src/circle.ts:6-8  imported
Subtypes without their own area (1):
  Blob  src/blob.ts:4-9  (depth 1)
```

Rules:

- Types are found and linked as in `type_hierarchy`, so the same errors and link labels apply.
- A method is looked up by the type's name, in the type's own file first, then in files that import that file directly (a C++ `.cpp` that includes the header). A same-named type elsewhere is not matched.
- An interface or abstract method that has no chunk of its own is read from the type's code and marked `(declared only)`. This is a text match on the declaring line; a value that calls the name (`size = area(this)`) does not count.
- A method written in any part of a C# partial class counts as that class's own.
- A subtype listed without its own method may inherit it or not implement it.
- If neither the type nor any relative has the method, the result is an error. An index with no inheritance data says so instead of listing nothing.

The same output is available from the terminal with `repolens implementations <Type.method> [--path <file>] [--depth <n>] [--limit <n>] [--json] [--index <name>]`.

## task_context

The place to start for a task described in plain words. In one call it gives the best matching files with the symbols that matched in each, how those files import each other, and which tests to run. Use `search_code` for raw hits, and `file_brief` or `symbol_context` to go deeper into one file or symbol.

Arguments are `query` (the task), `path` and `language` (filters), `mode` (`hybrid` by default, or `semantic`), `files` (1 to 20, default 5), `depth` (import levels followed to tests, 1 to 5, default 3) and `include_tests` (default false). An empty `query` or an out-of-range `files` or `depth` returns an error result.

Rules:

- Files: the search runs with 50 hits, test files are dropped unless `include_tests` is set, and the hits are grouped by file in the order each file first appears. Each file lists up to 5 matched symbols with their lines and whether they matched by name, plus how many non-test files import it and how many files it imports.
- Links: resolved imports between the selected files, with the lowest line for each pair.
- Tests to run: the tests `affected_tests` picks for the selected non-test files, cut to 10, each with its strongest reason.
- Matches are semantic and name based, links are resolved by path and test reasons by import or name, so name-only reasons need a check. The text says when something was left out because of a limit.

The same output is available from the terminal with `repolens task <description> [--files <n>] [--depth <n>] [--path <prefix>] [--language <name>] [--semantic] [--include-tests] [--json] [--index <name>]`.

## similar_code

Finds code elsewhere in the index that is close in meaning to an indexed file, or to one symbol of it. It reads the vectors that are already stored for the file's chunks and searches the index with each of them, so it makes no call to the embedding provider. Use it before writing a new helper, to find code that already does the same thing, or to find copy-pasted code.

`path` is the indexed file. `symbol` limits the comparison to one symbol, by name (`login`) or as `Parent.name` (`AuthService.login`); a symbol that is not in the file is an error that lists the symbols it has. Without a symbol, every chunk of the file is compared, up to 50. `scope` (a directory prefix such as `src/`) and `language` limit where matches may come from. Matches inside the source file are left out unless `include_same_file` is true, and a chunk is never reported as a match of itself.

`min_score` is the lowest cosine similarity reported (0 to 1, default 0.8) and `limit` how many matches are shown (1 to 50, default 10). A target that several source chunks reach is listed once, with its best score and the source chunk it matched best. Matches are ordered by score, then path, then start line. The header reads "N of TOTAL" when the list is cut, and a note appears when the file had more than 50 chunks. A result with no match above `min_score` is normal text, not an error. A file that is not indexed is an error.

Scores come from embeddings, so a high score means similar meaning, not a proven duplicate. Read the match before reusing it.

```text
Similar to AuthService.login in src/auth.ts: 1 chunk compared, min score 0.8
Matches (2 of 2):
  0.934  src/session.ts:10-24  function signIn (like AuthService.login 20-30)
  0.861  lib/users.py:1-9  function check_login (like AuthService.login 20-30)
Scores come from embeddings, so a high score means similar meaning, not a proven duplicate.
```

The same output is available from the terminal with `repolens similar <file> [--symbol <name>] [--scope <prefix>] [--language <lang>] [--include-same-file] [--limit <n>] [--min-score <x>] [--json] [--index <name>]`.

## duplicate_code

Lists groups of near-duplicate code across the index. Each indexed function or method is searched for its nearest neighbours using the vector that is already stored, so the tool makes no call to the embedding provider. Use it to find copy-pasted code and refactoring candidates.

`path` (a directory prefix such as `src`) and `language` limit which chunks are compared. Test files are skipped, as sources and as matches, unless `include_tests` is true, and whole-file chunks of configs and docs are ignored. `min_score` is the lowest cosine similarity of a pair (0 to 1, default 0.95). Pairs that share a chunk form one group, so a group can hold chunks that are not all as close to each other as `min_score`; the header of each group gives the best and weakest pair score inside it. Pairs in the same file count. Groups are ordered by best score, then size, then first member, and cut to `limit` (1 to 50, default 20). A group lists at most 20 members and says how many more there are. At most 2000 chunks are compared, and a note appears when that cap or the group limit cut the result. A result with no group is normal text, not an error.

Scores come from embeddings, so a high score means near-identical meaning. Read the members before merging them.

```text
Duplicate code: 2 groups (3 pairs) among 40 chunks, min score 0.95
Group 1: 3 chunks, score 0.991-0.998
  src/config.ts:3-9  function loadConfig
  src/settings.ts:10-16  function readConfig
  lib/env.ts:1-7  function getConfig
Group 2: 2 chunks, score 0.962
  src/auth.ts:20-30  method AuthService.login
  src/session.ts:5-15  function signIn
Scores come from embeddings, so a high score means near-identical meaning; read both before merging them.
```

The same output is available from the terminal with `repolens duplicates [--path <prefix>] [--language <lang>] [--include-tests] [--min-score <x>] [--limit <n>] [--json] [--index <name>]`.

## symbol_outline

Lists the symbols of one indexed file, or of every indexed file under a directory, with their kind and line range but no code. It is the compact multi-file counterpart of `file_context`: read it first to see what a module holds, then fetch code with `get_symbol` or `file_context`. `path` is a file (`src/auth.ts`) or a directory (`src/auth`, `./src/`); a directory matches whole path segments, so `src` does not match `srcx/a.ts`. Without a path the whole index is outlined. `language` (such as `typescript`) keeps only files of that language and `kinds` (any of `function`, `method`, `class`, `interface`, `type`, `enum`) keeps only those symbols.

Methods and members are indented under their class, interface, enum or type when it is in the same file; a member whose parent is not in the file (or was filtered out) is printed as `Parent.name`. Members of a type that are not methods or nested types, such as fields and properties, are not listed. Files with only fallback chunks, such as Markdown or JSON, are listed with `(no symbols)`. Files are ordered by path and symbols by start line; at most 200 files and 500 symbols are shown and the output says when it is cut. A path with no indexed files is an error that points to `list_files`.

```text
Outline of src/ (2 files, 4 symbols):
src/auth.ts (typescript)
  class AuthService  lines 1-20
    method login  lines 5-12
    method logout  lines 14-19
  function hash  lines 22-30
src/readme.md (markdown)
  (no symbols)
```

The same output is available from the terminal with `repolens outline [path] [--language <lang>] [--kind <kinds>] [--json] [--index <name>]`, where `--kind` takes a comma-separated list such as `class,function`.

## index_status

Takes no arguments. It summarises the index the server answers from: the index name, the embedding provider and its dimensions, the vector size stored in Qdrant, file and chunk counts, file and chunk counts per language (`other` when the language is unknown), the number of files in the symbol graph, and whether `serve --watch` keeps the index fresh with its pass count and last pass time. Use it to check that the index is not empty before searching, or to see whether a watcher is running.

Warnings appear when the index is empty, when the stored vector size does not match the current provider, or when the watcher's last pass failed.

```text
Index: web
Embeddings: local (384 dimensions)
Stored vectors: 384 dimensions
Files: 412 (5230 chunks)
Languages: typescript 298 files / 3914 chunks, markdown 22 files / 402 chunks, other 92 files / 914 chunks
Symbol graph: 310 files
Watching: /home/me/code/web, 4 passes, last pass 12s ago (2026-11-18T10:14:02.311Z)
```

The same summary is available from the terminal with `repolens status [--index <name>] [--json]`. The terminal version always prints `Watching: no`, because it cannot see a running watcher. It exits with code 0 even when there are warnings.

## Prompts

`repolens serve` also registers three MCP prompts. Clients that support prompts, such as Claude Code, list them as slash commands named `/mcp__repolens__<name>`, for example `/mcp__repolens__review_change`. Each prompt runs one of the tools above and returns a single user message: a short instruction for the model, then the tool's real output between `--- repolens <tool> ---` markers. Prompt arguments are plain strings, and a blank optional argument counts as not given.

| Prompt           | Arguments                                                                     | Runs             | Asks the model to                                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `review_change`  | optional `ref` (base branch or commit, default HEAD), optional `focus` (text) | `review_summary` | Review the pending change: check callers of the called symbols, start with the most imported files, name tests, report bugs with `file:line` |
| `start_task`     | `task` (plain words, not blank), optional `path` (directory filter)           | `task_context`   | Read the listed files, follow the import links, then plan the change and name the tests to run                                               |
| `before_editing` | `file` (indexed path)                                                         | `file_brief`     | Check widely used symbols and importers before editing, and run the listed tests afterwards                                                  |

A failure comes back as a protocol error whose message is the tool's: `review_change` needs the server to be started with `--root <path>` (or `--watch <path>`), `before_editing` fails for a file that is not indexed, and `start_task` fails for a blank task.

## Limits

- `search_code` is hybrid by default: identifiers in the query (camelCase, snake_case, `Class.method`, or a one-word query) are matched against symbol names exactly and ranked first, then the semantic hits follow. Pass `mode: "semantic"` for vector similarity only. A name-only hit has no score and is marked `name match`.

- `find_references` and `call_graph` match by name as written at the call site. repolens does not resolve types or modules, so two unrelated functions with the same name are reported together. The output says so.
- `find_references` lists a renamed import under the original name, with the new one after it (`import from "./shape.js" as Base`). Calls made through the new name are listed under the new name.
- `call_graph` shows at most 25 nodes per level.
- Tools read what was indexed, not the files on disk. Re-run `repolens index` after code changes, or start the server with `repolens serve --watch <path>` to re-index automatically.
