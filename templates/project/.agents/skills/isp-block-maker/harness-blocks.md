# Function blocks in a harness

Use `list_harness_block_types` for the installed catalogue, config fields and output references. Add an ordinary harness block through `edit_graph`, with `in` / `pass` / `fail` signal ports. For a registered function use `harnessStep.kind: "action"`, its `blockType` and validated `config`. Generic agent/run/manual steps remain supported. Block registration or graph edits do not execute work.

```json
{"kind":"action","blockType":"scenario.load","config":{"scenarioId":"UUID_FROM_LIST","scenarioVersion":1}}
```

Select a real scenario ID/version from `list_scenarios`. The block pins its snapshot at run creation and activates `executionContext.values`, `images`, `source` and compatibility `parameterOverrides` only after it passes. Multiple scenario blocks can switch the current context as the actual flow proceeds. Do not assume a scenario applies globally before its block runs.

```json
{"kind":"action","blockType":"recipe:measure","config":{},"parameters":{},"contextBindings":{"gain":"values.gain","input":"images.0.absolutePath"}}
```

Project Runs automatically become named `recipe:ID` block types. Register real executable/argv/cwd/parameters/output checks with `save_run_recipe`; then discover the updated catalogue. `contextBindings` resolves a dotted path in the current execution context. It does not evaluate code or read arbitrary paths. Scalars become string argv; scalar arrays become JSON strings. Recipe parameters must be declared. For files under the Viewer state directory, use the provided absolutePath, since Recipe cwd is normally source-relative.

`viewer.show` accepts an explicit registered `imageId`, or an `imageIndex` (zero based, default 0) from the current context, plus an optional `message`. A successful step records a display command, not proof of visible application or numerical correctness. Do not send image bytes/base64 into text.

Use `check_harness` then the normal `start_harness` without root scenario arguments for a graph containing scenario blocks. Preflight traces context along pass/fail branches and loops and rejects missing inputs. Each attempt records the actual parameters and result. Agent steps receive the current `executionContext` in their context JSON. Existing root-level `scenarioId`/`scenarioVersion` remains a compatibility path; prefer explicit blocks for new graphs.

Adding a new system-integrated block requires a trusted server registry handler with a config schema, UI fields, side-effect-free prepare/context validation, and execution returning passed/result. Prepared context activation is explicit and waits for optional review. Arbitrary workspace JavaScript is not loaded as a plugin. For ordinary custom processing, use a project Run rather than changing the app server.

Handler `prepare` is synchronous; `execute` is asynchronous. If prepare supplies a `context`, every successful handler return must propose `activateContext: true`; the scheduler applies it only after a final pass verdict. A fail verdict keeps the previous context. Both outcomes are checked by default. Declare `canFail: false` only for handlers that pass or throw an infrastructure error; optional user review still enables the fail path. Inconsistent results pause the run instead of bypassing preflight assumptions.
