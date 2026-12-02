# Development Harness workflows

The agent authors a concrete workflow; the user reviews and adjusts it in Board. ISP Block Maker stores definitions and execution evidence, assigns steps and runs deterministic validation. Ordinary one-off work does not need a harness. Read [harness-blocks.md](harness-blocks.md) for scenario/image/function blocks.

## Author a useful draft

Discover real diagrams, project sources, recipes and scenarios through MCP. Prefer `save_harness` to populate an entire harness with stable step IDs, names, `step` execution settings and optional `pass`/`fail` target IDs. The app generates ports and initial positions. Existing step documents and positions are preserved. Omitted old steps require explicit `removeMissing: true`. Read the current revision and reconcile user edits on conflict.

```json
{"request_id":"UUID","revision":1,"diagramId":"model-check","name":"Model verification","steps":[{"id":"implement-model","name":"Implement model","step":{"kind":"agent","prompt":"Implement against the reference and document changed files.","provider":"inherit"},"pass":"verify-model"},{"id":"verify-model","name":"Verify","step":{"kind":"run","recipeId":"verify-model"},"pass":"review-model"},{"id":"review-model","name":"Review evidence","step":{"kind":"manual","prompt":"Review the measured error and outputs."}}]}
```

Register actual commands through `save_run_recipe` before referring to them. Expose meaningful editable inputs such as dataset, gain and tolerance. Put numerical assertions in the validation command; acceptance text is descriptive. Do not invent successful measurements or missing source paths. `list_harness_block_types` discovers installed function blocks. Use `check_harness`, then `present_board` with the saved `block_ids` to show the draft. Saving/presenting does not run it. UI entry: `+ Diagram → 에이전트로 하네스 구성`, or an existing harness's **에이전트로 구성**.

## Execute in the current agent

When the user asks this agent to execute a harness, use `start_harness` with `execution: attached` (MCP default), the checked revision, diagram ID and explicit target Pipeline/block IDs if needed. This works for Interaction and Terminal agents and external MCP clients. It keeps the calling MCP identity as owner, without spawning another Interaction agent. `provider` describes the engine; attached steps should use `provider: inherit`.

1. `claim_harness_step(run_id)` returns `assigned`, `attempt_id`, `claim_id`, `deadline` and `context_path`. Read that file before working. Repeated claims by the same owner return the same assignment; do not perform the command twice.
2. Perform only the assigned work within the requested scope. Report `completed`, `failed` or `blocked` using `report_harness_step` with exact IDs, a fresh UUID `request_id`, honest summary and evidence paths. `completed` reports work completion; verification belongs to the subsequent Run. `blocked` pauses for inspection.
3. If the response was lost, retry the exact report with the same request ID/content. A changed or stale report is rejected. Do not repeat external effects to manufacture a new report.
4. Claim again. The server executes intervening Run/function blocks. `server_running` or `dispatching` means claim again with the bounded wait; `waiting` means stop for the user. On `paused`, `stopped`, `failed` or `completed`, stop work and describe the state.

After a user gate, an attached external/Terminal agent may be idle. The app does not inject keystrokes into that session. When the user asks to continue, inspect the run: claim if running, explicitly resume if paused, and wait if a user verdict is still pending. App-managed workers are dispatched automatically after the user verdict.

User gates (`manual` or `review: true`) are decided in the app. MCP workers cannot approve their own gates. Do not use root CLI/API credentials or edit run-state files to bypass this. A chat ending or terminal becoming idle is never a completion report. If an assignment expires, stops or changes, stop using it.

## App-managed workers

The execution dialog defaults to the current UI mode and pins the choice for that run:

- `interaction`: the server starts a linked conversation, reusing it for subsequent steps with the same provider. Each dispatched turn claims and reports one step.
- `terminal`: the server starts a dedicated PTY worker for each agent attempt with a short instruction-file reference and automatic MCP. It retires that process after the result arrives, preserving the terminal output for inspection. It does not type into an unrelated existing terminal. Up to 8 live terminal processes and 20 ended harness buffers are retained; each buffer is bounded to 200,000 characters.
- `attached`: the current MCP agent claims successive steps. Existing terminal sessions use this path when the user asks them to execute a harness.

Changing the visible Interaction/Terminal mode does not change a running harness's executor. The run card opens the assigned session. System/Run blocks execute on the server in every mode.

## Pause, recovery and concurrency

`control_harness` supports pause, stop, mode and resume with the run version read. Pause completes the current step; stop revokes the assignment and interrupts app-managed work. Attached external work must cooperate with stop; the app cannot kill an arbitrary outside process. Never claim process isolation for these scopes.

Connection revocation or terminal/chat exit before a report, step timeout, and server restart pause execution. External network loss without a closed MCP session is detected at the step deadline. Defaults allow up to 1800 seconds per step; set appropriate limits. There is no automatic lease stealing or replay. After inspecting the previous effects, an explicit resume of an attached run assigns it to the calling MCP identity and creates a fresh attempt; stale reports cannot advance it. Waiting user gates resume as gates, never as new worker tasks.

Automatic mode follows pass/fail edges after results. Manual mode prepares a paused run and pauses between steps; resume executes the current step. `maxSteps` and `maxVisits` include first attempts, and resume does not reset them. Existing pre-protocol runs retain their legacy executor on resume; create a new run for the unified worker protocol. Legacy root CLI manual result recording remains for users; agents use claim/report.

Definitions, prepared contexts and recipe hashes are frozen per run. Source files/skills remain live. Board edits apply to future runs. Run records live under `.isp/harness-runs`; context files include exact task, target, current inputs, previous results and skill paths. Preserve evidence paths; never edit managed execution state.

Empty `resources` reserves the whole workspace. Disjoint declared workspace-relative scopes permit concurrent runs; overlapping paths conflict. These are cooperative scheduler locks, not a filesystem sandbox or isolated worktree. Ordinary chats are outside these locks. User gates retain reservations; paused runs release them and recheck on resume.

## Sharing and files

Harness export/import carries definitions and dependency names, not scripts, credentials, conversations, scenarios or run history. Rebind local recipes/scenarios after import and check before executing. Pipeline and Harness IDs are distinct; UI selection is never an assignment. Use [block-documents.md](block-documents.md) for supporting docs and small helpers; keep product code in the existing source tree.
