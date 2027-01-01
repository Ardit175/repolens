# Changelog

## [0.32.1](https://github.com/Ardit175/repolens/compare/repolens-v0.32.0...repolens-v0.32.1) (2027-01-01)


### Bug Fixes

* group long chains of duplicate code without walking them repeatedly ([e5e8c88](https://github.com/Ardit175/repolens/commit/e5e8c88cdde98e0cd1be4e99e53e9994c47f78a3))
* group long chains of duplicate code without walking them repeatedly ([4ea9ca0](https://github.com/Ardit175/repolens/commit/4ea9ca00016b65924f570550b8fa48acb38afa36))

## [0.32.0](https://github.com/Ardit175/repolens/compare/repolens-v0.31.0...repolens-v0.32.0) (2027-01-01)


### Features

* describe a method that is spread over a C# partial type ([2ba25d9](https://github.com/Ardit175/repolens/commit/2ba25d9a32b4ebb045e1df889043ecb8c3505301))
* index late members and interface types in the other languages ([ddcc4bc](https://github.com/Ardit175/repolens/commit/ddcc4bc50f65498940ebf82109f4f50fd638514d))
* index the members a type declares after its first method ([0c3c547](https://github.com/Ardit175/repolens/commit/0c3c547ff81d5695658aac89a0114b2e748587b7))
* index whole types, including members below the first method ([dc2554a](https://github.com/Ardit175/repolens/commit/dc2554a5714deb2cd48d2495a910f63786118130))


### Bug Fixes

* keep TypeScript decorators with the method below them ([97db181](https://github.com/Ardit175/repolens/commit/97db181165702d8dcb48e44360e9a039723f160a))

## [0.31.0](https://github.com/Ardit175/repolens/compare/repolens-v0.30.0...repolens-v0.31.0) (2026-12-31)


### Features

* precise symbols for one-line types, interface methods and partial classes ([98f5082](https://github.com/Ardit175/repolens/commit/98f50828c856579aa58fd4295d387f6fefe8a8b0))
* resolve interface methods in change impact ([dcda368](https://github.com/Ardit175/repolens/commit/dcda36891ceb1eaf6e6033b1de14fe29c9852366))
* show all parts of a C# partial class in symbol context ([765b947](https://github.com/Ardit175/repolens/commit/765b947bdc78686340bdb68a2061e2817a197bc9))


### Bug Fixes

* keep every symbol that is written on the same line ([17265a4](https://github.com/Ardit175/repolens/commit/17265a4b1cfaa133c96fb7597eba5efd4f637c74))

## [0.30.0](https://github.com/Ardit175/repolens/compare/repolens-v0.29.0...repolens-v0.30.0) (2026-12-30)


### Features

* describe overrides in the MCP tools and the CLI help ([7bbe177](https://github.com/Ardit175/repolens/commit/7bbe1775112cbfb6feda148c5b2b3aa2ed85769b))
* join C# partial classes and name overriding methods ([61b572a](https://github.com/Ardit175/repolens/commit/61b572accbf1cc7ada231e1149fccb6a792a6b60))
* link types extended under a renamed import ([1fdeeb8](https://github.com/Ardit175/repolens/commit/1fdeeb8121ca63eb5e5d3bfcf60a584c2966656c))
* name overriding methods in change impact and the review summary ([e5b776a](https://github.com/Ardit175/repolens/commit/e5b776a564eae0b8c45c625d7a7d0a4b4198ec24))
* record renamed imports and the original base type in the graph ([1d980f7](https://github.com/Ardit175/repolens/commit/1d980f7e0eb17456d174e2757091e8874c2a9f6f))
* record the parts of C# partial types in the symbol graph ([9ef75f2](https://github.com/Ardit175/repolens/commit/9ef75f2cac95281b3b8031c04ef4457b8cebcf24))
* resolve renamed imports in the type tools ([28b3352](https://github.com/Ardit175/repolens/commit/28b33528cd5d5f028b617a2c88bf70bdebb5d1ce))
* show the alias of a renamed import in find_references ([f5f3fa6](https://github.com/Ardit175/repolens/commit/f5f3fa6c7d2f4cdcaa3ab4134bd28a4338650ae1))
* treat the parts of a C# partial class as one type ([b0a0e92](https://github.com/Ardit175/repolens/commit/b0a0e922de683ac12d56d884938df9a2d5e080c1))


### Bug Fixes

* read declarations behind nested annotations ([263a71a](https://github.com/Ardit175/repolens/commit/263a71a420d0ed5d2d92fa9b6ab7c73f131874c2))
* stop counting a field value as a method implementation ([cbfebb5](https://github.com/Ardit175/repolens/commit/cbfebb54c9d758e550af7c5941dffc378505891c))

## [0.29.0](https://github.com/Ardit175/repolens/compare/repolens-v0.28.0...repolens-v0.29.0) (2026-12-27)


### Features

* add the method_implementations tool and repolens implementations command ([813b9c5](https://github.com/Ardit175/repolens/commit/813b9c596f2f3020d53a888486db3ef8caaaa1e6))
* add the type_hierarchy tool and repolens hierarchy command ([e5b2634](https://github.com/Ardit175/repolens/commit/e5b2634417c8e81f73e39b3ba04b606e7e72dc0c))
* add type hierarchy from inheritance edges ([cff081b](https://github.com/Ardit175/repolens/commit/cff081b241dc7ffd6d81bfabdcc910ecef55fdf4))
* count subtypes in file briefs and review summaries ([fe363d8](https://github.com/Ardit175/repolens/commit/fe363d8db084a62a1ccffc987df6c6a97347b0a0))
* find the implementations and overrides of a method ([0406ad7](https://github.com/Ardit175/repolens/commit/0406ad7a6232628cf19f7cc333785784d1043b14))
* list method implementations and count subtypes in change impact ([ea4eb42](https://github.com/Ardit175/repolens/commit/ea4eb42058dd85500dc04ce29bb5e4e2ddd9afc0))
* list subtypes in change impact and pick test fakes ([7841884](https://github.com/Ardit175/repolens/commit/7841884b376e8a9c741e19d2b45ab29f5c2ad98c))
* list subtypes in find_references ([572af82](https://github.com/Ardit175/repolens/commit/572af826860a0263080731b28e7b9dad7f31db26))
* record inheritance edges in the symbol graph ([0aa4fce](https://github.com/Ardit175/repolens/commit/0aa4fcec42d8892b8bab715de167bb1cbe075446))
* resolve type hierarchies from inheritance edges ([b3eb3a7](https://github.com/Ardit175/repolens/commit/b3eb3a73f3c4248a348ba4e2197b817453e8e513))


### Bug Fixes

* make the PR title check start again ([415c9e0](https://github.com/Ardit175/repolens/commit/415c9e0571d3c4783b9666b06cf7553268321741))
* make the PR title check start again ([edcd6b2](https://github.com/Ardit175/repolens/commit/edcd6b279b93f8644e5bb872d75299477469ae84))

## [0.28.0](https://github.com/Ardit175/repolens/compare/repolens-v0.27.0...repolens-v0.28.0) (2026-12-24)


### Features

* add serve --tools and the repolens tools command ([791b7c6](https://github.com/Ardit175/repolens/commit/791b7c695f4463dede99a6f42e859a314e57f79b))
* choose which MCP tools are served ([c305e99](https://github.com/Ardit175/repolens/commit/c305e995ff4b6c270e384c128190848458933e01))
* let a runtime limit which MCP tools are served ([6ad451c](https://github.com/Ardit175/repolens/commit/6ad451c79cdff3c28ed64ae4e43a912810e0b2cc))
* read a tools selection from repolens.json ([764a7c3](https://github.com/Ardit175/repolens/commit/764a7c3b6f993ecc805f1cfd4a6af792e56c09d2))

## [0.27.0](https://github.com/Ardit175/repolens/compare/repolens-v0.26.0...repolens-v0.27.0) (2026-12-23)


### Features

* index, watch and serve several projects with serve --http --project ([0e658d0](https://github.com/Ardit175/repolens/commit/0e658d095ba0b3183d8b57a6d58f41dffd5b9d45))
* serve several indexes from one HTTP server under /mcp/&lt;index&gt; ([17061af](https://github.com/Ardit175/repolens/commit/17061af588870f6129387f11ae5e547ecbbbe7a6))
* serve several projects from one HTTP server ([9f0937f](https://github.com/Ardit175/repolens/commit/9f0937f320d1c03817b7a1f3e42192e73fa6d164))
* write a shared HTTP server entry with repolens init --mcp --http ([df7a962](https://github.com/Ardit175/repolens/commit/df7a96273273caed06c4e0002bf32f49ab7d13ae))


### Bug Fixes

* honour maxFileSize from repolens.json in serve --watch ([9be0d3a](https://github.com/Ardit175/repolens/commit/9be0d3ad6918fbd3ad9c687d7cf5bfb4680745de))

## [0.26.0](https://github.com/Ardit175/repolens/compare/repolens-v0.25.0...repolens-v0.26.0) (2026-12-22)


### Features

* add repolens serve --http ([733d6b9](https://github.com/Ardit175/repolens/commit/733d6b93630bfb690375b283b2eb5e211d8e3a67))
* look up call edges of several callers in one query ([70631b0](https://github.com/Ardit175/repolens/commit/70631b07eee29ed9576aa0410b427c67eb37f19b))
* serve MCP over HTTP with repolens serve --http ([9915c98](https://github.com/Ardit175/repolens/commit/9915c98b940397b556d923ec53e749c61ed49442))
* serve MCP over stateless HTTP with host, origin and token checks ([f2688d9](https://github.com/Ardit175/repolens/commit/f2688d992b826dc2afeaeb180b537523cf3907ba))


### Bug Fixes

* read each call path level with one store query ([94e21ea](https://github.com/Ardit175/repolens/commit/94e21eaccb6f0e4b79f95c4b8af293d1420c6177))
* read each call path level with one store query ([2d77f30](https://github.com/Ardit175/repolens/commit/2d77f30b915fb18a4acce8d2881abd4187ddf0d7))

## [0.25.0](https://github.com/Ardit175/repolens/compare/repolens-v0.24.0...repolens-v0.25.0) (2026-12-20)


### Features

* add the boundaries CLI command ([0851f45](https://github.com/Ardit175/repolens/commit/0851f4526bf46f21a18e757bdf7654bdbb3de3e1))
* add the boundary_violations MCP tool ([faccddf](https://github.com/Ardit175/repolens/commit/faccddf980cb80cf1b6b39756166ae7f532fdf89))
* add the call_path MCP tool ([3a2e958](https://github.com/Ardit175/repolens/commit/3a2e95825276b745d17d4c6a8e18913c135d2b65))
* add the repolens callpath command ([1d5b352](https://github.com/Ardit175/repolens/commit/1d5b3525d7955a5e652466f80619cc6567fdc449))
* check import links against boundary rules ([3358522](https://github.com/Ardit175/repolens/commit/3358522d37235c66eca14bfd3465837b945a7db0))
* check imports against boundary rules in repolens.json ([0c7d859](https://github.com/Ardit175/repolens/commit/0c7d859adb0a9c535004b698187475f075030cff))
* find call paths between two symbols ([fa9178b](https://github.com/Ardit175/repolens/commit/fa9178b200ffb0d2234ef3e6bdbe4a25ce737653))
* find the shortest call paths between two symbols ([996bd21](https://github.com/Ardit175/repolens/commit/996bd21d233a05062e38686e03cc4a6446b5be8c))
* read import boundary rules from repolens.json ([34e7e66](https://github.com/Ardit175/repolens/commit/34e7e66c8e404204fb7f9cbd917a942a5d2c6c60))

## [0.24.0](https://github.com/Ardit175/repolens/compare/repolens-v0.23.0...repolens-v0.24.0) (2026-12-19)


### Features

* add .repolensignore and MCP prompts ([a3d3f9f](https://github.com/Ardit175/repolens/commit/a3d3f9fbd3399441689f8f07b918990808a7f3c0))
* add repolens.json project config and repolens init ([24143f3](https://github.com/Ardit175/repolens/commit/24143f3a4555cf0d4d05d13f99a4eba0b78045f6))
* add review_change, start_task and before_editing MCP prompts ([ccec3bb](https://github.com/Ardit175/repolens/commit/ccec3bb0a9f8aa2f97d215fe1d44b311bd847d5a))
* apply repolens.json in the cli and add repolens init ([d45471a](https://github.com/Ardit175/repolens/commit/d45471a8faa7e50fc23275aa9d1b3684e0e370c5))
* load and validate a per-project repolens.json config ([e26ce37](https://github.com/Ardit175/repolens/commit/e26ce37d0cafbe6869329a192cab99e221b69f99))
* read .repolensignore files in the walker and watch filter ([983945e](https://github.com/Ardit175/repolens/commit/983945ea74a63eb16b1110d42ecd865f0164b19c))
* write repolens.json and merge the server into .mcp.json ([71f2e30](https://github.com/Ardit175/repolens/commit/71f2e3066c56d658faad585fc1a47636e18d45cc))

## [0.23.0](https://github.com/Ardit175/repolens/compare/repolens-v0.22.0...repolens-v0.23.0) (2026-12-16)


### Features

* add file_brief tool and repolens brief ([2398c88](https://github.com/Ardit175/repolens/commit/2398c8879bd31abc5e1b72997510f41d8e957e83))
* add repolens brief ([7756a1c](https://github.com/Ardit175/repolens/commit/7756a1c2be5acb574a8c899af3adf72ab6340d9c))
* add repolens context ([8307ea8](https://github.com/Ardit175/repolens/commit/8307ea839080a5ea0253fbe14f1662887c7b3544))
* add symbol_context and fix diff parsing with diff.noprefix ([de42097](https://github.com/Ardit175/repolens/commit/de42097af5ef07de191dcb6fa2b85fa2dbfec95c))
* add task_context tool and repolens task ([2ac6005](https://github.com/Ardit175/repolens/commit/2ac6005dd1d4ca5184d62ad52259c391b905bd4a))
* add the file_brief MCP tool ([88b8f7c](https://github.com/Ardit175/repolens/commit/88b8f7c21766d94f080415c0275bbdc67b814811))
* add the symbol_context MCP tool ([c08011d](https://github.com/Ardit175/repolens/commit/c08011d683e1d5ddd232ad3e3c70ae61c76ff471))
* add the task_context MCP tool and repolens task ([e4dbc61](https://github.com/Ardit175/repolens/commit/e4dbc616dc5b93ca1c6b2893e65d8325616824a5))
* gather a file's symbols, usage, imports, importers and tests in one brief ([065a759](https://github.com/Ardit175/repolens/commit/065a759fa127bc2e89c729d41da36cc2cb8102d6))
* gather a symbol's code, callees, callers and tests in one context ([5177e54](https://github.com/Ardit175/repolens/commit/5177e546210323b174b1f580e5ba28f37b46d2d5))
* gather the files, matches, links and tests to start a task from ([5b1bcf5](https://github.com/Ardit175/repolens/commit/5b1bcf55f0286c28054828e492b28b1843ff0a99))


### Bug Fixes

* pass explicit diff prefixes so diff.noprefix cannot break diff parsing ([54fab7c](https://github.com/Ardit175/repolens/commit/54fab7c8839f019d7dc4888e40a885d4c4f6ec5d))

## [0.22.0](https://github.com/Ardit175/repolens/compare/repolens-v0.21.0...repolens-v0.22.0) (2026-12-12)


### Features

* add repolens untested ([4c288ff](https://github.com/Ardit175/repolens/commit/4c288ffb29f6e8d8b993e0099350fedf7c39d903))
* add review summary of changed symbols, importers and tests to run ([6d2abcb](https://github.com/Ardit175/repolens/commit/6d2abcbd6a9668c5907e7a4b0447c51f67900a01))
* add review_summary tool and repolens review ([ad70e4f](https://github.com/Ardit175/repolens/commit/ad70e4fe414a4ac477990efcc406d04d0549e05b))
* add review_summary tool and repolens review ([f124668](https://github.com/Ardit175/repolens/commit/f1246684e365e509e0aaceb785404c52224f21b6))
* add the untested_changes MCP tool ([1815088](https://github.com/Ardit175/repolens/commit/181508857a7c97c0c5bf9db3ad29099980beebd3))
* list changed functions and methods that no test calls ([7c82187](https://github.com/Ardit175/repolens/commit/7c821877c8df8adf2b1e025227f6864f2d2e6cfe))
* list changed functions that no test calls ([e8eb94c](https://github.com/Ardit175/repolens/commit/e8eb94c9a73674e443902de80311d26189d162e1))

## [0.21.0](https://github.com/Ardit175/repolens/compare/repolens-v0.20.0...repolens-v0.21.0) (2026-12-10)


### Features

* add changed symbols from the git diff ([a474050](https://github.com/Ardit175/repolens/commit/a474050200a4575e0b0b0ddcd620ffa22475c66f))
* add repolens changes ([0ba8daa](https://github.com/Ardit175/repolens/commit/0ba8daa807c4bf0af0ceca28925e95f5e1b83bc3))
* add the changed_symbols MCP tool ([27d2eff](https://github.com/Ardit175/repolens/commit/27d2eff0be183c641fb31ec1bd1f93de5c72b9f5))
* map a git diff onto the indexed symbols it changes ([af57c08](https://github.com/Ardit175/repolens/commit/af57c081448bdabb181241630ba0b1af44d7b78f))
* name symbols removed from files that still exist ([dc5ca59](https://github.com/Ardit175/repolens/commit/dc5ca595e5603c69323c98e7b3984922e8372dd9))
* name symbols removed from files that still exist ([a35c2bc](https://github.com/Ardit175/repolens/commit/a35c2bc7744f17f456b11c5056b965bff9562a11))
* read line-level changes of the working tree from git diff ([fd511c7](https://github.com/Ardit175/repolens/commit/fd511c7070dea083c3c7c122b3a6484998f0ca46))

## [0.20.0](https://github.com/Ardit175/repolens/compare/repolens-v0.19.0...repolens-v0.20.0) (2026-12-07)


### Features

* add file experts from git history ([bb95a13](https://github.com/Ardit175/repolens/commit/bb95a13c52aa177b661e98fcd32f3a1742c94e46))
* add repolens experts ([1bcb7ea](https://github.com/Ardit175/repolens/commit/1bcb7ea63e7120db81f9ac89548892ed7b67bfb9))
* add the file_experts MCP tool ([044ee13](https://github.com/Ardit175/repolens/commit/044ee136dd0fea888175f82be1ad72fa299719a3))
* rank the authors of a file or directory from git history ([b98ccdd](https://github.com/Ardit175/repolens/commit/b98ccdd9e377d2e8afb93c43659494dd60349885))
* read the author and line counts of each commit from git history ([5b6e2fe](https://github.com/Ardit175/repolens/commit/5b6e2feb64a1e368df5a58b14ad120c0855a0355))

## [0.19.0](https://github.com/Ardit175/repolens/compare/repolens-v0.18.0...repolens-v0.19.0) (2026-12-06)


### Features

* add change hotspots from git history ([bbee714](https://github.com/Ardit175/repolens/commit/bbee714f9074b960e1fd4d59bc779fe32a86386e))
* add co-change pairs from git history ([f22595d](https://github.com/Ardit175/repolens/commit/f22595d536de7358febbe6a3b6d03acc731921f8))
* add repolens cochange ([82b6752](https://github.com/Ardit175/repolens/commit/82b6752eed6fddc03b0873d3c3b378c100ade2b8))
* add repolens hotspots and serve --root ([3abd4c7](https://github.com/Ardit175/repolens/commit/3abd4c7ca2b61bc00c372f56679c1cb62a2d2187))
* add the change_hotspots MCP tool ([9d95952](https://github.com/Ardit175/repolens/commit/9d95952b80c3a83814a9c5c8ae6cd71b5fde860f))
* add the co_change_pairs MCP tool ([e8a2bde](https://github.com/Ardit175/repolens/commit/e8a2bde6fb1788068e66de9f7cd992b377379b04))
* find files that change together without an import link ([0c68dba](https://github.com/Ardit175/repolens/commit/0c68dba1e194128ce76454ef31fe3edb250696c1))
* rank files by git churn weighted by their importers ([4333aa8](https://github.com/Ardit175/repolens/commit/4333aa843962ae4a725a1d277122b8c89c0f1ec0))
* read the files each commit changed from git history ([31c263c](https://github.com/Ardit175/repolens/commit/31c263c0e8790411eab152442dc38f05710c39c8))

## [0.18.0](https://github.com/Ardit175/repolens/compare/repolens-v0.17.0...repolens-v0.18.0) (2026-12-03)


### Features

* add duplicate code detection and fix search path prefixes ([3321f19](https://github.com/Ardit175/repolens/commit/3321f1983b8b5ec70d10e2b306113fc8ea171e60))
* add similar code search from stored vectors ([e96e3ab](https://github.com/Ardit175/repolens/commit/e96e3abd4ceb62b4a84b8b69beffaa697653c669))
* add the duplicate_code MCP tool ([4e1c48e](https://github.com/Ardit175/repolens/commit/4e1c48e6c072a0470f9eeb8c3eb39fbbfd7a108c))
* add the repolens duplicates command ([5d0448b](https://github.com/Ardit175/repolens/commit/5d0448b7485d97de4d29f04eeb7c79e85174b814))
* add the repolens similar command ([d9d7120](https://github.com/Ardit175/repolens/commit/d9d7120814f3c71bde853195a0a1170e12ea992c))
* add the similar_code MCP tool ([c9c3430](https://github.com/Ardit175/repolens/commit/c9c34303f043b18231ac6407bc37dd889869c86f))
* find code similar to a file or symbol from the stored vectors ([bec5937](https://github.com/Ardit175/repolens/commit/bec5937ce40a90a0f7e8aebd7e8644170f8bbdcf))
* find groups of near-duplicate code from the stored vectors ([25af80f](https://github.com/Ardit175/repolens/commit/25af80fa368be17b944c802492f21624b044b757))
* read stored vectors by chunk id from the vector stores ([9c80fa3](https://github.com/Ardit175/repolens/commit/9c80fa364dc74d763e483b5249872805b7e04bfb))


### Bug Fixes

* read search path prefixes as whole directories ([0c501ea](https://github.com/Ardit175/repolens/commit/0c501ea39bd64d6dcb3b3d0b2f14480e0b8f3c42))

## [0.17.0](https://github.com/Ardit175/repolens/compare/repolens-v0.16.0...repolens-v0.17.0) (2026-11-30)


### Features

* add symbol outline and hub files tools ([99b40c8](https://github.com/Ardit175/repolens/commit/99b40c83f2ca727fbdaf39e5ce546d24df16dbbb))
* add the hub_files MCP tool and the repolens hubs command ([23c9a81](https://github.com/Ardit175/repolens/commit/23c9a81b11e46bac845f138bbbff631e9879ec2d))
* add the symbol_outline MCP tool and the repolens outline command ([fa4037d](https://github.com/Ardit175/repolens/commit/fa4037d552627b35f42ec4c52ae185b48f58e4a6))
* outline the symbols of a file or directory without their code ([9d4de25](https://github.com/Ardit175/repolens/commit/9d4de254dc5db7cfc3a0d2453c6bb5c2cc02d57b))
* rank indexed files by how many files import them ([9253392](https://github.com/Ardit175/repolens/commit/925339287badee399150e15d3c9c9417598d5f87))


### Bug Fixes

* list renamed files under their old path in tests --changed ([bf9c26e](https://github.com/Ardit175/repolens/commit/bf9c26e285d56bca9eb1c30f604194420e4b6f77))
* read the path . as the whole index in outline, unused, orphans, hubs and cycles ([300113e](https://github.com/Ardit175/repolens/commit/300113eb454416335abb640c0aed59776f10f3e8))
* resolve review bugs in tests --changed, Python imports, root paths and listIndexes ([1926913](https://github.com/Ardit175/repolens/commit/1926913a666cd561721b4ef410f50f289c267d71))
* resolve the Python module before a submodule with the imported name ([e92061f](https://github.com/Ardit175/repolens/commit/e92061f7e7d8f2b73ab7de76c92a7dfda52bb505))
* skip collections dropped while listing indexes ([4323223](https://github.com/Ardit175/repolens/commit/4323223fe26d4e59cdd1f6737ed9bdb86f732ccd))

## [0.16.0](https://github.com/Ardit175/repolens/compare/repolens-v0.15.0...repolens-v0.16.0) (2026-11-28)


### Features

* add the import_cycles MCP tool and the repolens cycles command ([859cc9b](https://github.com/Ardit175/repolens/commit/859cc9b6955668905f7fd71fcfff4554b4187212))
* add the unimported_files MCP tool and the repolens orphans command ([ee20ab4](https://github.com/Ardit175/repolens/commit/ee20ab4faba173115cec404d3794fcd1d5c48585))
* find import cycles between indexed files ([b6745cb](https://github.com/Ardit175/repolens/commit/b6745cb37533ac1e03d1b0a86f49d8a134e04cbb))
* find source files that no other indexed file imports ([c7a9154](https://github.com/Ardit175/repolens/commit/c7a9154880b59458a78becdf02adff5a357e56b6))
* link Python submodule imports and list unimported files ([f272859](https://github.com/Ardit175/repolens/commit/f2728590df27d02e7072cadcacae1a5b0d16bcd9))
* list import cycles between indexed files ([cabf8b1](https://github.com/Ardit175/repolens/commit/cabf8b1a19e4b1fe8e25edf90138e59bf368c518))


### Bug Fixes

* link Python from-imports of submodules to the submodule file ([60d942f](https://github.com/Ardit175/repolens/commit/60d942fa0056f40840d6ad379a6a492ba8360ffa))

## [0.15.0](https://github.com/Ardit175/repolens/compare/repolens-v0.14.0...repolens-v0.15.0) (2026-11-25)


### Features

* add the unused_symbols MCP tool and the repolens unused command ([200298a](https://github.com/Ardit175/repolens/commit/200298a4929e5ff3e2c4132a86c06ac3495c34eb))
* find functions and methods nothing calls or imports by name ([afa1787](https://github.com/Ardit175/repolens/commit/afa17879fb0c603e3a5bd7108eeb494edc1d5691))
* list the files changed in a git working tree ([01df3d1](https://github.com/Ardit175/repolens/commit/01df3d1cbd9f366365c17f49735317749f503999))
* list unused functions and methods ([5ca145d](https://github.com/Ardit175/repolens/commit/5ca145dcef64f0cf0805fe6ca7112aecba33b960))
* take the changed files for repolens tests from git ([9c796f4](https://github.com/Ardit175/repolens/commit/9c796f48359df9c250efa365fd5fbaf2b5c501cb))
* take the changed files for repolens tests from git with --changed ([bc4c01d](https://github.com/Ardit175/repolens/commit/bc4c01d0faf4caec62dd2dc9191d030f67bad999))


### Bug Fixes

* consider every importer and caller when picking affected tests ([5961b85](https://github.com/Ardit175/repolens/commit/5961b8578d11fe2eb5422a4a845407fe1f800ea4))
* skip name-only call reasons when the changed file is a test ([dbd157f](https://github.com/Ardit175/repolens/commit/dbd157fbaaf114ebddab28a5935d57a4c8aa11f3))

## [0.14.0](https://github.com/Ardit175/repolens/compare/repolens-v0.13.0...repolens-v0.14.0) (2026-11-22)


### Features

* add the affected_tests MCP tool and the repolens tests command ([79240db](https://github.com/Ardit175/repolens/commit/79240dbc8992651d690a3d4295506f71c1b61664))
* affected tests tool and command ([878d306](https://github.com/Ardit175/repolens/commit/878d3060fa8cba7d8a04e19b93913774204d26f0))
* pick the test files affected by a change from imports, calls and names ([9f18679](https://github.com/Ardit175/repolens/commit/9f186791fe1cd8dfe2714661d9994815d5fdc197))

## [0.13.0](https://github.com/Ardit175/repolens/compare/repolens-v0.12.0...repolens-v0.13.0) (2026-11-21)


### Features

* add the change_impact MCP tool and the repolens impact command ([d417e82](https://github.com/Ardit175/repolens/commit/d417e822fc6a5c836eefc8b366df34ae5529028e))
* change impact tool and command ([3457d8f](https://github.com/Ardit175/repolens/commit/3457d8fd660a2afe3503a829f34004c63d1b448b))
* summarise the change impact of a file from importers and callers ([6199829](https://github.com/Ardit175/repolens/commit/6199829aa3e30a4a6a72414c090fc85e636df834))

## [0.12.0](https://github.com/Ardit175/repolens/compare/repolens-v0.11.0...repolens-v0.12.0) (2026-11-20)


### Features

* add the file_dependencies MCP tool and the repolens deps command ([09d2902](https://github.com/Ardit175/repolens/commit/09d2902bdb39049d9b5dd1e696154d628a2dd7dd))
* compute a file's imports and importers from resolved import links ([bb965ad](https://github.com/Ardit175/repolens/commit/bb965adc510eb6aae07c7a67761af19a31b8ab62))
* file dependencies tool and command ([bde34f6](https://github.com/Ardit175/repolens/commit/bde34f6458c4b9a260be99fe5a72516b030930bd))

## [0.11.0](https://github.com/Ardit175/repolens/compare/repolens-v0.10.0...repolens-v0.11.0) (2026-11-18)


### Features

* add the index_status MCP tool and the repolens status command ([4d5cb10](https://github.com/Ardit175/repolens/commit/4d5cb107df394e79be4668a970f909dc2827f65a))
* index status tool and command ([47698f7](https://github.com/Ardit175/repolens/commit/47698f74221d4ca92a7b86b1770ea63f8141a3e6))
* report stored vector size and read a missing graph collection as empty ([8d5e2f4](https://github.com/Ardit175/repolens/commit/8d5e2f46452c6f1830fb5704f67f00a824c05cbe))
* summarise an index with counts, provider, watcher state and warnings ([92d2a9f](https://github.com/Ardit175/repolens/commit/92d2a9f2d8ec59ba362847506eb30996032899b2))

## [0.10.0](https://github.com/Ardit175/repolens/compare/repolens-v0.9.0...repolens-v0.10.0) (2026-11-17)


### Features

* add --index to the CLI plus indexes and drop commands ([cbf350c](https://github.com/Ardit175/repolens/commit/cbf350cc29b0f32b9dbf1a5c49752a0699861cf0))
* add named indexes with one Qdrant collection pair per index ([8c060b9](https://github.com/Ardit175/repolens/commit/8c060b91cfc8ec299a88e3cddecaa59c5ca8c0d9))
* named indexes for several repositories in one Qdrant ([919d135](https://github.com/Ardit175/repolens/commit/919d1352d2b84c190b40446b9878b6921d8510cf))

## [0.9.0](https://github.com/Ardit175/repolens/compare/repolens-v0.8.0...repolens-v0.9.0) (2026-11-16)


### Features

* add loadIgnoreFilter to tell whether the walker skips a path ([d0230da](https://github.com/Ardit175/repolens/commit/d0230da16c5f913521227f74d119123cbf0dc99c))
* add search mode to the CLI, the search_code tool and the benchmark ([7107bd5](https://github.com/Ardit175/repolens/commit/7107bd50536829a7ec52709af3318bfb96ca2561))
* hybrid search that ranks exact symbol names first ([06cc55a](https://github.com/Ardit175/repolens/commit/06cc55a7fffe3c7fe15cda244e28de96f45a351d))
* rank exact symbol-name matches ahead of semantic hits in search ([1363b6b](https://github.com/Ardit175/repolens/commit/1363b6bcd27c9a1d7faeea2deed9e2296c82b2f0))


### Bug Fixes

* apply path, language and parent filters in the store for exact-name search ([3eaa5a8](https://github.com/Ardit175/repolens/commit/3eaa5a894a32a161cc462e0b9ae44be524afc58a))
* filtered name lookup and watch-mode robustness ([f22b663](https://github.com/Ardit175/repolens/commit/f22b663018f0fb6b51c8d028ddb7499ad3e02135))
* skip ignored paths in watch mode and restart a failed file watcher ([306b26d](https://github.com/Ardit175/repolens/commit/306b26d78a1096f0f1cb271654dc27a4b0a5bdf0))

## [0.8.0](https://github.com/Ardit175/repolens/compare/repolens-v0.7.0...repolens-v0.8.0) (2026-11-13)


### Features

* add debounced watcher that reruns incremental indexing ([3668372](https://github.com/Ardit175/repolens/commit/3668372ae747f9d9924bba278aa900394bcf44f4))
* add repolens watch and serve --watch commands ([da17075](https://github.com/Ardit175/repolens/commit/da17075f6f466623d7f3757fda225ca2037521d9))
* add watch mode for indexing and serving ([7b26e1d](https://github.com/Ardit175/repolens/commit/7b26e1d77b8c49a11d5b883370dbc815b601698c))

## [0.7.0](https://github.com/Ardit175/repolens/compare/repolens-v0.6.0...repolens-v0.7.0) (2026-11-12)


### Features

* link imports on the map for C/C++, Ruby, PHP, JVM, Go and Rust files ([b584fbc](https://github.com/Ardit175/repolens/commit/b584fbc981cbf7d3edd50c067e59b9ddab30a84c))
* link imports on the map for nine more languages ([3c82e19](https://github.com/Ardit175/repolens/commit/3c82e199bdeb1f28722acd34b5b79dffbf4c1964))
* resolve C/C++ includes, Ruby requires and PHP imports to indexed files ([fe0298d](https://github.com/Ardit175/repolens/commit/fe0298d295e0ac5cb306d82b033ef73789adf800))
* resolve Java, Kotlin, Scala, Go and Rust imports to indexed files ([c80bd21](https://github.com/Ardit175/repolens/commit/c80bd21e1973f9f7dcee02ad316fabae5af8a01f))

## [0.6.0](https://github.com/Ardit175/repolens/compare/repolens-v0.5.0...repolens-v0.6.0) (2026-11-09)


### Features

* add C++ chunking and symbol graph ([6858d7b](https://github.com/Ardit175/repolens/commit/6858d7b19cb5a933fcbeda9b858ebca8d3384a0f))
* detect C++ files and chunk them by function, class, enum and method ([6de4933](https://github.com/Ardit175/repolens/commit/6de49332670fed61b8e09cadec624716e1d8bdf2))
* extract includes and calls from C++ files into the symbol graph ([823d122](https://github.com/Ardit175/repolens/commit/823d12288cf73e67b56fc5efff40742afe822383))

## [0.5.0](https://github.com/Ardit175/repolens/compare/repolens-v0.4.0...repolens-v0.5.0) (2026-11-08)


### Features

* add C chunking and symbol graph ([fb6e0e7](https://github.com/Ardit175/repolens/commit/fb6e0e75041b1afcf27b5d9323b632f2af2573a0))
* add Scala chunking and symbol graph ([e5e7b67](https://github.com/Ardit175/repolens/commit/e5e7b671b9a540bb917b6045fbf73e62a70e8076))
* detect C files and chunk them by function, struct, union and enum ([ba94c31](https://github.com/Ardit175/repolens/commit/ba94c310dfe189fe07fcb572eaf77a9552602789))
* detect Scala files and chunk them by class, trait, object and method ([ee8ca3e](https://github.com/Ardit175/repolens/commit/ee8ca3ecbd027956e4d961b5f07a5eef0e086db0))
* extract includes and calls from C files into the symbol graph ([d863ff7](https://github.com/Ardit175/repolens/commit/d863ff771e775d1ecfbc6033a4f49acfc5558158))

## [0.4.0](https://github.com/Ardit175/repolens/compare/repolens-v0.3.0...repolens-v0.4.0) (2026-11-05)


### Features

* add Kotlin chunking and symbol graph ([4a815e6](https://github.com/Ardit175/repolens/commit/4a815e6aa631fc9d40e3e7fbf5a2294016e383b9))
* add Swift chunking and symbol graph ([faf4d00](https://github.com/Ardit175/repolens/commit/faf4d002c86177e1444a6c1063a72bde4bca0431))
* chunk Kotlin files by class, interface, object, enum, function and method ([e365cef](https://github.com/Ardit175/repolens/commit/e365cef4aeebeaa06244f84718818c4a637eabc3))
* chunk Swift files and extract their imports and calls into the symbol graph ([d479c3d](https://github.com/Ardit175/repolens/commit/d479c3d8e7b148ca27a9eae02247a43d108f82d2))
* detect Swift files and register the Swift grammar ([1482d2b](https://github.com/Ardit175/repolens/commit/1482d2bb482c08fde1917b1a1d0dd52fa98831e5))
* extract imports and calls from Kotlin files into the symbol graph ([3bbe59f](https://github.com/Ardit175/repolens/commit/3bbe59f23bac91568b0c52dc8657a0fcd432db68))

## [0.3.0](https://github.com/Ardit175/repolens/compare/repolens-v0.2.0...repolens-v0.3.0) (2026-11-02)


### Features

* chunk PHP files by class, interface, trait, enum, method and function ([3677a8c](https://github.com/Ardit175/repolens/commit/3677a8cc23d56e174e0b817e9eb22631f2d4b286))
* chunk Ruby files by method, singleton method, class and module ([e46a15a](https://github.com/Ardit175/repolens/commit/e46a15a2e438111ff1922adad1d77bd46673c619))
* extract imports and calls from PHP files into the symbol graph ([9e0ef81](https://github.com/Ardit175/repolens/commit/9e0ef81b15110d59cc69c37505f601a7a136782b))
* extract require imports and calls from Ruby files into the symbol graph ([8c603dd](https://github.com/Ardit175/repolens/commit/8c603dd8d3fb4b2d6cd9ade1f2bb9a2542e96811))
* PHP chunking and symbol graph ([eae04ea](https://github.com/Ardit175/repolens/commit/eae04ea558b4ac89d8c9f5620501131be8784338))
* Ruby chunking and symbol graph ([5683386](https://github.com/Ardit175/repolens/commit/568338604de1639ff03e71e27d0e2dfcd3da6518))

## [0.2.0](https://github.com/Ardit175/repolens/compare/repolens-v0.1.0...repolens-v0.2.0) (2026-10-31)


### Features

* chunk Rust files by function, impl method, trait, struct, enum and type ([3bbda41](https://github.com/Ardit175/repolens/commit/3bbda41fc260330ee82c8817caedaa31ae3c52ec))
* extract imports and calls from Rust files into the symbol graph ([97fac5f](https://github.com/Ardit175/repolens/commit/97fac5f524b270a11a87f05808e96b8a18198f43))
* Rust chunking and symbol graph ([5cabcdf](https://github.com/Ardit175/repolens/commit/5cabcdf43f1ad4e09b050db3febdc97f3fde22d7))

## 0.1.0 (2026-10-28)


### Features

* add embedding providers for Azure OpenAI and local transformers.js ([972f905](https://github.com/Ardit175/repolens/commit/972f90542a078bea6eb0999eb101ef70d9f75db3))
* add find_references and call_graph MCP tools ([6fb4eb8](https://github.com/Ardit175/repolens/commit/6fb4eb8412fbd24cf3436bb262ba4855926330fc))
* add findChunks lookup by path and name to the vector store ([312e0a6](https://github.com/Ardit175/repolens/commit/312e0a68a7112900cf4fa98ffca8edf61ac9fcfd))
* add gitignore-aware file walker ([2be8e0a](https://github.com/Ardit175/repolens/commit/2be8e0a079e38f061a49ced08415a3c7b52e986a))
* add Go chunking and symbol graph ([0b97c24](https://github.com/Ardit175/repolens/commit/0b97c24ad21593dcffaef41f5fddd68d75da4f80))
* add in-memory and Qdrant graph stores with a shared contract test ([2c5ecf1](https://github.com/Ardit175/repolens/commit/2c5ecf14b229cca10cd5b1debab50370497881e9))
* add incremental indexer that re-embeds only changed files ([ca5d73a](https://github.com/Ardit175/repolens/commit/ca5d73ae78f59b811b506e6bf9fd8f04b9fbe5bf))
* add MCP server (repolens serve) with four code tools ([ecfe194](https://github.com/Ardit175/repolens/commit/ecfe194bb070117f0264235ef2e16489b970641f))
* add MCP server with search_code, get_symbol, list_files and file_context ([c0cc688](https://github.com/Ardit175/repolens/commit/c0cc68865bd1855d29805226b9b15158aef46767))
* add repolens bench and docs folder ([2ee7a74](https://github.com/Ardit175/repolens/commit/2ee7a74d3d7d23e71627862ce6a123f0390740d5))
* add repolens bench for index time, search latency and recall ([9070c7f](https://github.com/Ardit175/repolens/commit/9070c7f21d40823f64352280a3b07dc154ba5f93))
* add repolens index command ([499869b](https://github.com/Ardit175/repolens/commit/499869b2986ac45d733058e0bbd96359f4da7454))
* add repolens map command ([991a4fa](https://github.com/Ardit175/repolens/commit/991a4fa4de1d56f9472b9d801bc571b8fbd0f6ab))
* add repolens map, an interactive HTML dependency graph ([cdc5d06](https://github.com/Ardit175/repolens/commit/cdc5d068c540d9b13a5f366c625ea04ef6eb5f74))
* add repolens serve command and a stdio contract test ([aae9e27](https://github.com/Ardit175/repolens/commit/aae9e27bf75c8a203e92b8a9a5cf6927f14cde24))
* add search, runtime config and doctor checks ([db990da](https://github.com/Ardit175/repolens/commit/db990daacb2466350cd893035797425308df4ef0))
* add symbol graph types and GraphStore interface ([22c9289](https://github.com/Ardit175/repolens/commit/22c9289d00671dfe97d8a3b65da4414d0b10c971))
* add vector store interface with in-memory and Qdrant backends ([0970cc0](https://github.com/Ardit175/repolens/commit/0970cc0452962a1c610cbe244e40f8f2577edff3))
* build a file dependency map from the index and render it as self-contained HTML ([cf01a50](https://github.com/Ardit175/repolens/commit/cf01a50f4bddb3c50e3ee4cfbf183ee957d9bb42))
* chunk Go files by function, method, struct, interface and type ([d2f4546](https://github.com/Ardit175/repolens/commit/d2f4546b751f47e20b0e4f5f5bbd3b4e4cac9fa6))
* chunk Java files by class, interface, enum, record and method ([5c80eb1](https://github.com/Ardit175/repolens/commit/5c80eb1bbb5c8eb70aa9ddeaf683a7cd3f2f04f3))
* chunk Python and C# files by symbol ([97ab7f9](https://github.com/Ardit175/repolens/commit/97ab7f9ebe4982514fffee744937c77cd937381d))
* chunk Python and C# files by symbol ([00b57e6](https://github.com/Ardit175/repolens/commit/00b57e63ff9ee250f0561a55cd76f5c03f12f789))
* chunk TS/JS files by symbol (M2) ([a8acd5a](https://github.com/Ardit175/repolens/commit/a8acd5a6570dec2d710441ccd56400cf6832d9fb))
* chunk TS/JS files by symbol with fallback windows ([85c58e0](https://github.com/Ardit175/repolens/commit/85c58e03643fc3c037a03d6c1dc7ed84ad630c97))
* detect language by extension and shebang ([658dfc0](https://github.com/Ardit175/repolens/commit/658dfc0cd5c709b65fea97cd98e1cb3c33510043))
* embedding providers and vector store (M3 part 1) ([a57dbf3](https://github.com/Ardit175/repolens/commit/a57dbf3e8bade5a3bf8fcc561d9609ef2b982de7))
* extract imports and call references for TS/JS, Python and C# ([ee41a89](https://github.com/Ardit175/repolens/commit/ee41a8989c0bf92edc7cc251aec354e2e1805ff8))
* extract imports and calls from Go files into the symbol graph ([ec9f22d](https://github.com/Ardit175/repolens/commit/ec9f22d4dd72d7dc7113964f166e75d9ce66581b))
* extract imports and calls from Java files into the symbol graph ([eb218c4](https://github.com/Ardit175/repolens/commit/eb218c4819bed8a8feedbdb6483452d029b70836))
* incremental index, search and doctor commands ([27c6494](https://github.com/Ardit175/repolens/commit/27c64948848a9704a0a43dff8d11430d90978b40))
* Java chunking and symbol graph ([c8a593f](https://github.com/Ardit175/repolens/commit/c8a593ffbe0bbc3062584bacd7787e25d088d597))
* keep the symbol graph in step with the index and wire it into the CLI ([b6f2804](https://github.com/Ardit175/repolens/commit/b6f2804b48bbc82cfa73b5700b43543feedfddae))
* M1 scaffold with index command, walker and CI ([e9c2437](https://github.com/Ardit175/repolens/commit/e9c243760d048875b73e51f122024d2bdf354599))
* symbol graph with find_references and call_graph tools ([35d10d9](https://github.com/Ardit175/repolens/commit/35d10d9fa946ae427ac2477e289bf72c927ef9c5))
* wire index, search and doctor commands into the CLI ([9a55432](https://github.com/Ardit175/repolens/commit/9a554327446d4a3f55b4fb8d55b2906f9c98d4d5))


### Bug Fixes

* pass GITHUB_TOKEN to gitleaks so pull requests can be scanned ([be8c3ca](https://github.com/Ardit175/repolens/commit/be8c3ca0d0584621d65694e29a3aeb9a5b6aef03))
* pass GITHUB_TOKEN to the PR title check ([21e1874](https://github.com/Ardit175/repolens/commit/21e1874cbeb284017046cd38e9e269757e5aa078))

## Changelog

## Unreleased
- 2026-12-07: M14 file experts: the `file_experts` MCP tool and `repolens experts` show who wrote and maintains a file or directory, from git history (commit share, bus factor, single-author files). CI, the weekly Security workflow and `npm run check` run `npm audit --omit=dev --audit-level=high`.
- 2026-10-27: M8: Go chunking (functions, methods with receiver parent, structs, interfaces, types) and Go imports and calls in the symbol graph.
- 2026-10-25: M8 finished: Java chunking (classes, records, interfaces, enums, methods, constructors) and Java imports and calls in the symbol graph.
- 2026-10-24: M7 start: `repolens bench` (index time, search latency, Recall@k, MRR) and a docs/ folder covering configuration, providers, MCP tools and benchmark method.
- 2026-10-23: M6 finished: `repolens map` writes a self-contained interactive HTML graph of files and their imports (zoom, pan, search, language filter, neighbour panel).
- 2026-10-21: M5 finished: import and call extraction for TS/JS, Python and C#, an incrementally updated symbol graph in Qdrant, and the `find_references` and `call_graph` MCP tools.
- 2026-10-19: M4 finished: `repolens serve` MCP server with `search_code`, `get_symbol`, `list_files` and `file_context`, in-process and stdio contract tests, setup docs.
- 2026-10-16: M3 almost finished: incremental `repolens index` (only changed files are re-embedded, deleted files removed), `repolens search` with path and language filters, `repolens doctor`, `.env.example`.
- 2026-10-14: M3 start: `EmbeddingProvider` with Azure OpenAI and local transformers.js (auto selection, batching, retry with backoff), and `VectorStore` with in-memory and Qdrant backends.
- 2026-10-12: M2 finished: Python and C# symbol chunking (classes, structs, records, methods, nested types, namespaces) with fixtures and tests.
- 2026-10-09: M2 start: web-tree-sitter parser layer, TS/TSX/JS/JSX symbol chunking with metadata and hashes, line-window fallback chunking.
- 2026-10-07: Pre-commit hook, release-please workflow and docker-compose for Qdrant.
- 2026-10-05: M1 scaffold: TypeScript tooling, `repolens index`, gitignore-aware walker, language detection, CI and security workflows.
- 2026-10-05: Project plan, working rules and decisions added.
