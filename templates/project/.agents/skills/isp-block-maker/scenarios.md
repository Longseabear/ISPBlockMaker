# ISP scenarios

Use scenarios for named sensor/lux/gain/register settings, input/reference image sets and repeated runs of an existing harness. Use the actual MCP schemas; scenario operations have no dedicated CLI command. Do not edit `.isp/scenarios.json` directly.

1. Inspect `list_scenarios` and resolve image IDs using `get_viewer_state` or `import_viewer_image`. RAW interpretation must already be registered correctly in the viewer.
2. Call `save_scenario` with `request_id` (UUID), `expectedVersion: null` and `config` to create. For edits include `id` and the version read. Copy by saving the desired configuration without `id`. Creation does not execute anything.
3. Use `get_scenario_manifest` with `scenario_id` to hand off settings and images. It returns `snapshot`, `hash`, `missing` and usage instructions. Paths are relative to the workspace, not the source root. Missing originals must be resolved before running. Keep bytes/base64 out of text context; use paths for numerical processing and viewer tools for display.
4. For an authorized run, call `preview_harness_scenario` with `diagramId`, `scenarioId`, `scenarioVersion`. Inspect errors and effective step parameters. Then call `start_harness` with the same IDs/version, returned graph `revision`, a UUID `request_id`, provider and mode. Manual mode prepares a paused run; it does not execute the first step. Poll/control that explicit run with its current version.

Example `config` (replace IDs with existing ones):

```json
{
  "name": "Night / gain 8",
  "description": "Check noise and clipping against the reference",
  "tags": ["night", "sensor-a"],
  "settings": {"sensor": "sensor-a", "lux": 1, "gain": 8, "ccm": [1,0,0,0,1,0,0,0,1]},
  "harnessId": "noise-workflow",
  "stepParameters": {"simulate": {"gain": 8}},
  "images": [{"imageId": "11111111-1111-4111-8111-111111111111", "role": "input", "note": "Low light capture"}]
}
```

`settings` accepts named scalar values or scalar arrays; it is agent context, not an implicit write to code/config files. `stepParameters` explicitly merges scalar overrides into named Run steps and validates their recipes. For file-based settings, use the project's explicit recipe/config writer and record the path in the settings. Images have an ordered role/note and optional display `render: {mode, gamma, black, white}`. Rendering never modifies source bytes or RAW interpretation.

Runs freeze the scenario version, settings, image metadata/paths and effective Run parameters. Later edits/deletion do not change that run; the snapshot is included in each agent step's context file and retained in run history. Image bytes are referenced, not copied per run. Do not change or delete referenced originals during a run. The hash identifies metadata, not a fresh byte-integrity check.

Scenario definitions accompany workspace bundles. Image originals remain subject to the bundle's image inclusion options; omitted originals are reported as missing after import. Harness definition-only export does not include scenarios. Public read-only MCP sharing does not expose scenario settings or these local tools.
