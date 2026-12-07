# RFC: Fury review using Craig's inspection patterns

- **Date:** 2026-11-30
- **Status:** In Flight
- **Author:** Sam / Codex
- **Amends:** 2026-07-27-rfc-agent-cli-orchestration.md

## Context and goals

The owner rejected both shipped approval iterations as disruptive, then rejected the later browser prototype as inconsistent with Craig. The useful requests are easier approval, an understandable workflow diagram, and access to YAML. Moving the existing approval controller into the main renderer did not align its interactions with the rest of Craig.

This revision extends Craig's task inspection workflow. It keeps its shell, focus model, typography, colors, row selection, document inspection, footer hints, and error presentation. There is one explicit approval action for the exact inspected plan, without a separate confirmation screen. Approval continues to authorize a plan without starting workers.

The owner reviewed the terminal-rendered prototype and chose to proceed with the single approval row for now. The first implementation is preview-only.

## Audit of current main

Audited against `f78333f` (`origin/main` on 2026-11-30).

| Existing contract | Source | What Fury currently does differently | Replacement |
| --- | --- | --- | --- |
| Shell state owns focus, inspector mode, selected document and scrolling | `src/ui/state.ts`, `src/ui/input/reducer.ts` | A separate `AppContext.furyPlans` owns selection, scrolling and confirmation | Add task-scoped Fury inspection state to the shared state/reducer contracts |
| Tab cycles tasks → center → inspector; Escape pauses Craig | `reduceMainKey`, `NAVIGABLE_FOCUS_REGIONS` | Fury intercepts every key; Tab closes its view; Escape unwinds its own navigation stack | Preserve ordinary focus, pause, quit, and terminal-detach behavior |
| Left/right changes inspector mode; up/down selects inspection rows | `moveInspectionMode`, `moveSelection` | A global Fury list has a different selection model | Add a conditional Fury inspector mode using the same mode-row and selection conventions |
| A selected file/change opens in the shared center inspection tab | `INSPECTION_TAB_ID`, `openInspectionKind`, `buildCenterTranscript` | Fury appends a synthetic `FURY PLANS` tab while the real shell still points at the PTY | Diagram, YAML, and worker scope open as inspection documents with accurate shell state |
| Inspector content uses `ShellInspectionSection`, mode rows and selected/focused rows | `buildInspectionSection`, `renderInspectionSection`, `renderInspectionRow` | Fury replaces the whole inspector with an unrelated title and scope layout | Keep the Files/Review mode row and shared row rendering; add Fury content through the same builder |
| Main presentation uses shared frames, tabs, palette and width calculations | `src/ui/render.ts`, `src/ui/layout.ts` | The browser prototype approximated product styling and introduced its own controls | Render the next prototype with Craig's actual renderer, at ordinary terminal dimensions |
| Actions are contextual reducer/dispatch commands with footer hints | `REVIEW_ACTION_IDS`, review-mode Enter handling, `reportRecoverableError`, `setSuccessToast` | Fury has its own `a` → confirmation → Enter flow | Explicit selectable approval row; Enter dispatches once and reports the result in place |
| Center inspection content and agent PTYs are distinct surfaces | `src/ui/app.ts`, `src/ui/pty/manager.ts` | A presentation override hides the PTY without consistently representing the inspected document in shell state | Resolve viewed PTY and unread acknowledgements from the real active inspection surface |

There is no reusable inspector button toolbar or plan-feedback composer in current main. The later prototype invented both. Extend the existing row/action mechanism explicitly; do not claim an already-existing toolbar can be reused. A browser screenshot is insufficient evidence of terminal design consistency.

## Proposal

### Entry and navigation

1. Keep the existing workspace/task tree. Attach pending-plan attention to its planning task without replacing the agent's activity state with an approval status.
2. On a task with Fury records, the existing inspector mode row becomes `FILES  REVIEW  FURY`. Other tasks retain the current modes. Initial task selection still behaves as it does today; it does not automatically replace the agent conversation.
3. Select Fury using ordinary inspector mode navigation. The `f` shortcut may navigate to this same task-scoped inspection state in control mode; it must not install a parallel key handler. It remains unavailable during file search, prompt composition, and attached-terminal input.
4. Resolve ownership with `plan.rootTaskId === selectedTask.id`. Do not confuse this with a worker's inherited task lineage `rootTaskId`, or include every descendant's plans.
5. When the selected task owns multiple Furies, show a flat list of its plans in the inspector, retaining stable plan IDs. A global attention entry may navigate to the owning task's inspector; it does not open a second approval application or attach a PTY.
6. Keep Tab/Shift+Tab, left/right mode or center-tab navigation, Escape pause, `q`, zoom, and Ctrl+] unchanged. Selecting a representation or worker uses the normal up/down and Enter row behavior. Preserve document selection and scroll position when moving between panes.

### Inspection documents

Use the existing center inspection tab. Its title identifies the selected document, such as `Fury diagram`, `account-settings.yaml`, or the selected step's scope. Keep agent/terminal tabs available through the standard tab mechanism. Do not add a second representation tab bar or a new center-tab framework just for Fury.

The Fury inspector exposes these normal selectable rows:

- Diagram (default inspection document when opening a Fury).
- Definition YAML.
- Resolved scope and limits.
- One row per worker or human checkpoint.
- Approve plan (when pending).

Selecting a row opens its document in the center, exactly as selecting a file opens its content. The inspector preserves the plan identity and pending/approved/running status above those rows. Approval remains reachable regardless of which representation is open, rather than becoming a different action in each document.

### Diagram

The diagram is a projection of the immutable resolved plan's steps and dependencies, not a graph independently inferred from source YAML or agent prose. It shows every dependency, concurrent branch, join, worker runner, and human checkpoint. Limits and unresolved dynamic targets remain accessible in resolved scope.

Use deterministic topological/wave layout and terminal text with Craig's own selected/focused/muted styles. Select a worker through its ordinary inspector row; highlight that step in the diagram. Enter opens the complete worker scope in the shared inspection document. No spatial graph keymap, zoom toolbar, decorative cards, or special colors are required.

At the minimum supported terminal size, use a compact vertical dependency layout with explicit `needs` references when connectors would overlap or become ambiguous. Never silently omit an edge, step, or checkpoint to fit. The whole document uses shared inspection scrolling. Wide fan-out, long IDs, Unicode, and long prompts must remain inspectable.

Mermaid is a useful export format for the same graph, but a browser Mermaid renderer is not a dependency of terminal review. Mermaid export, image export, and clipboard actions are outside the first slice; existing Craig has no general clipboard action to reuse without extending its contract.

### YAML and immutable identity

Show the saved definition under `.craig/fury/definitions/<definitionHash>.yaml`, associated with the inspected plan. Do not read the mutable `plan.sourceFile` and label it as the reviewed definition. The path can be shown as source metadata.

Add a domain-owned read adapter for the saved definition; validate its normalized definition hash using the same parser/hash semantics as the planner. `definitionHash` hashes the normalized definition, not the literal YAML bytes. Do not invent a raw-byte hash check that rejects legitimate formatting or comments. If the saved definition is missing or invalid, show an explicit unavailable error, not a fallback to newer source.

YAML is read-only. Use existing file-content styling and scrolling, with terminal-control sanitization. Label authored placeholders as such; the resolved-scope document shows actual inputs, targets, runners, prompts, schemas, and limits. Dynamic references that resolve only during execution stay clearly marked. Approval always binds the immutable resolved `planHash`, whichever document is displayed. Plan ID/hash and definition identity are inspectable details, not the default approval headline.

### One approval action

Select `Approve plan` in the inspector and press Enter. This is an intentional action row, not the default Enter behavior for a task, diagram, step, or YAML document. There is no second confirmation view and no special `a` handler that can approve from unrelated contexts.

Bind the action to the selected plan ID and reviewed hash before starting asynchronous work. Keep existing human-only checks, preview gating, hash verification, locking, superseded-plan rejection, and replay behavior. Ignore repeated activation while saving. Do not enable approval automatically when the UI discovers a revised plan; mark the inspected revision stale and require selecting the replacement.

On success, keep the current inspection document, selection and scroll position. Show `Approved — waiting to start` with Craig's existing action-message/toast treatment. The diagram, YAML and scope remain available; they must not disappear when a plan leaves the pending-plan list. Load relevant plans/approvals/runs by owning task instead of using `listPendingFuryPlans` as the sole inspection data source. If the planning agent subsequently creates a run, show its durable status in place.

This changes the UI interaction, not the approval policy. Mandatory human approval and the separate agent `fury run` step remain. Automatic approval, combining approval and launch, and changing feature graduation are outside this revision.

### Feedback and revision comparison

A plan-level `Request changes` action is desirable but is not already implemented by the runtime review APIs. Existing request-changes decisions belong to checkpoints inside running Furies. Do not send pre-run feedback to those records, create a fake review, or reuse task creation state to compose feedback.

For plans with a previous immutable revision from the same task and source, open **What changed** in the existing inspection tab. Compare resolved inputs, limits, worker scope, dependencies, and human checkpoints. A new path starts a new lineage. A comparison has no effect on approval.

Next, add a scoped composer using Craig's prompt-input treatment. Keep its state distinct from `taskPromptInput` so submitting cannot create a task. Bind each submission to the reviewed plan ID/hash and the exact `createdBy.agentTabId`, validated against the root task. If the plan was authored by a human or the original tab is gone, explain why feedback cannot be routed. Do not silently select a different agent.

Record the feedback against that pending revision under the same lock as approval. The committed request is the source for durable prompt delivery, using one idempotency key per request. Check the outcome through the command receipt and surface uncertain delivery without automatically writing the prompt into the PTY again. Feedback does not revoke an approved plan, and a successor still needs its own approval.

## Architecture and data changes

- `state.ts` owns new inspector/document IDs, task/plan selection and restoration. Keep stable PTY selection separate from the active inspection document.
- `input/reducer.ts` owns all selection, focus, scroll and action-intent reduction. Extend typed reducer options with available plan/step/document IDs; derive them from the shell model.
- `input/dispatch.ts` executes typed intents through shell adapters and renders results. Remove the broad Fury key/mouse interception once equivalent shared paths exist.
- `shell/data.ts` builds ordinary center/inspector rows and footer hints. The diagram formatter is pure presentation code; it does not schedule workers.
- `app.ts` uses the standard `buildShellData`/main presentation path. Remove the Fury-specific presentation override and synthetic tab.
- Domain orchestration owns definition reads, approval and feedback result types. Retain `input/ → shell/ → domain/`; the domain does not import UI types.
- Existing plan/run records do not need a schema change for inspection/approval. A later feedback slice must specify its own persistence, migration and delivery semantics before implementation.

## Edge cases, security and observability

- Preview off: preserve existing supported run inspection behavior; do not permit new plans or approvals. Do not expose unsupported modes or steal search/terminal keys.
- Rapid task/plan switching: discard stale asynchronous document loads, refreshes and approval results. Approval must never target the newly selected plan accidentally.
- Background PTY updates: do not overwrite the inspection document or mark hidden agent output read. Selecting the original PTY returns to that session without spawning one.
- Multiple plans/runs: keep root task, plan ID, definition and run identity explicit. Approval status comes from durable records, not a renamed UI label.
- No plan: show a normal inspector empty state; do not change task selection or open a modal. Preserve stable selection when the pending set changes.
- Render bounded visible rows and sanitize YAML/prompts. No shell evaluation, embedded terminal escapes, browser rendering, or executable diagram directives.
- Use the existing TUI human actor and event/logging conventions. An uncertain approval write must be reconciled from persisted state before offering a retry; no duplicate run or feedback delivery.

## Implementation tracker

### Status summary

- `1.1` Source audit and interaction mapping: complete as design work. Runtime unchanged.
- `1.2` Shared-renderer walkthrough of diagram/YAML/action rows: fixture prototype built and reviewed.
- `1.3` Task-scoped inspection and single-action approval: merged in PR #331; shared file-viewer and inspector-row consistency corrections are implemented locally.
- `2.1` Plan feedback and revision comparison: started on `craig/fury-plan-feedback`. Revision comparison is implemented locally. Feedback composition and delivery remain open.

### Verification summary

- Inspector consistency follow-up shares the selectable-row builder with Files, uses the saved YAML filename and existing file icon, follows Review section spacing, and retains the selected/focused approved row. No empty Actions heading appears for replaced or running plans.

- Revision comparison checks cover same-task and same-source predecessor selection, prompt changes, and opening a plan name and timeout comparison in the shared inspector without approving either revision. Feedback delivery is not implemented or verified.

- The full suite passed (968 tests across 86 files). The seven targeted Fury checks passed again on the final source, along with typecheck, both builds, package audit and package smoke. Lint passed with the local, ignored `.context/` prototype and recording scripts excluded. The app-shell and real-terminal Fury checks passed. They exercise shared inspector navigation, reading the saved YAML after the source file changes, inspecting worker scope, one-action hash-bound approval, preserving the open document, stale revision rejection, and no run creation.

- The audit read current `origin/main`, including shared state/reducer contracts, renderer, inspector data, current Fury controller and immutable-definition storage/hash semantics. It found a broad input interceptor, a presentation-only active tab, divergent Escape/Tab behavior, and a prototype-only button toolbar.
- `2026-12-02` The fixture walkthrough renders Files, Diagram, saved-YAML sample, worker scope, approval selection, approved-in-place, and return to agent at 120×36 and 160×40. The fixture YAML passes the existing Fury validator, and render assertions check all seven stages at both sizes. Visually inspected the diagram and approval captures at 120×36 and YAML at 160×40. The viewer switches pre-rendered states; it does not run the reducer, read definition storage, or approve live work. Long-label and general graph layout remain implementation checks. App runtime and tests are unchanged.

### Next resume point

Ship and try the file-viewer and right-inspector consistency corrections, then continue `2.1` with the plan-level feedback composer and durable command receipt. Verify rejection for a replaced revision or unavailable author tab, serialization against approval, and crash/retry behavior without duplicate dispatch. Keep execution-dashboard expansion and automatic approval deferred.

## Rollout and handoff

### `1.2` Terminal prototype

**Implementation**

- Assemble representative `ShellData` fixtures through the existing presentation renderer; use current product frames, rows, tabs and palette.
- Present diagram, immutable-YAML content, worker scope and approval action in the same geometry as file/review inspection. Clearly label simulated state.
- Do not change shipped runtime behavior, add a browser design system, or publish/merge the prototype as an accepted UI.

**Verification**

- Inspect screenshots/recording at 120×36 and a wider terminal. Check selection visibility, long/Unicode labels, fan-out joins, checkpoint visibility and action reachability.
- Walk task → inspector → document → approval → original PTY, using existing keys. Record owner feedback before proceeding.

**Tracking update**

- Update all three tracker sections; record visual evidence and explicitly distinguish owner acceptance from automated checks.

### `1.3` Shared inspection and approval

**Implementation**

- Deliver task-owned plan loading, domain snapshot reads, inspector mode/rows, diagram/YAML/scope documents, shared input intents, and exact-plan approval as one vertical slice.
- Remove the old controller/presentation override only after parity checks. Keep compatibility/restoration and feature gating explicit.
- Add a `craig-cli` patch Changeset. No local publishing or manual version edits.

**Verification**

- Pure diagram tests must cover all dependency edges, deterministic order, joins/fan-out and narrow fallback. Snapshot tests must cover newer mutable source, missing/corrupt definition and normalized hash validation.
- App-shell tests must cover focus/tab/Escape/quit parity, selecting files/review after Fury, task/plan switching during loads and approval, retained position after success, revised-plan rejection, preview-off/search/PTY behavior, hidden output remaining unread, and approval without run creation.
- Real-terminal coverage must prove ordinary task attach and direct new-task launch remain intact, alongside native plan inspection/approval.
- Pass all seven release gates: test, typecheck, lint, build, npm bundle build, package audit and package smoke. Run in-scope terminal flows during iteration. Record unrelated/environmental failures explicitly; do not count them as passing checks.

**Tracking update**

- Update all three tracker sections in this and the amended orchestration RFC. Do not close orchestration GA acceptance based on UI completion.

## Acceptance criteria

- `[1.2]` The owner reviews evidence rendered by Craig itself before another UI implementation is shipped.
- `[1.3]` Fury navigation follows the same focus, mode, document and action contracts as file/review inspection; it does not intercept all keys or append a presentation-only active tab.
- `[1.3]` The diagram exposes every worker/dependency/checkpoint, and the YAML is the saved definition associated with the resolved plan being approved.
- `[1.3]` One deliberate action approves the exact inspected plan without a confirmation screen, preserves inspection context, and starts no workers.
- `[1.3]` A revised or mismatched plan cannot inherit an approval. Agent self-approval and implicit launch remain prohibited.
- `[2.1]` Plan feedback is revision-attributed and durably queued once per committed request, with a delivery receipt or explicit uncertain outcome and fresh review of revisions.
