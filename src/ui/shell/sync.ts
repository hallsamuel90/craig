import { taskFuryPlans, inspectedFury, furyInspectionRows, isFurySelectable, priorInspectedRevision, furyDocumentLines, savedFuryFileContent } from "./fury-inspection.js";
import { withRuntimeMutation } from "../../shell/runtime/mutation.js";
import type { TaskCreationOptions } from "../../domain/task/index.js";
import { createRootTaskAndSession } from "../../shell/delegation.js";
import { writeUiState } from "../../state/ui-state-store.js";
import type { CraigUiRuntime } from "../../state/ui-runtime.js";
import { errorService } from "../../domain/error/index.js";
import { taskService } from "../../domain/task/index.js";
import { workspaceService } from "../../domain/workspace/index.js";
import { reloadSelectedContent } from "./task-local-inspection.js";
import { loadWorkspaceShellModel, resolveShellState, resolveSelectedTaskForInspection, getLeftItemIds } from "./loader.js";
import { getViewport, SHELL_LAYOUT } from "../layout.js";
import { getActiveProjectReviewTargets, getReviewInspectionRowCount, getVisibleFileTreeRows } from "./data.js";
import type { TaskRecord } from "../../domain/task/index.js";
import { toPersistedUiState, updateTerminalViewState, buildCenterTabIds, type ControlShellState, type FooterToast } from "../state.js";
import { scrollInspectionContent } from "../input/reducer.js";
import type { ActionContext } from "../actions/index.js";
import { persistPtyTabSelection } from "../actions/index.js";
import type { AppContext } from "../app-context.js";

const LEFT_NAV_INSPECTION_DEBOUNCE_MS = 250;

export function getSelectedTask(tasks: TaskRecord[], shell: ControlShellState): TaskRecord | null {
  return tasks.find((task) => task.id === shell.selectedTaskId) ?? null;
}

export function withTerminalView(ctx: AppContext, shell: ControlShellState): ControlShellState {
  return updateTerminalViewState(shell, ctx.ptyRuntime.getViewState(resolveTerminalViewTabId(ctx, shell)));
}

export function resolveTerminalViewTabId(ctx: AppContext, shell: ControlShellState): string | null {
  if (shell.activeTab === "inspection" && shell.openInspectionKind === "fury") return null;
  const selectedTask = getSelectedTask(ctx.model.tasks, shell);
  if (!selectedTask) {
    return shell.selectedPtyTabId;
  }

  if (selectedTask.ptyTabs.some((tab) => tab.id === shell.activeTab)) {
    return shell.activeTab;
  }

  if (shell.activeTab === "agent" || shell.activeTab === "terminal") {
    return selectedTask.ptyTabs.find((tab) => tab.kind === shell.activeTab)?.id ?? shell.selectedPtyTabId;
  }

  return shell.selectedPtyTabId;
}

export function syncShell(ctx: AppContext, shell: ControlShellState): ControlShellState {
  return withTerminalView(ctx, resolveShellState(shell, ctx.model));
}

export function setFooterToast(ctx: AppContext, shell: ControlShellState, footerToast: FooterToast | null): ControlShellState {
  if (ctx.footerToastTimer) {
    clearTimeout(ctx.footerToastTimer);
    ctx.footerToastTimer = null;
  }
  if (!footerToast) {
    return { ...shell, footerToast: null };
  }

  ctx.footerToastTimer = setTimeout(() => {
    ctx.footerToastTimer = null;
    if (ctx.state.mode !== "main" || ctx.state.shell.footerToast !== footerToast) {
      return;
    }
    ctx.state = { mode: "main", shell: syncShell(ctx, { ...ctx.state.shell, footerToast: null }) };
    ctx.render();
  }, 600);

  return { ...shell, footerToast };
}

export function setSuccessToast(ctx: AppContext, shell: ControlShellState, message: string | null): ControlShellState {
  return setFooterToast(ctx, shell, message ? { tone: "success", message } : null);
}

export function applyErrorToast(ctx: AppContext, shell: ControlShellState, message: string): ControlShellState {
  return setFooterToast(ctx, shell, { tone: "error", message });
}

export function reportRecoverableError(ctx: AppContext, context: string, error: unknown, fallbackMessage: string): string {
  const message = error instanceof Error ? error.message : fallbackMessage;
  const details = error instanceof Error ? error.stack ?? error.message : String(error);
  void errorService.appendErrorLogBestEffort(ctx.paths, { context, message, details });
  return message;
}

export function persistShellState(ctx: AppContext, shell: ControlShellState): void {
  if (!ctx.uiStateFile) {
    return;
  }

  ctx.runtimeState = toPersistedUiState(ctx.runtimeState, shell);
  const nextRuntimeState = ctx.runtimeState;
  ctx.persistQueue = ctx.persistQueue.then(
    () => writeUiState({ uiStateFile: ctx.uiStateFile! }, nextRuntimeState),
    () => writeUiState({ uiStateFile: ctx.uiStateFile! }, nextRuntimeState),
  );
  void ctx.persistQueue.catch(() => undefined);
}

export function persistUiPreferences(
  ctx: AppContext,
  preferences: Pick<CraigUiRuntime, "ignoredUpdateVersion" | "seenPreviewIds">,
): void {
  if (!ctx.uiStateFile) {
    ctx.runtimeState = { ...toPersistedUiState(ctx.runtimeState, ctx.state.shell), ...preferences };
    return;
  }

  ctx.runtimeState = { ...toPersistedUiState(ctx.runtimeState, ctx.state.shell), ...preferences };
  const nextRuntimeState = ctx.runtimeState;
  ctx.persistQueue = ctx.persistQueue.then(
    () => writeUiState({ uiStateFile: ctx.uiStateFile! }, nextRuntimeState),
    () => writeUiState({ uiStateFile: ctx.uiStateFile! }, nextRuntimeState),
  );
  void ctx.persistQueue.catch(() => undefined);
}

export function queueTaskMutation<T>(ctx: AppContext, mutation: () => Promise<T>): Promise<T> {
  const run = () => ctx.ptyRuntime.supportsTaskCreateAdmission ? withRuntimeMutation(ctx.paths, mutation) : mutation();
  const next = ctx.taskMutationQueue.then(run, run);
  ctx.taskMutationQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export function buildActionContext(ctx: AppContext): ActionContext {
  return {
    paths: ctx.paths,
    config: ctx.config,
    taskService,
    workspaceService,
    ...(ctx.ptyRuntime.supportsTaskCreateAdmission ? { createRuntimeTask: (targetId: string, prompt: string, options: TaskCreationOptions) => createRootTaskAndSession(ctx.paths, targetId, prompt, options) } : {}),
    queueTaskMutation: (fn) => queueTaskMutation(ctx, fn),
  };
}

export function getShellKeyOptions(ctx: AppContext, shell: ControlShellState) {
  const selectedTask = getSelectedTask(ctx.model.tasks, shell);
  const inspection = ctx.model.inspection;
  const selectedInspection = inspection && inspection.taskId === selectedTask?.id ? inspection : null;
  const needsInspectionNavigation = shell.focusedRegion === "inspector" || shell.activeTab === "inspection";
  const fileTreeRows = needsInspectionNavigation
    ? getVisibleFileTreeRows(selectedInspection?.fileRows ?? [], shell.collapsedFileTreePaths)
    : [];
  const fury = taskFuryPlans(ctx.model, shell.selectedTaskId);
  const selectedFury = inspectedFury(ctx.model, shell);
  const pending = ctx.model.furyPendingPlans?.find(plan => ctx.model.tasks.some(task => task.id === plan.rootTaskId));
  return {
    leftItemIds: getLeftItemIds(ctx.model),
    ...(pending ? { firstPendingFury: { taskId: pending.rootTaskId, planId: pending.id } } : {}),
    furyPlanIds: [...fury].reverse().map(record => record.plan.id),
    furyRowIds: furyInspectionRows(fury, shell).map(row => row.id).filter(isFurySelectable),
    furyLineCount: selectedFury
      ? shell.furyInspection?.document === "yaml"
        ? savedFuryFileContent(selectedFury.plan, ctx.furyYaml.get(selectedFury.plan.definitionHash)).lines.length
        : furyDocumentLines(selectedFury, shell.furyInspection?.document ?? "diagram", priorInspectedRevision(fury, selectedFury)).length
      : 0,
    centerTabIds: buildCenterTabIds(selectedTask, shell),
    ptyTabIds: selectedTask?.ptyTabs.map((tab) => tab.id) ?? [],
    filePathIds: selectedInspection?.filePaths ?? [],
    fileTreeRowIds: fileTreeRows.map((row) => row.path),
    fileTreeFileIds: fileTreeRows.filter((row) => row.kind === "file").map((row) => row.path),
    fileTreeDirectoryIds: fileTreeRows.filter((row) => row.kind === "directory").map((row) => row.path),
    diffPathIds: selectedInspection?.diffPaths ?? [],
    diffPathRanges: [],
    fileLineCount: selectedInspection?.selectedFile.lines.length ?? 0,
    diffLineCount: selectedInspection?.selectedDiff.lines.length ?? 0,
    reviewRowCount: getReviewInspectionRowCount(shell, selectedTask, selectedInspection),
    pageRows: Math.max(5, getViewport(ctx.activeTerminal.width, ctx.activeTerminal.height).height - SHELL_LAYOUT.topRailHeight - 9),
    enabledRunnerIds: ctx.enabledRunnerIds,
    projectTargetIds: getActiveProjectReviewTargets(selectedTask, selectedInspection).map((target) => target.repoId),
  };
}

export async function persistTaskPtySelection(ctx: AppContext, shell: ControlShellState): Promise<void> {
  await persistPtyTabSelection(shell, buildActionContext(ctx));
}

export async function reloadModel(ctx: AppContext): Promise<void> {
  ctx.model = await loadWorkspaceShellModel(ctx.workspaceRoot, ctx.state.shell, ctx.enabledRunnerIds);
  if (ctx.state.mode === "main") {
    ctx.state = { mode: "main", shell: syncShell(ctx, ctx.state.shell) };
  } else {
    ctx.state = { ...ctx.state, shell: syncShell(ctx, ctx.state.shell) };
  }
}

export function upsertTaskInModel(ctx: AppContext, task: TaskRecord): void {
  ctx.model = {
    ...ctx.model,
    tasks: [
      ...ctx.model.tasks.filter((entry) => entry.id !== task.id),
      ...(task.status === "closed" ? [] : [task]),
    ]
      .sort((left, right) => left.id.localeCompare(right.id)),
  };
}

export async function refreshInspection(ctx: AppContext, shell: ControlShellState): Promise<void> {
  const refreshId = ++ctx.inspectionRefreshSequence;
  const selectedTask = resolveSelectedTaskForInspection(ctx.model.tasks, shell);
  const prevInspection = ctx.model.inspection;
  const shouldReloadChangeIndex =
    shell.focusedRegion === "inspector" &&
    shell.inspectionMode === "review" &&
    shell.openInspectionKind !== "diff";

  let nextModel;
  if (selectedTask && prevInspection?.taskId === selectedTask.id && !shouldReloadChangeIndex) {
    const selection = { selectedFilePath: shell.selectedFilePath, selectedDiffPath: shell.selectedDiffPath };
    const nextInspection = await reloadSelectedContent(selectedTask, prevInspection, selection);
    if (refreshId !== ctx.inspectionRefreshSequence) {
      return;
    }
    nextModel = { ...ctx.model, inspection: nextInspection };
  } else {
    nextModel = await loadWorkspaceShellModel(ctx.workspaceRoot, shell, ctx.enabledRunnerIds);
    if (refreshId !== ctx.inspectionRefreshSequence) {
      return;
    }
  }

  ctx.model = nextModel;
  if (ctx.state.mode === "main") {
    ctx.state = { mode: "main", shell: syncShell(ctx, ctx.state.shell) };
    persistShellState(ctx, ctx.state.shell);
    ctx.render();
  }
}

export function scheduleLeftNavInspectionRefresh(ctx: AppContext, shell: ControlShellState): void {
  ctx.pendingLeftNavInspectionShell = shell;

  if (ctx.leftNavInspectionTimer) {
    return;
  }

  ctx.leftNavInspectionTimer = setTimeout(() => {
    ctx.leftNavInspectionTimer = null;
    const shellToRefresh = ctx.pendingLeftNavInspectionShell;
    ctx.pendingLeftNavInspectionShell = null;

    if (!shellToRefresh || ctx.state.mode !== "main" || ctx.state.shell !== shellToRefresh) {
      return;
    }

    void refreshInspection(ctx, shellToRefresh).catch((error: unknown) => {
      const message = reportRecoverableError(ctx, "refresh inspection", error, "Failed to refresh inspection.");
      ctx.state = {
        mode: "main",
        shell: applyErrorToast(ctx, syncShell(ctx, { ...ctx.state.shell, actionMessage: message }), message),
      };
      ctx.render();
    });
  }, LEFT_NAV_INSPECTION_DEBOUNCE_MS);
}


export function scheduleInspectionViewportScroll(ctx: AppContext, lines: number): void {
  if (lines === 0) {
    return;
  }

  ctx.pendingInspectionScrollLines += lines;

  if (ctx.inspectionScrollRenderTimer) {
    return;
  }

  ctx.inspectionScrollRenderTimer = setTimeout(() => {
    ctx.inspectionScrollRenderTimer = null;
    const linesToScroll = ctx.pendingInspectionScrollLines;
    ctx.pendingInspectionScrollLines = 0;

    if (linesToScroll === 0 || ctx.state.mode !== "main" || ctx.state.shell.inputMode !== "control") {
      return;
    }

    const result = scrollInspectionContent(ctx.state.shell, linesToScroll, getShellKeyOptions(ctx, ctx.state.shell));
    if (!result.changed) {
      return;
    }

    if (result.refreshInspection) {
      ctx.state = { mode: "main", shell: syncShell(ctx, result.state) };
      persistShellState(ctx, ctx.state.shell);
      ctx.render();
      void refreshInspection(ctx, ctx.state.shell).catch((error: unknown) => {
        const message = reportRecoverableError(ctx, "refresh inspection", error, "Failed to refresh inspection.");
        ctx.state = { mode: "main", shell: applyErrorToast(ctx, syncShell(ctx, { ...ctx.state.shell, actionMessage: message }), message) };
        ctx.render();
      });
      return;
    }

    ctx.state = { mode: "main", shell: syncShell(ctx, result.state) };
    persistShellState(ctx, ctx.state.shell);
    ctx.render();
  }, 16);
}

export function restoreTerminalScreen(ctx: AppContext): void {
  ctx.pendingClear = true;
  ctx.activeTerminal.fullscreen(true);
}
