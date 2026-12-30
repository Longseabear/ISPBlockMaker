---
name: isp-visualizations
description: 시각화, 비주얼라이제이션, 리포트, 차트, 이미지 비교. Generate and register ISP reports, plots, comparisons and self-contained HTML in Visualizations. Use for 리포트 발행해, 시각화해 or 결과 비교; plain source-image viewing uses isp-image-viewer, and explicit SDD uses isp-documentation.
---

# Visualizations · 시각화와 결과 리포트

When workspace MCP is available, use `register_report` with the generated workspace file path, then `present_report` to show it. For revisions use `list_reports` and `update_report` with the current file version. The server reads HTML/image bytes; do not paste base64 into model context. The CLI below remains available. See [MCP workflow](../isp-block-maker/mcp-search.md).

## Updating an existing report

HTML and report generators may be edited. For corrections to wording, layout or presentation of the same result, read `project`, inspect the target artifact and retain its current `file` value. Edit the authoring file and update the registered report:

```text
artifact-update ARTIFACT_ID artifacts/generated/result.html --expected-file CURRENT_FILE --title "Corrected comparison"
present --artifact ARTIFACT_ID --message "Report updated"
```

`--title` is optional; omitted metadata stays unchanged. The ID, block, revision, run association and creation time are preserved; `updatedAt` records the edit. Connected Visualizations reload the new file. A stale `--expected-file` is rejected: inspect the intervening edit and merge before retrying. If the authoring file is missing, recover the current registered content through the authenticated `/artifacts/FILE` route into an authoring file before editing. Never write directly into the managed artifact store. New experiments, changed measurements or changed implementation provenance should be registered as a new artifact instead. Existing LAN share snapshots are unchanged until explicitly updated using the sharing UI; a local report edit does not authorize publication.

Read [shared rules](../isp-block-maker/common.md) once. A report/visualization request should produce a registered result in Visualizations, not only a chat explanation, file path or source opened in Image Viewer. Here “발행” means local registration, not external publication. Follow an explicitly requested destination; use [Image Viewer](../isp-image-viewer/SKILL.md) for source inspection and [Documentation](../isp-documentation/SKILL.md) only for explicit SDD requests.

Use [visualization methodology](../isp-block-maker/visualization-method.md) to choose evidence and presentation from the user's question. Read the relevant graph, code and outputs. Prefer an existing relevant generator; use [report-building.md](../isp-block-maker/report-building.md) for the reusable `report-build` renderer when images, lines, histograms or tables fit the question. Use [execution recipes](../isp-block-maker/execution-recipes.md) when a verified repeatable command is needed to produce data.

Use actual measurements and label illustrative examples/approximations. Follow [change-impact.md](../isp-block-maker/change-impact.md) for comparable conditions and source/evidence identity. Do not change the pipeline merely to make a report more attractive. Algorithm changes follow [block development](../isp-block-development/SKILL.md).

Write drafts under `tmp/<task-or-job-id>/`; put final output under durable `artifacts/generated/` before registering:

```text
artifact artifacts/generated/result.html --block BLOCK_ID --revision N --title "Comparison" --run RUN_ID
present --artifact ARTIFACT_ID --message "Comparison ready"
```

`--run` is optional and identifies an active attempt, not a recipe-run ID. Link returned artifact IDs in that attempt when applicable. Use a relevant existing block; a graph-wide report can be associated with its output/entry block without inventing a processing node. N is the revision captured when producing the result, not a newer value guessed after a conflict. Reconcile any intervening change and regenerate affected results as needed. Use the saved artifact ID from registration and verify returned state.

For multi-page reports, keep the entry HTML and its linked pages in a dedicated folder. Link pages with relative paths such as `<a href="plots/noise.html#roi">Noise</a>` and link back with `../index.html`. Register the entry file once. Check the linked pages and their assets before sharing. After edits, update the entry report and republish the existing share when requested. Only reachable pages are included. Use static HTML links because iframe documents and script-generated routes are not packaged. The complete snapshot must fit in 10 MiB.

Write ordinary HTML with relative local images, stylesheets and classic scripts. `register_report` / `update_report` and CLI `artifact` / `artifact-update` automatically package those resources into a self-contained registered copy; authoring files remain unchanged. Read [HTML asset packaging](../isp-block-maker/report-assets.md) for supported references and boundaries. A separate `report-build` step is optional, not required. Registered HTML runs sandboxed without network or parent-app access; CDN and remote assets are not downloaded. Supported image artifacts are PNG/JPEG/WebP; maximum file size is 10 MB. Registration has no screenshot or visual-quality gate. `demo` runs only the supplied synthetic grayscale example; it is not a generic graph executor or RAW/RTL validator and may not exist in a user's project.

Record a concise work summary and choose the final useful view through [completion.md](../isp-block-maker/completion.md). Registration/presentation failure is unfinished display, not success: fix it or state the specific saved/pending state. Preserve unsaved edits and terminal. If both a report and source inspection were requested, leave the user's last requested destination in front.

For mathematical explanations, use `report-build` math sections as described in [report building](../isp-block-maker/report-building.md#offline-mathematical-formulas). The local KaTeX renderer embeds styles/fonts for offline sharing. Plain `$$...$$` in ordinary HTML is not automatically rendered.
