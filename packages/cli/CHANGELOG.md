# craig-cli

## 0.23.8

### Patch Changes

- cd04dcf: Reduce idle control service CPU usage by remembering which Fury events have already been recorded. Existing workspaces build this checkpoint automatically on first use.

## 0.23.7

### Patch Changes

- 5317863: Return to an interactive shell in the task worktree when an agent exits cleanly. Keep the same tab and scrollback, and prevent queued agent prompts from reaching the shell.

## 0.23.6

### Patch Changes

- fa9693e: Forward clipboard pastes as bracketed text to apps that request it in Ghostty and xterm sessions. Multiline pastes now reach the app as a single paste without typing each line or pressing Enter.

## 0.23.5

### Patch Changes

- 71654c0: Preserve large pastes in Ghostty and xterm sessions by waiting for terminal request acknowledgements before sending subsequent requests. This prevents a burst of pasted characters from exceeding the control service's request limit and disconnecting the terminal.
  
  Keep UTF-8 characters intact across input reads so pasting Unicode text cannot stall the outer terminal key parser.
  
  Preserve emoji and other supplementary Unicode characters in xterm terminal input.

## 0.23.4

### Patch Changes

- bfb24ae: Align the Fury inspector with Files and Review. Use shared selectable rows, the standard file icon and filename for YAML, spaced section headings, and the normal focus indicator after approval.
- bfb24ae: Show what changed between Fury plan revisions in the task inspector. Review changes to inputs, limits, workers, and checkpoints before approving the new revision.
- bfb24ae: Use the standard Craig file viewer for saved Fury YAML. Show the filename, file details, and original line numbers without rewrapping the definition.

## 0.23.3

### Patch Changes

- dd31e88: Prepare the Linux x64 standalone preview and a combined macOS ARM64 and Linux x64
  release candidate with a Homebrew upgrade for the canonical `craig-cli` formula.
  The executable remains `craig`. npm installs and manual standalone upgrades
  are unchanged.
- dd31e88: Match runtime discovery and delegated agent launch acknowledgements by request ID so asynchronous terminal and lifecycle updates cannot falsely report a failed runtime or PTY launch.
- 9a401df: Fix Craig startup through global npm symlinks, including fnm launchers, by resolving pinned runtime dependencies from the real CLI bundle path.

## 0.23.2

### Patch Changes

- ce4446f: Review Fury plans in the task inspector. Open a dependency diagram, the saved YAML, or worker scope in the shared inspection tab. Approve the reviewed revision in one action without leaving the document or starting workers.

## 0.23.1

### Patch Changes

- 2654393: Name the Homebrew formula craig-cli to match the npm package while keeping the executable named craig. Update offline recipe generation and installation guidance.
- 9d62fd4: Show the active terminal session's actual Ghostty or xterm backend in the terminal header. Preserve the reported backend across output updates, scrolling and preview changes, and show an unknown label for older runtimes that do not report it.

## 0.23.0

### Minor Changes

- d80c8af: Automatically replace compatible control services on invocation from a newer stable release, preserving running agents, PTYs and terminal history. Add `craig daemon restart` with explicit empty legacy migration acknowledgement, bounded admission draining, compatible rollback and non-replaying client reconnection.
- d80c8af: Keep new-workspace agents and terminal state in independent session hosts, with a replaceable control service and a resident legacy-client guard. Pin runtime dependencies outside the installation and admit task creation before provisioning, with inspectable recovery and reusable operation ids. Preserve legacy conversations until a safe empty transition.
- d80c8af: Add read-only daemon status and shared capability negotiation across terminal, activity, navigation, and delegated launch clients. Preserve legacy sessions, refuse ambiguous runtime ownership, and provide a non-destructive empty-drain bridge for future migration.

### Patch Changes

- a55289f: Check published GitHub Releases for new Craig versions instead of npm's latest tag. Only stable Craig release tags trigger notifications; npm installations keep their npm update flow and standalone binaries keep manual update guidance.
- a55289f: Prepare an explicitly unnotarized macOS ARM64 standalone preview with policy-gated CI release archives/checksums, reviewed manual attachment support and a versioned Homebrew recipe. Automatic release attachment requires the repository policy CRAIG_BINARY_RELEASE_POLICY=unnotarized-preview. Standalone updates remain manual; npm publishing and updates retain their existing contract.
- d80c8af: Allow up to thirty seconds for a drained control service to release ownership during replacement and explicit workspace shutdown. Slow native watcher teardown no longer prematurely blocks a safe replacement or leaves an empty workspace guard running; live owners are never force-killed.
- d80c8af: Preserve Ghostty backend selection and terminal key handling across session-host updates, and pin standalone executables for daemon roles without requiring a separate Node installation.
- d80c8af: Keep pinned runtime artifacts when discovery records disappear, preserve running tasks when upgrade draining rejects foreground attachment, and reject unsupported prompt submission before durable writes.
- d80c8af: Apply updated session-host revisions to new sessions while keeping existing agents and retained terminal views on their original hosts. Retire hosts only after an atomic check of processes, views, pending creates and holds, and clean verified unused runtime artifacts across workspaces without removing live or rollback dependencies.

## 0.22.1

### Patch Changes

- 7a77854: Add the opt-in Ghostty terminal preview for newly created sessions. Bundle the verified terminal library for offline use while preserving existing running sessions when the preview is toggled. Stop queued replies when a terminal is disposed from its reply callback.
- 7a77854: Clean up terminal resources when a task's PTY fails to start or its backend fails while processing output.

## 0.22.0

### Minor Changes

- f5dbba2: Add macOS ARM64 standalone binary build support with verified runtime resources and manual update guidance. Standalone daemon sessions relaunch the Craig executable directly, while npm installations retain their existing update and restart behavior.

## 0.21.0

### Minor Changes

- 6fd4676: Graduate Panel polish into the default terminal UI, including framed panes, integrated tabs, compact workspace navigation, and shared live summaries on start and pause. Remove the Panel polish preview toggle and ignore its saved value so existing workspaces use the stable layout without configuration changes.

## 0.20.2

### Patch Changes

- 0ce786f: Review and approve Fury plans inside Craig’s workspace, with the task sidebar, execution inspector, scrolling, and inline confirmation. Preserve task context when returning from plan review.

## 0.20.1

### Patch Changes

- 9fca576: Automatically refresh agent capabilities while their daemon-owned sessions are running, preserving the existing token, scope, and limits so long-running agents keep working beyond seven days. Agent commands also refresh on demand after long sleeps or when using an older compatible daemon, without restarting PTYs. Revoked credentials remain denied, and inactive sessions retain their expiry.

## 0.20.0

### Minor Changes

- 0ef41e3: Add an explicit restart action after in-app updates so Craig can launch the newly installed version while preserving workspace sessions, and clearly label continuing on the current version.

## 0.19.8

### Patch Changes

- 3606740: Add a Fury plan approval screen to the agentOrchestration preview. Select the pending-plan sidebar row or press f in control mode to review scope, worker prompts, limits, and review gates. Explicit confirmation approves the exact reviewed plan without starting workers; replaced plans require another review.

## 0.19.7

### Patch Changes

- 2153388: Keep the Panel polish pause menu consistent with the start menu, including the shared tagline, live workspace/task/agent summary, and Resume workspace action.

## 0.19.6

### Patch Changes

- 658e106: Dispatch Fury review feedback only after its human decision is durably accepted. Recover interrupted feedback dispatch without duplicating commands, cancel superseded feedback before delivery, and clean up queued feedback on existing task targets when a run terminates. Mark unfinished steps cancelled when a sibling failure ends the run.
- a32419f: Make unread agent responses easier to spot with bold task titles and agent tab labels. Keep ready dots solid green for both read and unread responses, preserving the working animation and row layout.

## 0.19.5

### Patch Changes

- de35bc7: Select the next workspace after removal, falling back to the previous workspace when removing the last one.

## 0.19.4

### Patch Changes

- e06d3d7: Refine the Panel polish experimental splash with a workspace tagline, live workspace/task and agent activity summaries, and a Resume workspace action for existing work. Keep the normal splash unchanged when the preview is off.

## 0.19.3

### Patch Changes

- 36bcece: Refresh the npm README demo preview and link to the current task-to-merge walkthrough.

## 0.19.2

### Patch Changes

- 6aac082: Flush buffered stdout and stderr before exiting so large piped JSON results and errors remain complete and parseable.
- 6aac082: Prevent Fury child startup from timing out while waiting for the orchestration supervisor to acknowledge its own work. Supervisor wake requests now acknowledge scheduling without waiting for reconciliation, with asynchronous failures recorded in the error log.
  
  Keep Fury scheduling and child-task cleanup in the workspace daemon so agent completions do not inherit worker Git sandbox restrictions. Preserve read-only run/review inspection after preview disablement, pause new agent steps while disabled, and recover pending work and cleanup across daemon restarts. Surface retryable cleanup failures and supervisor notification failures, track initial child prompt failures, and include review resubmission instructions in feedback.
  
  Allow sandboxed workers to submit durable work through a fresh, protocol-compatible supervisor heartbeat when socket access is denied. Disable embedded Codex startup update checks and reject known startup dialogs before prompt delivery. Preserve existing review history across checkpoint recovery and reject expired approvals and completions.
- fa9c96f: Consolidate current version and update availability into one top-right label in the main shell, including zoomed views, and splash/pause screens. Remove the bottom-right splash/pause version label and hide update notices for ignored versions.

## 0.19.1

### Patch Changes

- 5f8ad5b: Accept and preserve boolean preview flags written by newer Craig versions so long-running daemons can keep orchestrating tasks after future CLI upgrades.

## 0.19.0

### Minor Changes

- 1c435a6: Distinguish unread agent output with solid green activity dots and viewed output with hollow green dots. Mark output read when viewing its agent pane, preserve unread output in other agent tabs, and remember read state across restarts.

## 0.18.0

### Minor Changes

- 03e6e76: Add a launch-time Craig update chooser with exact npm installation, per-version ignore state, release-note guidance, and new Feature Preview markers.

## 0.17.6

### Patch Changes

- eee8c5f: Add an opt-in Panel polish feature preview with framed panes, a compact workspace sidebar, integrated tabs, and more room for the agent session. Focused panels have blue outlines, with their selected title or tab shown in green. Selected tabs turn blue when focus moves away, matching the normal UI. Agent and terminal outlines turn green while engaged for input. Sidebar padding and indentation are compact to keep more of each task name visible. The splash, pause, and options screens use a matching single outline with a green selected menu item. Enable it in Options > Feature Previews; it is off by default.

## 0.17.5

### Patch Changes

- b47049f: Allow TUI workspace removal to archive workspaces with closed task history, preserving records for restoration. Identify non-closed task ids and statuses when they block removal.

## 0.17.4

### Patch Changes

- bd433c8: Resolve new task destinations from the visible sidebar row, freeze the workspace when the prompt opens, and show its name before submission.

## 0.17.3

### Patch Changes

- 336ba1c: Preserve embedded terminal hyperlink targets so labeled agent links such as Open preview can be opened with the terminal's native hyperlink gesture.
- 336ba1c: Preserve Codex inline transcript lines when it scrolls the region above its composer, and apply embedded Codex launch flags when creating tasks through the daemon.

## 0.17.2

### Patch Changes

- 571d219: Launch embedded Codex agents without the alternate screen or shared daemon so terminal history remains scrollable and Codex does not prompt to restart a global background server with conflicting feature settings.

## 0.17.1

### Patch Changes

- 1f0a83e: Refresh development and site dependencies to address newly disclosed vulnerabilities.

## 0.17.0

### Minor Changes

- dc15b91: Add `craig task repo add` to provision newly discovered repositories as targets of existing project tasks, and clarify that `craig link add` creates contextual linkage only.

## 0.16.1

### Patch Changes

- d6681cf: Keep project task pull requests aligned with their repository target branches during heartbeat refreshes and expose previous PR history in multi-repo task reviews.

## 0.16.0

### Minor Changes

- a79b66d: Add `craig task rename <name>` so users and agents can rename the current task without changing its ID, worktree, or original prompt. Later task commits use the renamed title.

## 0.15.8

### Patch Changes

- 917254c: Refresh development and site dependencies to patched releases.

## 0.15.7

### Patch Changes

- 2b072ed: Show only repositories with local changes or pull requests in multi-repository task Review panels.

## 0.15.6

### Patch Changes

- 745a7b9: Return scrolled-back agent conversations to the prompt when typing begins.

## 0.15.5

### Patch Changes

- 619e87b: Add an experimental `craig file open <path>` command that lets agents display any readable file in the active Craig TUI.

## 0.15.4

### Patch Changes

- cb22a89: Keep archived tasks out of the TUI when daemon task refreshes arrive after closing them.

## 0.15.3

### Patch Changes

- 291fa16: Add the Pi coding agent as an experimental runner gated by the workspace-local `piRunner` feature preview.

## 0.15.2

### Patch Changes

- 8947799: Constrain vulnerable transitive dependencies to patched releases.

## 0.15.1

### Patch Changes

- b0a4de2: Refresh the npm README and launch documentation.

## 0.15.0

### Minor Changes

- 776a11e: Enable agent activity indicators by default and retire their feature preview toggle while continuing to accept the old workspace config key as a no-op.

## 0.14.1

### Patch Changes

- 3e13575: Harden preview child-agent startup by durably dispatching initial prompts after runner readiness, surfacing orchestration wake failures, serializing supervisor startup, and allowing explicitly linked repositories to remain owned by a project parent workspace.

## 0.14.0

### Minor Changes

- 452c559: Remove the legacy tmux execution substrate and the obsolete `task attach` and `task focus` commands. CLI-created tasks now launch directly into their durable Craig PTY daemon agent tab, matching TUI and delegated task behavior without requiring tmux to be installed. Connected TUIs also refresh automatically when another process creates, updates, or closes a task.

### Patch Changes

- 4ffa373: Let delegated and Fury child tasks inherit project scope, keep repo-specific children inside project workspaces, preserve root nesting in the sidebar, and launch newly created TUI agents with their delegation capability.

## 0.13.5

### Patch Changes

- fdf504c: Send dispatched prompts and their submit keys as separate terminal input events, and launch delegated children in the same daemon-owned agent session that the TUI later opens.

## 0.13.4

### Patch Changes

- a29a9c6: Preserve live agent PTYs across compatible Craig upgrades and replace the error-only log with structured leveled daemon and session logs.
- a29a9c6: Keep a task's activity indicator working while any of its agent tabs is active.

## 0.13.3

### Patch Changes

- 30af53f: Add preview-gated Fury planning and restart-safe fixed-DAG execution with immutable human-approved plans, direct-child task orchestration, explicit completion, and durable review checkpoints. Keep preview capability state readable by stable Craig, require explicit workspace selection for agent-launched TUIs, and refuse to replace incompatible live daemons.

## 0.13.2

### Patch Changes

- 8cf30e1: Add preview-gated validation and side-effect-free planning for strict, versioned swarm YAML DAGs.

## 0.13.1

### Patch Changes

- 00dee31: Add preview-gated, capability-scoped child task creation, lineage inspection, idempotent task-tree cancellation, and a one-level descendant hierarchy in the TUI sidebar.

## 0.13.0

### Minor Changes

- 709b9f9: Make incremental regional center-pane rendering permanent and remove its feature preview toggle, legacy daemon snapshot mode, and full-repaint path.

## 0.12.5

### Patch Changes

- 3fa48b2: Refresh pull request state sooner after task commits, checks, PR unlinking, and agent completion events while retaining interval polling as a fallback.

## 0.12.4

### Patch Changes

- 6932d56: Keep pull request discovery and check synchronization running in the workspace daemon while the TUI is detached, and surface operational GitHub failures for retry and diagnostics.

## 0.12.3

### Patch Changes

- e94dd9a: Keep discovering pull requests for active tasks after an earlier pull request merges.

## 0.12.2

### Patch Changes

- 205fadb: Allow live agent sessions to receive follow-up prompt dispatches after an earlier pull request has merged.

## 0.12.1

### Patch Changes

- d70e941: Add preview-gated durable prompt dispatch with target-specific delivery and command inspection, waiting, and cancellation.

## 0.12.0

### Minor Changes

- be7d75e: Add a previewed durable event journal with resumable event listing and JSONL watching for task, pull request, and agent state transitions.

## 0.11.0

### Minor Changes

- 605a0d0: Add machine-readable agent list, status, and task wait commands backed by the same runtime-state contract as the TUI activity indicators.

## 0.10.1

### Patch Changes

- 7ef4c75: Keep heartbeat-driven GitHub polling responsive by updating only the tasks that were polled instead of reloading and reinspecting the full workspace.

## 0.10.0

### Minor Changes

- b33492e: Add explicit task PR show, discover, link, refresh, and unlink commands with deterministic JSON output, repository and branch verification, project-target selection, preserved PR history, and concurrency-safe persistence.

## 0.9.0

### Minor Changes

- cc99295: Add deterministic workspace, task, and agent-tab context resolution with stable JSON command envelopes, error codes, exit statuses, and non-interactive behavior.

## 0.8.7

### Patch Changes

- 56c4c06: Adapt GitHub polling frequency to task and check state, and pause polling across heartbeat ticks after rate limits.
- 93f11c4: Speed up task creation by avoiding a duplicate runner launch and a full workspace model reload before opening the new agent session.
- bc13c7e: Reduce task navigation repainting by updating the task list and center pane independently while the inspector refreshes.

## 0.8.6

### Patch Changes

- 103eb89: Make the working agent activity dot breathe with a smoother, faster brightness pulse.
- 39e19ac: Point documentation links directly at their canonical trailing-slash URLs.

## 0.8.5

### Patch Changes

- efc63ba: Add an opt-in Agent activity indicators preview with animated agent-tab dots and task-level rollups for background work, completed work, idle sessions, and errors.

## 0.8.4

### Patch Changes

- 7be307a: Refresh transitive dependencies to resolve known security vulnerabilities.

## 0.8.3

### Patch Changes

- 5e3bf17: Centralize recurring background work behind a heartbeat scheduler and migrate pull request polling to it.

## 0.8.2

### Patch Changes

- 0fe3667: Reduce incremental center-pane latency and repaint only terminal rows that changed.

## 0.8.1

### Patch Changes

- 4428ee8: Repaint only changed center-pane rows during terminal output when the incremental center pane preview is enabled.

## 0.8.0

### Minor Changes

- 97cb0fb: Combine local changes with pull request information in the Review inspector and remove the separate Changes tab.

### Patch Changes

- 538accd: Add workspace-local Feature Previews and make incremental center-pane terminal updates an opt-in experimental setting.

## 0.7.12

### Patch Changes

- 09eb523: Move command result types into domain layer, deduplicate getLeftItemIds, and extract key reducer from state.ts into input/reducer.ts
- ba87739: Point the published package homepage and documentation links at craig-cli.com.

## 0.7.11

### Patch Changes

- 2c4052b: Reduce terminal repaint work while navigating the TUI.

## 0.7.10

### Patch Changes

- acbf00c: Improve TUI responsiveness while switching tasks and processing terminal output.

## 0.7.9

### Patch Changes

- 9d8b6bf: Fix new task creation so the agent PTY starts against the freshly created task model instead of falling back to an empty shell.

  Fix PR polling and refresh so a follow-up PR opened from the current worktree branch becomes the visible active PR while older merged or closed PRs remain available as previous PR history.

## 0.7.8

### Patch Changes

- 0e5048a: Fix terminal agent bar input and left-pane navigation behavior.

## 0.7.7

### Patch Changes

- 27a9ada: fix: restore search in workspace browser and inspection files panel

## 0.7.6

### Patch Changes

- 8331559: refactor: break up app.ts into focused modules and dissolve src/types/ directory

## 0.7.5

### Patch Changes

- cf202b0: Introduce task domain with colocated unit tests

## 0.7.4

### Patch Changes

- e4ec618: Introduce workspace domain with colocated unit tests

## 0.7.3

### Patch Changes

- ac64aef: Introduce config domain with colocated unit tests

## 0.7.2

### Patch Changes

- befc189: Correct the published README and site docs to match Craig's current TUI keybindings, read-only review panel, and agent-driven task workflow.

## 0.7.1

### Patch Changes

- 6497e9d: QoL improvements: focus flash hotkey, shift-guards for destructive keys, divider warp fix, directory styling, open PR hotkey, and polyrepo Enter bug fix

## 0.7.0

### Minor Changes

- ab6d94c: Add search to the TUI workspace browser and file inspector.

## 0.6.10

### Patch Changes

- 78a5f15: Keep the selected workspace browser entry visible in long directory lists and allow paging or wheel scrolling while choosing a workspace.

## 0.6.9

### Patch Changes

- 65d228b: Overhaul README with updated copy, tagline, and project links.

## 0.6.8

### Patch Changes

- 1af26a7: Overhaul README with updated copy, tagline, and project links.

## 0.6.7

### Patch Changes

- abc2f2a: Overhaul README with updated copy, tagline, and project links.

## 0.6.6

### Patch Changes

- a740375: Overhaul README with updated copy, tagline, and project links.

## 0.6.5

### Patch Changes

- 103b0a2: Declare all runtime dependencies in the published package instead of bundling some third-party packages into the CLI artifact.

## 0.6.4

### Patch Changes

- 68ceb22: Warm the restored selected PTY tab on shell boot when the daemon has no cached rows, so Craig renders the last selected agent or terminal instead of showing an extra attach prompt.

## 0.6.3

### Patch Changes

- 93783d1: Update package metadata and public documentation for Craig's MIT open-source release posture.

## 0.6.2

### Patch Changes

- 9dec550: Fix PTY session content not rendering after boot overlay dismiss

  The pre-hydrate fix from #81 fired `hydrateOpenPtyTabs()` as fire-and-forget at boot and then launched a _second_ concurrent call via `hydrateAndRenderOpenPtyTabs()` when the user pressed Enter. The two concurrent hydrations raced on the daemon socket, making the post-Enter re-render unreliable.

  Now the boot hydration promise is stored as `bootHydrationReady` and the Enter handler chains its re-render directly onto that promise — a single hydration, guaranteed re-render once it completes, no concurrent duplicate.

## 0.6.1

### Patch Changes

- 8aec68f: Fix the center panel tab rule width and render the terminal engaged indicator in green.

## 0.6.0

### Minor Changes

- 6b63bb8: Surface recoverable TUI errors as footer toasts and record them in a local Craig error log accessible from Options.

## 0.5.6

### Patch Changes

- 45803ac: Fix engaged tab underline to actually render in green

## 0.5.5

### Patch Changes

- 3332db4: Pre-hydrate PTY sessions at boot so agent content is visible on reopen without attaching

## 0.5.4

### Patch Changes

- 68d35a5: Use green underline on the active center panel tab to signal PTY engagement
- 945add2: Fix review panel PR badges so project rollups and merged child PR rows no longer show stale pending review state, and color approved review text green.

## 0.5.3

### Patch Changes

- a6425fe: Improve the review panel PR metadata display with draft and closed PR coloring, review-required blockers, recent comments, and deduped stale cancelled checks.

## 0.5.2

### Patch Changes

- c87c239: Prune stale PTY daemon sessions on startup to prevent forkpty exhaustion after crashes

## 0.5.1

### Patch Changes

- 1568ef8: Fix the in-app update check to compare against the published craig-cli package instead of an unrelated npm package, keep the selected PTY tab focused when attaching from the left task list, and reassert Craig's fullscreen terminal screen on resume/resize redraws.

## 0.5.0

### Minor Changes

- 8253158: Sequential PR support, bug fixes, and PTY engagement indicator.

  - Tasks now support multiple sequential PRs — when a PR is merged or closed, the poller and discovery logic automatically track the next open PR on the branch
  - Fixed `craig task show` corrupting project task PR state by querying the wrong repo
  - Fixed project tasks showing "not linked" in the CLI despite having per-target PRs
  - Fixed focused region not switching to the center panel when a new task creation attaches the PTY
  - Added `engaged ●` indicator in the center tab row when the terminal PTY is active
  - Footer brightens when the PTY is attached or a modal input is open to draw focus
  - Removed noisy `● live/idle` label from the top rail
  - Version number now displayed in the pause overlay

## 0.4.15

### Patch Changes

- 33ee994: Map Ghostty/Kitty Shift+Enter terminal input to a PTY line feed instead of forwarding the raw escape sequence.

## 0.4.14

### Patch Changes

- a13996a: Batch background pull request polling by GitHub repository and retry rate-limited batch requests with exponential backoff plus jitter.

## 0.4.13

### Patch Changes

- f502c32: Tighten review panel layout: collapse PR number and GitHub link to one line, split merge state and sync time onto separate lines, simplify branch display, and reduce whitespace in checks rows.

## 0.4.12

### Patch Changes

- e4cb800: Preserve closed task state when background pull request refreshes complete after a task is removed from the TUI.

## 0.4.11

### Patch Changes

- 7a3f5ac: Fix project workspace arrow-key navigation so the new project task row follows existing task rows.

## 0.4.10

### Patch Changes

- bfc7fc3: Generate an `AGENTS.md` guide in project task bundles so agents can identify the child repo worktrees and avoid running repo Git commands from the bundle root.

## 0.4.9

### Patch Changes

- 7327b64: Fix project workspace registration so discovered repos use their trunk/default branch instead of the currently checked-out feature branch, and prevent project task PTYs from accidentally resolving Git commands to a parent repo outside the task bundle.

## 0.4.8

### Patch Changes

- 55f4e5b: Fix project workspace PR check refreshes so target PR checks update through the manual refresh path and tracked target refresh failures are reported instead of being treated as missing PRs.

## 0.4.7

### Patch Changes

- 479d21b: Fix project workspace PR tracking so polyrepo task refresh and polling surface per-repo PR/check state in the task list and review header.

## 0.4.6

### Patch Changes

- 3f2d0c3: Avoid injecting OSC color query responses into embedded terminal sessions so interactive prompts such as `gh auth login` do not receive unexpected escape sequences as input.

## 0.4.5

### Patch Changes

- 25f5f16: Fix project task bundle creation for repositories whose default branch is not `main`, and fail cleanly instead of creating a manifest-only bundle when every repo target cannot be provisioned.

## 0.4.4

### Patch Changes

- e9fd244: Provision project task repo worktrees directly inside the task bundle root, beside `manifest.json`, so agents can immediately see checked-out project repos from the launch directory.

## 0.4.3

### Patch Changes

- 7ab23ca: Add `craig workspace remove <workspace-id>` for deleting archived workspace records once no task records reference them.

## 0.4.2

### Patch Changes

- 9170984: Fix terminal rendering so rich PTY output cannot shift Craig's frame down.

## 0.4.1

### Patch Changes

- e7f3bcc: Show PR lifecycle and CI check status icons on left nav task rows.

  Each task row in the left panel now displays a right-aligned badge with the PR state icon and check status icon when a PR exists. Icons reuse the same color coding as the right inspection panel. Text status labels (`running`, `merge_ready`, etc.) are removed from task rows in favour of the icons.

## 0.4.0

### Minor Changes

- 55e1e3d: Add project workspace support with multi-repo task provisioning and review panel.

  Project workspaces span multiple repos under a shared root directory. Craig discovers child repos automatically and provisions a worktree for each when a project task is created. The agent runs once with access to all worktrees through a shared bundle root.

  The TUI left panel shows project workspaces with a `▦` icon and a `Repos (N)` summary. The Review inspector panel displays per-repo PR and check state for project tasks.

  Also fixes a workspace resolution bug where a stale `selectedWorkspaceId` could cause the TUI to display the wrong workspace when navigating between tasks.

## 0.3.1

### Patch Changes

- 3620dfb: Fix alternate-runner agent tabs so creating and attaching a second runner tab opens the live PTY instead of showing the attach prompt.

## 0.3.0

### Minor Changes

- f59cffe: TUI polish: full-width context-aware footer and panel navigation fixes

  The command bar is now a full-width footer spanning all three panels, showing keybinding hints that update based on which panel and mode is active. The review panel's "sync PR" and "close task" actions moved into the footer. Arrow keys no longer cross panel boundaries (use Tab/Shift-Tab), and Tab from the inspector panel no longer drops into an invisible focus region.

## 0.2.1

### Patch Changes

- 0554da4: Add package license metadata and update the README around TUI-first usage.

## 0.2.0

### Minor Changes

- 7320da7: Ship Craig as a minified Node CLI package.
