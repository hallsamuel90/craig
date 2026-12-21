import { createRequire } from "node:module";
import type * as TerminalKitModule from "terminal-kit";
import { createPasteInput } from "./input/paste.js";
import { withUtf8InputBoundaries } from "./input/utf8.js";

import { randomUUID } from "node:crypto";
import { processAlive } from "../shell/runtime/discovery.js";
import { readUiState, writeUiState, getDefaultUiState } from "../state/ui-state-store.js";
import { configService } from "../domain/config/index.js";
import { taskService } from "../domain/task/index.js";
import { getCraigPaths } from "../state/craig-paths.js";
import { refreshPendingFuryPlans } from "./shell/fury-plans.js";
import { loadWorkspaceShellModel } from "./shell/loader.js";
import { resolvePtySessionSpec, getPtySize } from "./pty/session.js";
import { isAgentTabId, positionFrameRows } from "./input/keyboard.js";
import type { PtyRuntimeOptions, PtyViewInvalidation } from "./pty/runtime.js";
import { createDaemonPtyRuntime } from "./pty/daemon.js";
import {
  renderBootOverlayFrame,
  renderCraigUpdateOverlayFrame,
  renderHelpOverlayFrame,
  renderLogsOverlayFrame,
  renderMainShellPresentation,
  renderOptionsOverlayFrame,
  renderPauseOverlayFrame,
} from "./render.js";
import {
  buildOptionsMenuItems,
  buildPreviewSubmenuItems,
  buildRunnersSubmenuItems,
  getPreviewSubmenuMessage,
  getRunnersSubmenuMessage,
  type PreviewOptionsState,
  type RunnerOptionsState,
} from "./options.js";
import { installCraigUpdate } from "../shell/craig-update.js";
import { getCraigUpdateNotice, getInstallationChannel } from "../shell/installation-channel.js";
import { createInitialShellState, restoreShellState, INSPECTION_TAB_ID } from "./state.js";
import { buildSplashSummary } from "./splash.js";
import { getViewport } from "./layout.js";
import { buildShellData, type ShellData } from "./shell/data.js";
import type { MainShellPresentation, MainShellRegions, RenderedRegion } from "./render.js";
import { buildCenterPaneUpdate } from "./center-pane-render.js";
import { buildMainShellRegionUpdate, type MainShellRegionName } from "./main-shell-render.js";
import type { AppContext, AppState, TerminalRuntime, PtyRuntimePort, TerminalEventListener } from "./app-context.js";
import {
  buildActionContext,
  resolveTerminalViewTabId,
  syncShell,
  withTerminalView,
  restoreTerminalScreen,
  upsertTaskInModel,
  persistShellState,
} from "./shell/sync.js";
import { hydrateOpenPtyTabs, syncInputCapture } from "./pty/manager.js";
import { pollPullRequests } from "./workspace/pr-polling.js";
import { GitHubPollCoordinator, type GitHubPollView } from "../shell/github-poll-coordinator.js";
import { onKey, onUnknown, onMouse, onPaste } from "./input/dispatch.js";
import { Heartbeat } from "../shell/heartbeat.js";
import { readExternalFile } from "./shell/task-local-inspection.js";
import { logBackgroundError } from "./actions/index.js";
import {
  acknowledgeAgentActivity,
  AGENT_ACTIVITY_ANIMATION_FRAMES,
  AGENT_ACTIVITY_ANIMATION_INTERVAL_MS,
  getAgentTabActivity,
  hasWorkingAgentActivity,
  type AgentActivityState,
  type PtyActivitySnapshot,
} from "./agent-activity.js";

export type { TerminalRuntime, PtyRuntimePort, TerminalEventListener };

export interface TerminalAppOptions {
  uiStateFile?: string;
  workspaceRoot?: string;
  terminal?: TerminalRuntime;
  ptyRuntime?: PtyRuntimePort;
  checkForUpdate?: typeof configService.version.checkForUpdate;
  installUpdate?: typeof installCraigUpdate;
}

const require = createRequire(import.meta.url);
const terminalKit = require("terminal-kit") as typeof TerminalKitModule;
const terminal = terminalKit.terminal as typeof terminalKit.terminal & { onStdin: ReturnType<typeof withUtf8InputBoundaries> };

function getRunnerOptionsState(state: Extract<AppState, { mode: "overlay" }>): RunnerOptionsState {
  return state.runnerOptions ?? { menuIndex: state.menuIndex, message: state.optionsMessage };
}

function getPreviewOptionsState(state: Extract<AppState, { mode: "overlay" }>): PreviewOptionsState {
  return state.previewOptions ?? { menuIndex: state.menuIndex, message: state.optionsMessage };
}

function getPullRequestPollView(state: AppState): GitHubPollView {
  if (state.mode !== "main") {
    return { selectedTaskId: null, reviewVisible: false };
  }
  return {
    selectedTaskId: state.shell.selectedTaskId,
    reviewVisible: state.shell.inspectionMode === "review",
  };
}

function mergePtyInvalidations(
  current: PtyViewInvalidation | null,
  next: PtyViewInvalidation,
): PtyViewInvalidation {
  if (!current) {
    return next;
  }
  if (current.tabId !== next.tabId) {
    return { tabId: next.tabId, kind: "full" };
  }
  if (current.kind === "full" || next.kind === "full") {
    return { tabId: next.tabId, kind: "full" };
  }
  return {
    tabId: next.tabId,
    kind: "rows",
    rowIndices: [...new Set([...current.rowIndices, ...next.rowIndices])],
  };
}

export async function startTerminalApp(options: TerminalAppOptions = {}): Promise<number> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Craig terminal shell requires a TTY.");
  }

  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const paths = getCraigPaths(workspaceRoot);
  let config = await configService.load(paths);
  let enabledRunnerIds = configService.runners.getEnabled(config);
  let runtimeState = options.uiStateFile ? await readUiState({ uiStateFile: options.uiStateFile }) : null;
  let model = await loadWorkspaceShellModel(workspaceRoot, undefined, enabledRunnerIds);
  const initialShell = restoreShellState(createInitialShellState(runtimeState, config), model);
  model = await loadWorkspaceShellModel(workspaceRoot, initialShell, enabledRunnerIds);
  const modelRef = { current: model };
  let handlePtyUpdate: NonNullable<PtyRuntimeOptions["onUpdate"]> = () => undefined;
  // eslint-disable-next-line no-unused-vars
  let handlePtyLifecycle: (message: string | null) => void = () => undefined;
  let handlePtyActivity: NonNullable<PtyRuntimeOptions["onActivity"]> = () => undefined;
  let handlePtyActivityRemoved: NonNullable<PtyRuntimeOptions["onActivityRemoved"]> = () => undefined;
  const ptyOptions: PtyRuntimeOptions = {
    workspaceRoot,
    onUpdate: (invalidation) => handlePtyUpdate(invalidation),
    onActivity: (snapshot) => handlePtyActivity(snapshot),
    onActivityRemoved: (tabId) => handlePtyActivityRemoved(tabId),
    resolveSessionSpec: (_taskId, tabId) => resolvePtySessionSpec(modelRef.current, tabId, workspaceRoot),
  };
  if (!options.ptyRuntime && options.uiStateFile) {
    const previous = runtimeState?.runtimeViewClient;
    const viewClient = previous && (previous.ownerPid === process.pid || !processAlive(previous.ownerPid))
      ? { ...previous, ownerPid: process.pid }
      : { clientId: randomUUID(), proof: randomUUID(), ownerPid: process.pid };
    runtimeState = { ...(runtimeState ?? getDefaultUiState()), runtimeViewClient: viewClient };
    await writeUiState({ uiStateFile: options.uiStateFile }, runtimeState);
  }
  const initialPtyRuntime: PtyRuntimePort =
    options.ptyRuntime ??
    (await createDaemonPtyRuntime({
      ...ptyOptions,
      paths,
      activityEnabled: true,
      onLifecycle: (message) => handlePtyLifecycle(message),
      ...(runtimeState?.runtimeViewClient ? { viewClient: runtimeState.runtimeViewClient } : {}),
    }));

  return new Promise<number>((resolve) => {
    const activeTerminal = options.terminal ?? terminal;
    let lastRenderedFrame: string | null = null;
    let lastRenderedCenter: RenderedRegion | null = null;
    let lastRenderedRegions: MainShellRegions | null = null;
    let lastShellData: ShellData | null = null;
    let pendingPtyInvalidation: PtyViewInvalidation | null = null;
    let agentActivityAnimationFrame = 0;
    let hadWorkingAgentActivity = false;
    let bootActivityKnown = false;
    let appClosed = false;
    const renderedAgentActivityByTabId = new Map<string, AgentActivityState>();
    const githubPollCoordinator = initialPtyRuntime.managesPullRequestSync
      ? null
      : new GitHubPollCoordinator({
          minimumIntervalMs: (config.github?.watchIntervalSeconds ?? 5) * 1_000,
        });
    let ctx!: AppContext;
    const heartbeat = new Heartbeat({
      resolutionMs: AGENT_ACTIVITY_ANIMATION_INTERVAL_MS,
      onError: (jobId, error) => logBackgroundError(`heartbeat job "${jobId}"`, error, buildActionContext(ctx)),
    });
    ctx = {
      furyYaml: new Map(),
      furyApprovalBusy: new Set(),
      state: {
        mode: "overlay",
        variant: "boot",
        menuIndex: 0,
        optionsMessage: null,
        shell: { ...restoreShellState(initialShell, model), ...("upgradePendingMessage" in initialPtyRuntime && initialPtyRuntime.upgradePendingMessage ? { actionMessage: String(initialPtyRuntime.upgradePendingMessage) } : {}) },
      },
      get model() {
        return modelRef.current;
      },
      set model(nextModel) {
        modelRef.current = nextModel;
      },
      config,
      enabledRunnerIds,
      creatingTask: false,
      suppressTerminalEnterOnAttach: false,
      lastTerminalKey: null,
      pendingScrollLines: 0,
      pendingInspectionScrollLines: 0,
      leftNavInspectionTimer: null,
      pendingLeftNavInspectionShell: null,
      pendingTerminalKeySequence: null,
      scrollRenderTimer: null,
      inspectionScrollRenderTimer: null,
      ptyRenderTimer: null,
      footerToastTimer: null,
      focusFlashUntil: null,
      focusFlashTimer: null,
      lastBackgroundPrPollError: null,
      versionText: `v${configService.version.getCurrent()}`,
      updateText: null,
      inspectionRefreshSequence: 0,
      pendingClear: true,
      inputCaptureMode: null,
      runtimeState,
      persistQueue: Promise.resolve(),
      taskMutationQueue: Promise.resolve(),
      bootHydrationReady: Promise.resolve(),
      paths,
      workspaceRoot,
      uiStateFile: options.uiStateFile,
      activeTerminal,
      ptyRuntime: initialPtyRuntime,
      resolve,
      render: () => undefined,
      renderTaskNavigation: () => false,
      exit: (code: number) => resolve(code),
      installUpdate: options.installUpdate ?? installCraigUpdate,
    };
    ctx.ptyRuntime.setActivityEnabled?.(true);

    const isWorkspaceSplash = () => ctx.state.mode === "overlay"
      && (ctx.state.variant === "boot" || ctx.state.variant === "pause");

    const originalInput = terminal.onStdin;
    const pasteInput = createPasteInput(originalInput, (text) => onPaste(ctx, text));
    let pasteTab: string | null = null;
    if (activeTerminal === terminal) {
      terminal.onStdin = withUtf8InputBoundaries((chunk) => {
        if (pasteTab) pasteInput.receive(chunk);
        else originalInput(chunk);
      });
    }
    const syncPaste = (force = false) => {
      if (activeTerminal !== terminal) return;
      const shell = ctx.state.mode === "main" ? ctx.state.shell : null;
      const tab = shell?.inputMode === "terminal" ? shell.selectedPtyTabId : null;
      // Older session hosts lack mode metadata. Existing agent tabs already
      // receive bracketed prompts through the runner submission protocol.
      const next = tab && (ctx.ptyRuntime.getViewState(tab).bracketedPaste ?? isAgentTabId(tab)) ? tab : null;
      if (next !== pasteTab) {
        pasteInput.reset();
        pasteTab = next;
      } else if (!force) return;
      activeTerminal.noFormat(next ? "\x1b[?2004h" : "\x1b[?2004l");
    };

    handlePtyLifecycle = (message) => {
      if (ctx.state.mode === "main" || ctx.state.mode === "overlay") ctx.state = { ...ctx.state, shell: { ...ctx.state.shell, actionMessage: message } };
      ctx.render();
    };
    handlePtyUpdate = (invalidation) => {
      if (ctx.state.mode !== "main") {
        return;
      }

      syncPaste();
      pendingPtyInvalidation = mergePtyInvalidations(pendingPtyInvalidation, invalidation);

      if (!ctx.ptyRenderTimer) {
        ctx.ptyRenderTimer = setTimeout(() => {
          ctx.ptyRenderTimer = null;
          const pendingInvalidation = pendingPtyInvalidation;
          pendingPtyInvalidation = null;
          if (ctx.state.mode === "main") {
            const shell = withTerminalView(ctx, ctx.state.shell);
            ctx.state = { mode: "main", shell };
            if (!lastShellData || !lastRenderedCenter) {
              ctx.render();
              return;
            }

            const viewport = getViewport(activeTerminal.width, activeTerminal.height);
            const nextShellData = { ...lastShellData, terminal: shell.terminal };
            const centerUpdate = buildCenterPaneUpdate(
              viewport,
              nextShellData,
              lastRenderedCenter,
              shell.centerZoomed,
              pendingInvalidation?.kind === "rows" ? pendingInvalidation.rowIndices : null,
              true,
            );
            if (!centerUpdate) {
              ctx.render();
              return;
            }

            if (centerUpdate.output.length > 0) {
              activeTerminal.noFormat(centerUpdate.output);
            }
            lastShellData = nextShellData;
            lastRenderedCenter = centerUpdate.region;
            if (lastRenderedRegions) {
              lastRenderedRegions = { ...lastRenderedRegions, center: centerUpdate.region };
            }
            lastRenderedFrame = null;
            activeTerminal.hideCursor(true);
          }
        }, 0);
      }
    };

    handlePtyActivity = (snapshot: PtyActivitySnapshot) => {
      if (isWorkspaceSplash()) {
        ctx.render();
        return;
      }
      const activity = getAgentTabActivity(snapshot.tabId, [snapshot], Date.now());
      if (
        ctx.state.mode === "main" &&
        isAgentTabId(snapshot.tabId) &&
        (renderedAgentActivityByTabId.get(snapshot.tabId) !== activity || activity === "ready")
      ) {
        // Reconnected or exited sessions can have new unread output while still ready.
        ctx.render();
      }
    };

    handlePtyActivityRemoved = (tabId: string) => {
      if (isWorkspaceSplash()) {
        ctx.render();
        return;
      }
      if (
        ctx.state.mode === "main" &&
        isAgentTabId(tabId) &&
        renderedAgentActivityByTabId.get(tabId) !== "idle"
      ) {
        ctx.render();
      }
    };

    let taskRefreshQueue = Promise.resolve();
    const handleTasksChanged = (taskIds: string[]) => {
      taskRefreshQueue = taskRefreshQueue.then(async () => {
        const tasks = await Promise.all(
          [...new Set(taskIds)].map((taskId) => taskService.getTask(ctx.paths, taskId)),
        );
        for (const task of tasks) upsertTaskInModel(ctx, task);
        if (ctx.state.mode === "main") {
          ctx.state = { mode: "main", shell: syncShell(ctx, ctx.state.shell) };
        } else {
          ctx.state = { ...ctx.state, shell: syncShell(ctx, ctx.state.shell) };
        }
        ctx.render();
      }).catch((error: unknown) =>
        logBackgroundError("daemon task-state refresh", error, buildActionContext(ctx))
      );
    };
    ctx.ptyRuntime.setTasksChangedHandler?.(handleTasksChanged);

    let fileOpenQueue = Promise.resolve();
    const handleOpenFile = (filePath: string) => {
      fileOpenQueue = fileOpenQueue.then(async () => {
        const shell = ctx.state.shell;
        const task = ctx.model.tasks.find((candidate) => candidate.id === shell.selectedTaskId) ?? null;
        const inspection = task && ctx.model.inspection?.taskId === task.id ? ctx.model.inspection : null;
        if (!task || !inspection) {
          throw new Error("Craig needs an active task before it can open a file from an agent session.");
        }

        const selectedFile = await readExternalFile(filePath);
        ctx.model = {
          ...ctx.model,
          inspection: {
            ...inspection,
            filePaths: [...new Set([...inspection.filePaths, filePath])],
            selectedFilePath: filePath,
            selectedFile,
            error: null,
          },
        };
        ctx.ptyRuntime.detach();
        const nextShell = syncShell(ctx, {
          ...shell,
          inputMode: "control",
          focusedRegion: "center",
          activeTab: INSPECTION_TAB_ID,
          inspectionMode: "files",
          openInspectionKind: "file",
          selectedFileTreePath: filePath,
          selectedFilePath: filePath,
          fileScrollOffset: 0,
          actionMessage: null,
        });
        ctx.state = { mode: "main", shell: nextShell };
        persistShellState(ctx, nextShell);
        ctx.render();
      }).catch((error: unknown) =>
        logBackgroundError("open file from agent", error, buildActionContext(ctx))
      );
    };
    ctx.ptyRuntime.setOpenFileHandler?.(handleOpenFile);

    let lastPanelGeometry: string | null = null;
    const buildMainPresentation = (
      renderState: Extract<AppState, { mode: "main" }>,
    ): { data: ShellData; presentation: MainShellPresentation } => {
      const viewport = getViewport(activeTerminal.width, activeTerminal.height);
      const geometry = `${viewport.width}:${viewport.height}:${renderState.shell.centerZoomed}`;
      if (lastPanelGeometry !== geometry) {
        lastPanelGeometry = geometry;
        ctx.ptyRuntime.resize(getPtySize(viewport, true, renderState.shell.centerZoomed));
        // Resizing must preserve shell identity for pending boot PTY warm-up.
        renderState.shell.terminal = withTerminalView(ctx, renderState.shell).terminal;
      }
      const snapshots = ctx.ptyRuntime.getActivitySnapshots?.() ?? [];
      const now = Date.now();
      const syncedShell = syncShell(ctx, renderState.shell);
      const acknowledgedShell = acknowledgeAgentActivity(syncedShell, ctx.model.tasks, snapshots, now);
      if (acknowledgedShell !== syncedShell) {
        // Preserve shell identity: pending PTY warm-up uses it to detect navigation.
        renderState.shell.readAgentActivityAt = acknowledgedShell.readAgentActivityAt;
        persistShellState(ctx, renderState.shell);
      }
      const mainShellData = buildShellData(
        acknowledgedShell,
        ctx.model,
        { snapshots, now, animationFrame: agentActivityAnimationFrame },
        ctx.furyYaml,
      );
      renderedAgentActivityByTabId.clear();
      for (const task of ctx.model.tasks) {
        for (const tab of task.ptyTabs) {
          if (tab.kind === "agent") {
            renderedAgentActivityByTabId.set(tab.id, getAgentTabActivity(tab.id, snapshots, now));
          }
        }
      }
      const mainPresentation = renderMainShellPresentation(viewport, mainShellData, {
        versionText: ctx.versionText,
        updateText: ctx.updateText,
        centerOnly: renderState.shell.centerZoomed,
        panelPolish: true,
        focusFlashActive: ctx.focusFlashUntil !== null && Date.now() < ctx.focusFlashUntil,
      });
      return { data: mainShellData, presentation: mainPresentation };
    };

    const writeMainRegions = (
      data: ShellData,
      presentation: MainShellPresentation,
      names: readonly MainShellRegionName[],
      completeFrame: boolean,
    ): boolean => {
      if (!lastRenderedRegions) {
        return false;
      }
      const update = buildMainShellRegionUpdate(lastRenderedRegions, presentation.regions, names);
      if (!update) {
        return false;
      }
      if (update.output.length > 0) {
        activeTerminal.noFormat(update.output);
      }
      lastShellData = data;
      lastRenderedRegions = update.regions;
      lastRenderedCenter = update.regions.center;
      lastRenderedFrame = completeFrame ? presentation.frame : null;
      activeTerminal.hideCursor(true);
      return true;
    };

    ctx.renderTaskNavigation = () => {
      if (
        ctx.state.mode !== "main" ||
        ctx.pendingClear
      ) {
        return false;
      }
      syncInputCapture(ctx);
      syncPaste();
      ctx.ptyRuntime.setPullRequestPollView?.(getPullRequestPollView(ctx.state));
      ctx.ptyRuntime.setViewedTab?.(resolveTerminalViewTabId(ctx, ctx.state.shell));
      const { data, presentation } = buildMainPresentation(ctx.state);
      return writeMainRegions(data, presentation, ["rail", "left", "center", "footer"], false);
    };

    ctx.render = () => {
      syncInputCapture(ctx);
      syncPaste();
      const renderState = ctx.state;
      ctx.ptyRuntime.setPullRequestPollView?.(getPullRequestPollView(renderState));
      ctx.ptyRuntime.setViewedTab?.(
        renderState.mode === "main" ? resolveTerminalViewTabId(ctx, renderState.shell) : null,
      );
      const viewport = getViewport(activeTerminal.width, activeTerminal.height);
      let frame: string;
      let mainPresentation: MainShellPresentation | null = null;

      if (renderState.mode === "main") {
        const rendered = buildMainPresentation(renderState);
        mainPresentation = rendered.presentation;
        frame = mainPresentation.frame;
        if (
          !ctx.pendingClear &&
          writeMainRegions(
            rendered.data,
            mainPresentation,
            ["rail", "left", "center", "right", "footer"],
            true,
          )
        ) {
          return;
        }
        lastShellData = rendered.data;
        lastRenderedCenter = mainPresentation.center;
      } else {
        frame = renderState.variant === "boot" || renderState.variant === "pause"
          ? (renderState.variant === "boot" ? renderBootOverlayFrame : renderPauseOverlayFrame)(viewport, {
              splashSummary: buildSplashSummary(ctx.model, ctx.ptyRuntime.getActivitySnapshots?.() ?? [], Date.now(), bootActivityKnown && ctx.ptyRuntime.getActivitySnapshots !== undefined),
              panelPolish: true,
              menuIndex: renderState.menuIndex,
              optionsMessage: renderState.optionsMessage,
              versionText: ctx.versionText,
              updateText: ctx.updateText,
            })
          : renderState.variant === "options"
            ? renderOptionsOverlayFrame(viewport, {
                panelPolish: true,
                menuIndex: renderState.menuIndex,
                optionsMenuItems: buildOptionsMenuItems(ctx.runtimeState?.seenPreviewIds),
              })
            : renderState.variant === "runners"
              ? renderOptionsOverlayFrame(viewport, {
                  panelPolish: true,
                  menuIndex: getRunnerOptionsState(renderState).menuIndex,
                  optionsMenuItems: buildRunnersSubmenuItems(ctx.config, getRunnerOptionsState(renderState)),
                  optionsMessage: getRunnersSubmenuMessage(getRunnerOptionsState(renderState)),
                  optionsSubtitle: "Runners",
                })
              : renderState.variant === "previews"
                ? renderOptionsOverlayFrame(viewport, {
                    panelPolish: true,
                    menuIndex: getPreviewOptionsState(renderState).menuIndex,
                    optionsMenuItems: buildPreviewSubmenuItems(ctx.config, ctx.runtimeState?.seenPreviewIds),
                    optionsMessage: getPreviewSubmenuMessage(getPreviewOptionsState(renderState)),
                    optionsSubtitle: "Feature Previews - Experimental",
                  })
                : renderState.variant === "update" && renderState.update
                  ? renderCraigUpdateOverlayFrame(viewport, renderState.update, {
                      menuIndex: renderState.menuIndex,
                    })
                  : renderState.variant === "logs"
                    ? renderLogsOverlayFrame(viewport, {
                        logPath: renderState.log?.path ?? paths.logFile,
                        logLines: renderState.log?.lines ?? [],
                      })
                    : renderHelpOverlayFrame(viewport);
        lastShellData = null;
        lastRenderedCenter = null;
        lastRenderedRegions = null;
      }

      if (ctx.pendingClear) {
        activeTerminal.moveTo(1, 1);
        activeTerminal.eraseDisplayBelow();
        ctx.pendingClear = false;
        lastRenderedFrame = null;
      }
      activeTerminal.noFormat(positionFrameRows(frame, lastRenderedFrame));
      lastRenderedFrame = frame;
      lastRenderedRegions = mainPresentation?.regions ?? null;
      activeTerminal.hideCursor(true);
    };

    const boundOnKey = (name: unknown) => onKey(ctx, name);
    const boundOnUnknown = (input: unknown) => onUnknown(ctx, input);
    const boundOnMouse = (name: unknown) => onMouse(ctx, name);

    const cleanup = () => {
      appClosed = true;
      process.stdout.off("resize", handleResize);
      process.off("SIGCONT", handleResume);
      activeTerminal.removeListener("key", boundOnKey);
      activeTerminal.removeListener("unknown", boundOnUnknown);
      activeTerminal.removeListener("mouse", boundOnMouse);
      if (ctx.scrollRenderTimer) { clearTimeout(ctx.scrollRenderTimer); ctx.scrollRenderTimer = null; }
      if (ctx.inspectionScrollRenderTimer) { clearTimeout(ctx.inspectionScrollRenderTimer); ctx.inspectionScrollRenderTimer = null; }
      if (ctx.leftNavInspectionTimer) { clearTimeout(ctx.leftNavInspectionTimer); ctx.leftNavInspectionTimer = null; }
      if (ctx.pendingTerminalKeySequence) { clearTimeout(ctx.pendingTerminalKeySequence.timer); ctx.pendingTerminalKeySequence = null; }
      if (ctx.ptyRenderTimer) { clearTimeout(ctx.ptyRenderTimer); ctx.ptyRenderTimer = null; }
      if (ctx.footerToastTimer) { clearTimeout(ctx.footerToastTimer); ctx.footerToastTimer = null; }
      if (ctx.focusFlashTimer) { clearTimeout(ctx.focusFlashTimer); ctx.focusFlashTimer = null; }
      heartbeat.stop();
      ctx.ptyRuntime.disposeAll();
      activeTerminal.grabInput(false);
      if (activeTerminal === terminal) {
        pasteInput.reset();
        terminal.onStdin = originalInput;
        activeTerminal.noFormat("\x1b[?2004l");
      }
      activeTerminal.hideCursor(false);
      activeTerminal.fullscreen(false);
    };

    ctx.exit = (code: number) => {
      cleanup();
      resolve(code);
    };

    const handleResize = () => {
      restoreTerminalScreen(ctx);
      if (ctx.state.mode === "main" && ctx.state.shell.inputMode === "terminal") {
        ctx.ptyRuntime.resize(getPtySize(getViewport(activeTerminal.width, activeTerminal.height), true, ctx.state.shell.centerZoomed));
        ctx.state = { mode: "main", shell: withTerminalView(ctx, ctx.state.shell) };
      }
      ctx.render();
    };

    const handleResume = () => {
      restoreTerminalScreen(ctx);
      syncPaste(true);
      if (ctx.state.mode === "main" && ctx.state.shell.inputMode === "terminal") {
        ctx.ptyRuntime.resize(getPtySize(getViewport(activeTerminal.width, activeTerminal.height), true, ctx.state.shell.centerZoomed));
        ctx.state = { mode: "main", shell: withTerminalView(ctx, ctx.state.shell) };
      }
      ctx.render();
    };

    process.stdout.on("resize", handleResize);
    process.on("SIGCONT", handleResume);
    activeTerminal.grabInput(true);
    ctx.inputCaptureMode = "control";
    activeTerminal.hideCursor(true);
    activeTerminal.fullscreen(true);
    activeTerminal.on("key", boundOnKey);
    activeTerminal.on("unknown", boundOnUnknown);
    activeTerminal.on("mouse", boundOnMouse);
    if (githubPollCoordinator) {
      heartbeat.register({
        id: "github.pull-requests",
        intervalMs: 1_000,
        run: (signal) => pollPullRequests(ctx, githubPollCoordinator, signal),
      });
    }
    heartbeat.register({
      id: "agent.activity-indicators",
      intervalMs: AGENT_ACTIVITY_ANIMATION_INTERVAL_MS,
      run: () => {
        const now = Date.now();
        const working = hasWorkingAgentActivity(
          ctx.model.tasks,
          ctx.ptyRuntime.getActivitySnapshots?.() ?? [],
          now,
        );
        if (working || hadWorkingAgentActivity) {
          agentActivityAnimationFrame = (agentActivityAnimationFrame + 1) % AGENT_ACTIVITY_ANIMATION_FRAMES;
          if (ctx.state.mode === "main" || isWorkspaceSplash()) {
            ctx.render();
          }
        }
        hadWorkingAgentActivity = working;
      },
    });
    heartbeat.register({ id: "fury.pending-plans", intervalMs: 1_000, run: (signal) => refreshPendingFuryPlans(ctx, signal) });
    heartbeat.start();
    void (options.checkForUpdate ?? configService.version.checkForUpdate)().then((result) => {
      if (result.updateAvailable && result.latest) {
        if (ctx.runtimeState?.ignoredUpdateVersion === result.latest) {
          return;
        }
        ctx.updateText = getCraigUpdateNotice(result.latest, getInstallationChannel());
        if (
          getInstallationChannel() === "npm" && ctx.state.mode === "overlay" &&
          ctx.state.variant === "boot"
        ) {
          ctx.state = {
            mode: "overlay",
            variant: "update",
            menuIndex: 0,
            optionsMessage: null,
            shell: ctx.state.shell,
            update: {
              current: result.current,
              latest: result.latest,
              phase: "ready",
            },
          };
          ctx.pendingClear = true;
        }
        ctx.render();
      }
    });
    ctx.bootHydrationReady = hydrateOpenPtyTabs(ctx)
      .then(() => { bootActivityKnown = true; })
      .catch(() => undefined)
      .finally(() => {
        if (!appClosed && isWorkspaceSplash()) ctx.render();
      });
    ctx.render();
  });
}
