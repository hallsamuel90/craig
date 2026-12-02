import { stripVTControlCharacters } from "node:util";
import { describe, expect, test } from "vitest";

import type { TaskLocalInspection } from "../src/ui/shell/task-local-inspection.js";
import type { ProjectTaskRepoTarget, TaskPR } from "../src/domain/task/index.js";
import { getMockShellData } from "../src/ui/mock-data.js";
import { MIN_VIEWPORT, getFramedPanelBounds, getFramedTerminalBounds } from "../src/ui/layout.js";
import { OPTIONS_MENU_ITEMS } from "../src/ui/options.js";
import { renderBootOverlayFrame, renderCraigUpdateOverlayFrame, renderLogsOverlayFrame, renderMainShellFrame, renderMainShellPresentation, renderOptionsOverlayFrame, renderPauseOverlayFrame } from "../src/ui/render.js";
import { createInitialShellState, getLeftItemIds } from "../src/ui/state.js";
import { buildShellData } from "../src/ui/shell/data.js";
import { buildTaskRecord } from "./test-helpers.js";

function contentCenter(line: string): number {
  const first = line.search(/\S/);
  const last = line.search(/\s*$/) - 1;
  return (first + last) / 2;
}

describe("terminal shell renderer", () => {
  test.each(["xterm", "ghostty", undefined] as const)("shows the session backend %s in both layouts", (backend) => {
    const data = getMockShellData({ terminal: { status: "running", ...(backend ? { backend } : {}), rows: [], error: null } });
    const label = backend === "ghostty" ? "ghostty" : backend === "xterm" ? "xterm" : "backend unknown";
    for (const panelPolish of [true, false]) {
      const frame = renderMainShellPresentation(MIN_VIEWPORT, data, { color: false, panelPolish });
      expect(frame.center.rows.join("\n")).toContain(label);
      data.centerHeader.tabLabel = "BROWSER";
      expect(renderMainShellPresentation(MIN_VIEWPORT, data, { color: false, panelPolish }).center.rows.join("\n")).not.toContain(label);
      data.centerHeader.tabLabel = "AGENT";
    }
  });

  test("uses the framed layout and shared workspace menus by default", () => {
    const data = getMockShellData();
    expect(renderMainShellPresentation(MIN_VIEWPORT, data)).toEqual(renderMainShellPresentation(MIN_VIEWPORT, data, { panelPolish: true }));
    const splashSummary = { workspaceCount: 1, taskCount: 2, workingAgents: 1, readyAgents: 0, attentionAgents: 0, activityKnown: true };
    const options = { color: false, splashSummary };
    const boot = renderBootOverlayFrame(MIN_VIEWPORT, options);
    expect(boot).toContain("1 workspace · 2 open tasks · 1 agent working");
    expect(boot).toContain("> Resume workspace");
    expect(renderPauseOverlayFrame(MIN_VIEWPORT, options)).toBe(boot);
    expect(renderOptionsOverlayFrame(MIN_VIEWPORT)).toContain("╭");
  });

  test.each([false, true])("uses title weight for unread responses without moving rows with panel polish %s", (panelPolish) => {
    for (const selected of [false, true]) {
      const data = getMockShellData({ focusedRegion: "tasks" });
      data.leftTree = [{ text: "Review response", activity: "ready", unread: true, selected, indent: 2 }];
      data.tabs = [{ id: "agent", label: "CODEX", activity: "ready", unread: true, active: true }];
      const unread = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish, color: true });
      expect(unread).toContain("\u001B[1mReview response\u001B[0m");
      expect(unread).toContain("38;2;158;206;106");
      data.leftTree[0]!.unread = false;
      data.tabs[0]!.unread = false;
      const read = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish, color: true });
      expect(read).not.toContain("\u001B[1m");
      expect(read).toContain("38;2;158;206;106");
      expect(stripVTControlCharacters(unread)).toBe(stripVTControlCharacters(read));
      expect(stripVTControlCharacters(read)).toContain("CODEX ●");
      expect(stripVTControlCharacters(read)).not.toContain("○ Review response");
    }
  });

  test.each([false, true])("keeps update notices at the top right with panel polish %s", (panelPolish) => {
    const data = getMockShellData();
    data.topRail.workspacePath = "/very/long/workspace/".repeat(20);
    for (const centerOnly of [false, true]) {
      const options = { color: false, panelPolish, centerOnly, versionText: "v0.19.0", updateText: "→ v0.20.0 available" };
      const frame = renderMainShellFrame(MIN_VIEWPORT, data, options);
      const rows = frame.split("\n");
      expect(rows[0]).toHaveLength(MIN_VIEWPORT.width);
      expect(rows[0]).toMatch(/v0\.19\.0 → v0\.20\.0 available $/);
      expect(rows[0]).toContain("CRAIG");
      expect(rows.every((row) => row.length === MIN_VIEWPORT.width)).toBe(true);
      const colored = renderMainShellFrame(MIN_VIEWPORT, data, { ...options, color: true });
      expect(stripVTControlCharacters(colored)).toBe(frame);
      const currentOnly = renderMainShellFrame(MIN_VIEWPORT, data, { ...options, updateText: null });
      expect(currentOnly).not.toContain("available");
      expect(currentOnly.split("\n")[0]).toMatch(/v0\.19\.0 $/);
    }
  });

  test.each(["tasks", "center", "inspector", "actions"] as const)("frames the preview without clipping output with %s focused", (focusedRegion) => {
    const data = getMockShellData({ focusedRegion, terminal: {
      status: "running", rows: [{ segments: [{ text: "agent output" }] }], error: null,
    } });
    data.leftTree[0]!.panelHeader = true;
    const stable = renderMainShellPresentation(MIN_VIEWPORT, data, { panelPolish: false, color: false });
    const polished = renderMainShellPresentation(MIN_VIEWPORT, data, { color: false, panelPolish: true });
    expect(renderMainShellPresentation(MIN_VIEWPORT, data, { color: false, panelPolish: false })).toEqual(stable);
    expect(polished.center.width).toBeGreaterThan(stable.center.width);
    expect(polished.frame.split("\n").every((row) => row.length === MIN_VIEWPORT.width)).toBe(true);
    expect(polished.frame.split("\n")).toHaveLength(MIN_VIEWPORT.height);
    expect(polished.frame).toContain("╭─ WORKSPACES");
    expect(polished.center.rows[0]).toContain("AGENT");
    expect(polished.center.rows.at(-1)).toMatch(/^╰─+╯$/);
    const bounds = getFramedTerminalBounds(MIN_VIEWPORT);
    const outputRow = polished.frame.split("\n")[bounds.row - 1]!;
    expect(outputRow.slice(bounds.column - 1, bounds.column - 1 + bounds.width)).toContain("agent output");
    expect(polished.center.width).toBe(getFramedPanelBounds(MIN_VIEWPORT).center.width);
  });

  test("preview fits task names with compact sidebar indentation", () => {
    const data = getMockShellData({ inputMode: "control", focusedRegion: "tasks" });
    data.leftTree = [
      { text: "craig" },
      { text: "Panel polish pass", indent: 2, selected: true, activity: "working" },
    ];
    data.rightInspection = { title: "", rows: [{ id: "modes", text: "FILES  REVIEW", segments: [
      { text: "FILES", style: { fg: "7aa2f7" } },
      { text: "  " },
      { text: "REVIEW", style: { fg: "565f89" } },
    ] }] };
    const view = renderMainShellPresentation(MIN_VIEWPORT, data, { panelPolish: true });
    expect(view.center.rows[0]).toContain("\u001B[38;2;122;162;247;48;2;10;10;10mAGENT");
    expect(view.regions.left?.rows[0]).toContain("\u001B[38;2;158;206;106;48;2;10;10;10mWORKSPACES");
    expect(view.regions.left?.rows[1]).not.toContain("\u001B[38;2;158;206;106;48;2;10;10;10m│");
    expect(view.regions.left?.rows.at(-1)).not.toContain("\u001B[38;2;158;206;106;48;2;10;10;10m╰");
    expect(view.regions.right?.rows[0]).toContain("\u001B[38;2;122;162;247;48;2;10;10;10mFILES");
    expect(stripVTControlCharacters(view.regions.left!.rows[2]!)).toContain("Panel polish pass");
    expect(view.regions.left!.width).toBe(34);
  });

  test.each(["tasks", "center", "inspector", "actions"] as const)("preview matches normal title colors and moves blue outlines with %s focus", (focusedRegion) => {
    const task = buildTaskRecord("/tmp/craig", { id: "task_focus", repoId: "repo_a", workspaceId: "workspace_a" });
    for (const inspectionMode of ["files", "review"] as const) {
      const data = buildShellData({
        ...createInitialShellState(null), focusedRegion, inspectionMode,
        selectedRepoId: "repo_a", selectedTaskId: task.id, selectedPtyTabId: task.ptyTabs[0]!.id,
      }, {
        workspaceRoot: "/tmp/craig", tasks: [task], inspection: null,
        repos: [{ id: "repo_a", name: "craig", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
      });
      const normal = renderMainShellPresentation(MIN_VIEWPORT, data, { panelPolish: false });
      const preview = renderMainShellPresentation(MIN_VIEWPORT, data, { panelPolish: true });
      const blue = "\u001B[38;2;122;162;247;48;2;10;10;10m";
      const green = "\u001B[38;2;158;206;106;48;2;10;10;10m";
      const subdued = "\u001B[38;2;59;66;97;48;2;10;10;10m";
      const inspectorFocused = focusedRegion === "inspector" || focusedRegion === "actions";
      const activeTab = data.tabs.find((tab) => tab.active)!.label;
      for (const [title, active] of [["WORKSPACES", focusedRegion === "tasks"], [activeTab, focusedRegion === "center"], [inspectionMode.toUpperCase(), inspectorFocused]] as const) {
        const expected = `${active ? green : blue}${title}`;
        expect(normal.frame).toContain(expected);
        expect(preview.frame).toContain(expected);
        if (!active) expect(preview.frame).not.toContain(`${green}${title}`);
      }
      for (const [region, active] of [[preview.regions.left!, focusedRegion === "tasks"], [preview.center, focusedRegion === "center"], [preview.regions.right!, inspectorFocused]] as const) {
        const expected = active ? blue : subdued;
        expect(region.rows[0]).toContain(`${expected}╭─`);
        expect(region.rows[1]).toContain(`${expected}│`);
        expect(region.rows.at(-1)).toContain(`${expected}╰`);
        expect(region.rows.join("")).not.toContain(`${green}│`);
      }
    }
  });

  test("zoomed preview preserves the frame and expands terminal content", () => {
    const data = getMockShellData();
    const polished = renderMainShellPresentation(MIN_VIEWPORT, data, { color: false, centerOnly: true, panelPolish: true });
    expect(polished.regions.left).toBeNull();
    expect(polished.regions.right).toBeNull();
    expect(polished.center.width).toBe(MIN_VIEWPORT.width - 2);
    expect(polished.frame.split("\n").every((row) => row.length === MIN_VIEWPORT.width)).toBe(true);
    expect(getFramedTerminalBounds(MIN_VIEWPORT, true).width).toBe(MIN_VIEWPORT.width - 8);
  });

  test("preview clips colored titles and long shortcut strips without breaking ANSI", () => {
    const data = getMockShellData();
    data.tabs = data.tabs.map((tab) => ({ ...tab, label: tab.label.repeat(10) }));
    data.footerToast = { tone: "success", message: "Saved settings" };
    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: true });
    const plain = stripVTControlCharacters(frame);
    expect(plain).not.toContain(String.fromCharCode(27));
    expect(plain).toContain("Saved settings");
    expect(plain.split("\n").every((row) => row.length === MIN_VIEWPORT.width)).toBe(true);
  });

  test("renders the boot overlay with the CRAIG logo and menu", () => {
    const frame = renderBootOverlayFrame(MIN_VIEWPORT, { panelPolish: false, color: false, menuIndex: 0 });

    expect(frame).toContain("▄████▄");
    expect(frame).toContain("crAIg is that you?");
    expect(frame).toContain("> Start");
    expect(frame).toContain("  Options");
    expect(frame).toContain("  Exit");
  });

  test.each([renderBootOverlayFrame, renderPauseOverlayFrame, renderOptionsOverlayFrame])("frames preview splash menus with one blue outline and preserves their content", (renderOverlay) => {
    const options = { panelPolish: false, color: false, menuIndex: 0, versionText: "v0.17.3", updateText: "→ v0.18.0 available" };
    const stable = renderOverlay(MIN_VIEWPORT, options);
    expect(renderOverlay(MIN_VIEWPORT, { ...options, panelPolish: false })).toBe(stable);
    const preview = renderOverlay(MIN_VIEWPORT, { ...options, panelPolish: true });
    const rows = preview.split("\n");
    expect(rows).toHaveLength(MIN_VIEWPORT.height);
    expect(rows.every((row) => row.length === MIN_VIEWPORT.width)).toBe(true);
    expect(rows[1]).toMatch(/^ ╭─+╮ $/);
    expect(rows.at(-2)).toMatch(/^ ╰─+╯ $/);
    expect(rows.slice(2, -2).every((row) => row.startsWith(" │") && row.endsWith("│ "))).toBe(true);
    expect(preview).toContain("▄████▄");
    expect(preview).toContain(renderOverlay === renderOptionsOverlayFrame ? "Help" : "Options");
    if (renderOverlay !== renderOptionsOverlayFrame) {
      expect(rows[0]!.trim()).toBe("v0.17.3 → v0.18.0 available");
      expect(preview.match(/v0\.17\.3/g)).toHaveLength(1);
      const currentOnly = renderOverlay(MIN_VIEWPORT, { ...options, panelPolish: true, updateText: null });
      expect(currentOnly.split("\n")[0]!.trim()).toBe("v0.17.3");
      expect(currentOnly.match(/v0\.17\.3/g)).toHaveLength(1);
      expect(currentOnly).not.toContain("available");
      expect(preview).not.toContain("(update available)");
      expect(stable.split("\n")[0]!.trim()).toBe("v0.17.3 → v0.18.0 available");
    }
    const colored = renderOverlay(MIN_VIEWPORT, { ...options, color: true, panelPolish: true });
    expect(colored).toContain("\u001B[38;2;122;162;247;48;2;6;6;15m╭");
    expect(stripVTControlCharacters(colored)).toBe(preview);
  });

  test("experimental splash shows honest activity and resumes existing work", () => {
    const splashSummary = { workspaceCount: 3, taskCount: 8, workingAgents: 2, readyAgents: 1, attentionAgents: 1, activityKnown: true };
    const frame = renderBootOverlayFrame(MIN_VIEWPORT, { color: false, panelPolish: true, splashSummary });
    expect(frame).toContain("A workspace for your coding agents.");
    expect(frame).toContain("3 workspaces · 8 open tasks");
    expect(frame).toContain("2 agents working · 1 ready · 1 needs attention");
    expect(frame.split("\n").find((row) => row.includes("3 workspaces"))).toContain("3 workspaces · 8 open tasks · 2 agents working · 1 ready · 1 needs attention");
    expect(frame).toContain("> Resume workspace");
    expect(frame.split("\n").every((row) => row.length === MIN_VIEWPORT.width)).toBe(true);
    const checking = renderBootOverlayFrame(MIN_VIEWPORT, { color: false, panelPolish: true, splashSummary: { ...splashSummary, activityKnown: false } });
    expect(checking).toContain("Checking agent activity…");
    expect(checking).toContain("3 workspaces · 8 open tasks · Checking agent activity…");
    expect(checking).not.toContain("2 agents working");
    const stable = renderBootOverlayFrame(MIN_VIEWPORT, { panelPolish: false, color: false, splashSummary });
    expect(stable).toContain("crAIg is that you?");
    expect(stable).toContain("> Start");
    expect(stable).not.toContain("open tasks");
  });

  test.each([false, true])("keeps start and pause preview content identical with color %s", (color) => {
    const base = { workspaceCount: 3, taskCount: 8, workingAgents: 2, readyAgents: 1, attentionAgents: 1, activityKnown: true };
    for (const splashSummary of [base, { ...base, activityKnown: false }, { ...base, workingAgents: 0, readyAgents: 0, attentionAgents: 0 }]) {
      for (const menuIndex of [0, 1, 2]) {
        const options = { color, panelPolish: true, splashSummary, menuIndex, versionText: "v0.19.6", updateText: "→ v0.20.0 available", optionsMessage: "Settings saved" };
        expect(renderPauseOverlayFrame(MIN_VIEWPORT, options)).toBe(renderBootOverlayFrame(MIN_VIEWPORT, options));
      }
    }
    const empty = { ...base, workspaceCount: 0, taskCount: 0 };
    const options = { color, panelPolish: true, splashSummary: empty };
    for (const render of [renderBootOverlayFrame, renderPauseOverlayFrame]) {
      const frame = stripVTControlCharacters(render(MIN_VIEWPORT, options));
      expect(frame).toContain("Your workspace starts here.");
      expect(frame).toContain("Add a repo, then start your first task.");
    }
  });

  test("experimental splash gives a fresh workspace a clear starting point", () => {
    const frame = renderBootOverlayFrame(MIN_VIEWPORT, { color: false, panelPolish: true, splashSummary: {
      workspaceCount: 0, taskCount: 0, workingAgents: 0, readyAgents: 0, attentionAgents: 0, activityKnown: true,
    } });
    expect(frame).toContain("Your workspace starts here.");
    expect(frame).toContain("Add a repo, then start your first task.");
    expect(frame).toContain("> Start");
    expect(frame).not.toContain("Resume workspace");
  });

  test("renders the pause overlay with resume and exit actions", () => {
    const frame = renderPauseOverlayFrame(MIN_VIEWPORT, { panelPolish: false, color: false, menuIndex: 0 });

    expect(frame).toContain("Control mode is paused.");
    expect(frame).toContain("> Resume");
    expect(frame).toContain("  Options");
    expect(frame).toContain("  Exit");
  });

  test("renders the Craig update chooser with release notes and the exact npm command", () => {
    const frame = renderCraigUpdateOverlayFrame(MIN_VIEWPORT, {
      current: "0.13.0",
      latest: "0.14.0",
      phase: "ready",
    }, { color: false });

    expect(frame).toContain("Update available · 0.13.0 → 0.14.0");
    expect(frame).toContain("> Update now");
    expect(frame).toContain("  Continue");
    expect(frame).toContain("  Ignore this version");
    expect(frame).toContain("github.com/hallsamuel90/craig/releases/latest");
    expect(frame).toContain("npm install -g craig-cli@0.14.0");
  });

  test("renders explicit restart, continue, and exit actions after an update", () => {
    const frame = renderCraigUpdateOverlayFrame(MIN_VIEWPORT, {
      current: "0.13.0",
      latest: "0.14.0",
      phase: "success",
    }, { color: false });

    expect(frame).toContain("Craig v0.14.0 installed");
    expect(frame).toContain("> Restart Craig");
    expect(frame).toContain("  Continue with v0.13.0");
    expect(frame).toContain("  Exit Craig");
    expect(frame).toContain("Restart loads v0.14.0. Continuing keeps this session on v0.13.0.");
  });

  test("renders leveled log overlay entries", () => {
    const frame = renderLogsOverlayFrame(MIN_VIEWPORT, {
      color: false,
      logPath: "/tmp/craig/.craig/logs/craig.jsonl",
      logLines: ["[2026-06-09T00:00:00.000Z] ERROR application.refresh.pr.checks — gh auth failed"],
    });

    expect(frame).toContain("Logs");
    expect(frame).toContain("/tmp/craig/.craig/logs/craig.jsonl");
    expect(frame).toContain("refresh.pr.checks");
    expect(frame).toContain("gh auth failed");
    expect(frame).toContain("Esc returns to Options.");
  });

  test("renders empty log overlay state", () => {
    const frame = renderLogsOverlayFrame(MIN_VIEWPORT, {
      color: false,
      logPath: "/tmp/craig/.craig/logs/craig.jsonl",
      logLines: [],
    });

    expect(frame).toContain("No Craig activity has been logged.");
  });

  test("renders options overlay with logs entry", () => {
    const frame = renderOptionsOverlayFrame(MIN_VIEWPORT, { panelPolish: false,
      color: false,
      optionsMenuItems: OPTIONS_MENU_ITEMS,
      menuIndex: 2,
    });

    expect(frame).toContain("  Runners");
    expect(frame).toContain("  Feature Previews");
    expect(frame).toContain("> Logs");
    expect(frame).toContain("  Help");
  });

  test("keeps overlays vertically anchored from boot through feature previews", () => {
    const bootFrame = renderBootOverlayFrame(MIN_VIEWPORT, { panelPolish: false,
      color: false,
      menuIndex: 0,
    });
    const optionsFrame = renderOptionsOverlayFrame(MIN_VIEWPORT, { panelPolish: false,
      color: false,
      optionsMenuItems: OPTIONS_MENU_ITEMS,
      menuIndex: 0,
    });
    const previewsFrame = renderOptionsOverlayFrame(MIN_VIEWPORT, { panelPolish: false,
      color: false,
      optionsMenuItems: ["[ ] Agent orchestration"],
      optionsMessage: "Experimental features may change or be removed. Enter toggles.",
      optionsSubtitle: "Feature Previews - Experimental",
      menuIndex: 0,
    });
    const bootLines = bootFrame.split("\n");
    const optionsLines = optionsFrame.split("\n");
    const previewLines = previewsFrame.split("\n");

    expect(bootLines.findIndex((line) => line.includes("crAIg is that you?"))).toBe(
      optionsLines.findIndex((line) => line.includes("Configuration")),
    );
    expect(optionsLines.findIndex((line) => line.includes("Configuration"))).toBe(
      previewLines.findIndex((line) => line.includes("Feature Previews - Experimental")),
    );
    expect(bootLines.findIndex((line) => line.includes("Start"))).toBe(
      optionsLines.findIndex((line) => line.includes("Runners")),
    );
    expect(optionsLines.findIndex((line) => line.includes("Runners"))).toBe(
      previewLines.findIndex((line) => line.includes("Agent orchestration")),
    );
    expect(contentCenter(bootLines.find((line) => line.includes("> Start")) ?? "")).toBeCloseTo(
      contentCenter(optionsLines.find((line) => line.includes("> Runners")) ?? ""),
      0,
    );
    expect(contentCenter(optionsLines.find((line) => line.includes("> Runners")) ?? "")).toBeCloseTo(
      contentCenter(previewLines.find((line) => line.includes("> [ ] Agent orchestration")) ?? ""),
      0,
    );
  });

  test("renders the three-column mock workspace shell", () => {
    const frame = renderMainShellFrame(MIN_VIEWPORT, getMockShellData(), { panelPolish: false, color: false });

    expect(frame).toContain("CRAIG");
    expect(frame).toContain("~/workspaces/craig/colombo");
    expect(frame).toContain("CRAIG  |  ~/workspaces/craig/colombo  |  codex");
    expect(frame).not.toContain("4 tasks");
    expect(frame).not.toContain("v0.1.0");
    expect(frame).not.toContain("task/interactive-shell  |");
    expect(frame).toContain("WORKSPACES");
    expect(frame).toContain("+ New Task");
    expect(frame).toContain("+ New Workspace");
    expect(frame).toContain("codex");
    expect(frame).toContain("n new task");
    expect(frame).toContain("▸ task_20260430_02");
    expect(frame).toContain("running ●");
    expect(frame).toContain("AGENT");
    expect(frame).toContain("TERMINAL");
    expect(frame).toContain("CONTEXT");
    expect(frame).toContain("AGENT  task_20260430_02 · bug-fixes");
    expect(frame).toContain("Press Enter on the AGENT");
    expect(frame).toContain("─────");
    expect(frame).not.toContain("│WORKSPACES");
  });

  test("renders the center pane as the same independently positioned region used by the full frame", () => {
    const data = getMockShellData();
    const presentation = renderMainShellPresentation(MIN_VIEWPORT, data, { panelPolish: false, color: false });
    const frameRows = presentation.frame.split("\n");
    const region = presentation.center;

    expect(region).toMatchObject({ row: 2, column: 44, width: 40 });
    expect(presentation.regions).toMatchObject({
      rail: { row: 1, column: 1, width: 120 },
      left: { row: 2, column: 1, width: 43 },
      center: { row: 2, column: 44, width: 40 },
      right: { row: 2, column: 84, width: 37 },
      footer: { row: 36, column: 1, width: 120 },
    });
    for (let index = 0; index < region.rows.length; index += 1) {
      expect(frameRows[region.row - 1 + index]?.slice(region.column - 1, region.column - 1 + region.width)).toBe(
        region.rows[index],
      );
    }
  });

  test("expands the independent center region to the full viewport when zoomed", () => {
    const data = getMockShellData();
    const presentation = renderMainShellPresentation(MIN_VIEWPORT, data, { panelPolish: false, color: false, centerOnly: true });
    const frameRows = presentation.frame.split("\n");
    const region = presentation.center;

    expect(region).toMatchObject({ row: 2, column: 1, width: MIN_VIEWPORT.width });
    expect(region.rows).toEqual(frameRows.slice(1, -1));
    expect(presentation.regions.left).toBeNull();
    expect(presentation.regions.right).toBeNull();
  });

  test("keeps the center tab rule scoped to the active tab in control mode", () => {
    const frame = renderMainShellFrame(MIN_VIEWPORT, getMockShellData(), { panelPolish: false, color: false, centerOnly: true });
    const underline = frame.split("\n")[2] ?? "";

    expect(underline).toBe("  ──────".padEnd(MIN_VIEWPORT.width));
  });

  test("extends the center tab rule across the full center content width when engaged", () => {
    const frame = renderMainShellFrame(
      MIN_VIEWPORT,
      getMockShellData({ inputMode: "terminal" }),
      { panelPolish: false, color: false, centerOnly: true },
    );
    const underline = frame.split("\n")[2] ?? "";

    expect(underline).toBe(`  ${"─".repeat(MIN_VIEWPORT.width - 2)}`);
  });

  test("renders the terminal engaged indicator text in green", () => {
    const frame = renderMainShellFrame(
      MIN_VIEWPORT,
      getMockShellData({ inputMode: "terminal" }),
      { panelPolish: false, color: true, centerOnly: true },
    );
    const successOnPanel = "\u001B[38;2;158;206;106;48;2;10;10;10m";
    const mutedOnPanel = "\u001B[38;2;86;95;137;48;2;10;10;10m";

    expect(frame).toContain(`${successOnPanel} engaged `);
    expect(frame).not.toContain(`${mutedOnPanel} engaged `);
  });

  test("renders footer toast feedback without replacing shortcut text", () => {
    const frame = renderMainShellFrame(
      MIN_VIEWPORT,
      getMockShellData({ footerToast: { tone: "success", message: "Refreshed checks: 2 reported" } }),
      { panelPolish: false, color: false },
    );
    const footer = frame.split("\n").at(-1) ?? "";

    expect(footer).toContain("n new task");
    expect(footer).toContain("✓ Refreshed checks: 2 reported");
    expect(footer.trimEnd().endsWith("✓ Refreshed checks: 2 reported")).toBe(true);
  });

  test("renders footer error toast feedback", () => {
    const frame = renderMainShellFrame(
      MIN_VIEWPORT,
      getMockShellData({ footerToast: { tone: "error", message: "gh auth failed" } }),
      { panelPolish: false, color: false },
    );
    const footer = frame.split("\n").at(-1) ?? "";

    expect(footer).toContain("n new task");
    expect(footer).toContain("✗ gh auth failed");
    expect(footer.trimEnd().endsWith("✗ gh auth failed")).toBe(true);
  });

  test("renders selected mock state for tabs, tasks, actions, and placeholders", () => {
    const frame = renderMainShellFrame(
      MIN_VIEWPORT,
      getMockShellData({
        focusedRegion: "actions",
        selectedTaskId: "task_20260430_04",
        activeTab: "terminal",
        selectedActionId: "push",
        actionMessage: "Mock action: push (phase 1.2).",
      }),
      { panelPolish: false, color: false },
    );

    expect(frame).toContain("▸ task_20260430_04");
    expect(frame).toContain("TERMINAL  task_20260430_04");
    expect(frame).toContain("Press Enter on the TERMINAL");
    expect(frame).toContain("Mock action: push (phase 1.2).");
  });

  test("renders runner identity for tasks and the new-task selector", () => {
    const codexTask = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      title: "rewrite auth module",
      repoId: "repo_bug_fixes",
      workspaceId: "workspace_bug_fixes",
    });
    const claudeTask = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_03",
      title: "update dashboard layout",
      repoId: "repo_bug_fixes",
      workspaceId: "workspace_bug_fixes",
      runner: "claude",
    });
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedRepoId: "repo_bug_fixes",
        selectedTaskId: codexTask.id,
        selectedLeftItemId: "new-task",
        focusedRegion: "tasks",
        selectedRunner: "claude",
      },
      {
        workspaceRoot: "/tmp/craig",
        repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
        tasks: [codexTask, claudeTask],
        inspection: null,
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: false });

    expect(frame).toContain("rewrite auth module");
    expect(frame).toContain("update dashboard layout");
    expect(frame).toContain("+ New Task [Claude]");
    expect(frame).toContain("claude");
  });

  test("renders per-agent activity dots and task rollups with synchronized working animation", () => {
    const task = buildTaskRecord("/tmp/craig", {
      id: "task_activity",
      title: "observe agents",
      repoId: "repo_activity",
      workspaceId: "workspace_activity",
      ptyTabs: [{
        id: "task_activity:agent",
        kind: "agent",
        title: "Codex",
        command: ["codex"],
        createdAt: "2026-04-21T00:00:00.000Z",
        updatedAt: "2026-04-21T00:00:00.000Z",
      }, {
        id: "task_activity:agent-2",
        kind: "agent",
        title: "Codex 2",
        command: ["codex"],
        createdAt: "2026-04-21T00:00:00.000Z",
        updatedAt: "2026-04-21T00:00:00.000Z",
      }],
    });
    const state = {
      ...createInitialShellState(null),
      selectedRepoId: task.repoId,
      selectedTaskId: task.id,
      selectedLeftItemId: `task:${task.id}`,
      activeTab: task.ptyTabs[0]!.id,
      selectedPtyTabId: task.ptyTabs[0]!.id,
      focusedRegion: "tasks" as const,
    };
    const model = {
      workspaceRoot: "/tmp/craig",
      repos: [{ id: task.repoId, name: "activity", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
      tasks: [task],
      inspection: null,
    };
    const snapshots = [{
      taskId: task.id,
      tabId: task.ptyTabs[0]!.id,
      sessionState: "running" as const,
      lastActivityAt: 9_999,
      exitCode: null,
      error: null,
    }, {
      taskId: task.id,
      tabId: task.ptyTabs[1]!.id,
      sessionState: "exited" as const,
      lastActivityAt: 9_000,
      exitCode: 0,
      error: null,
    }];
    const first = buildShellData(state, model, { snapshots, now: 10_000, animationFrame: 0 });
    const bright = buildShellData(state, model, { snapshots, now: 10_000, animationFrame: 3 });

    expect(first.leftTree.find((row) => row.taskId === task.id)?.activity).toBe("working");
    expect(first.tabs.find((tab) => tab.id === task.ptyTabs[0]!.id)?.activity).toBe("working");
    expect(first.tabs.find((tab) => tab.id === task.ptyTabs[1]!.id)?.activity).toBe("ready");
    expect(renderMainShellFrame(MIN_VIEWPORT, first, { panelPolish: false, color: false })).toContain("▸ ● observe agents");
    expect(renderMainShellFrame(MIN_VIEWPORT, first, { panelPolish: false, color: false })).toContain("CODEX ●");
    expect(renderMainShellFrame(MIN_VIEWPORT, first, { panelPolish: false, color: true })).toContain("38;2;61;89;161");
    expect(renderMainShellFrame(MIN_VIEWPORT, bright, { panelPolish: false, color: true })).toContain("38;2;122;162;247");

    const ready = { snapshots, now: 20_000, animationFrame: 0 };
    const unread = buildShellData(state, model, ready);
    expect(renderMainShellFrame(MIN_VIEWPORT, unread, { panelPolish: false, color: false })).toContain("▸ ● observe agents");
    const partlyRead = { ...state, readAgentActivityAt: { [snapshots[0]!.tabId]: snapshots[0]!.lastActivityAt } };
    const partial = buildShellData(partlyRead, model, ready);
    expect(partial.leftTree.find((row) => row.taskId === task.id)?.unread).toBe(true);
    expect(partial.tabs.filter((tab) => tab.activity).map((tab) => tab.unread)).toEqual([false, true]);
    const allRead = buildShellData({ ...state, readAgentActivityAt: Object.fromEntries(snapshots.map((entry) => [entry.tabId, entry.lastActivityAt])) }, model, ready);
    const readFrame = renderMainShellFrame(MIN_VIEWPORT, allRead, { panelPolish: false, color: false });
    expect(readFrame).toContain("▸ ● observe agents");
    expect(readFrame).toContain("CODEX ●");
    expect(allRead.leftTree.find((row) => row.taskId === task.id)?.unread).toBe(false);
  });

  test("flattens all task descendants to one visual sidebar level and preserves navigation order", () => {
    const root = buildTaskRecord("/tmp/craig", {
      id: "task_root",
      title: "orchestration root",
      repoId: "repo_nested",
      workspaceId: "workspace_nested",
    });
    const child = buildTaskRecord("/tmp/craig", {
      id: "task_child",
      title: "direct child",
      repoId: root.repoId,
      workspaceId: root.workspaceId,
      parentTaskId: root.id,
      rootTaskId: root.id,
      delegationDepth: 1,
    });
    const grandchild = buildTaskRecord("/tmp/craig", {
      id: "task_grandchild",
      title: "nested grandchild",
      repoId: root.repoId,
      workspaceId: root.workspaceId,
      parentTaskId: child.id,
      rootTaskId: root.id,
      delegationDepth: 2,
    });
    const independent = buildTaskRecord("/tmp/craig", {
      id: "task_independent",
      title: "independent root",
      repoId: root.repoId,
      workspaceId: root.workspaceId,
    });
    const legacyCrossWorkspaceChild = buildTaskRecord("/tmp/craig", {
      id: "task_legacy_cross_workspace_child",
      title: "legacy cross workspace child",
      repoId: "repo_other",
      workspaceId: "workspace_other",
      parentTaskId: root.id,
      rootTaskId: root.id,
      delegationDepth: 1,
    });
    const crossWorkspaceChild = buildTaskRecord("/tmp/craig", {
      id: "task_cross_workspace_child",
      title: "cross workspace child",
      repoId: root.repoId,
      workspaceId: root.workspaceId,
      parentTaskId: "task_root_in_other_workspace",
      rootTaskId: "task_root_in_other_workspace",
      delegationDepth: 1,
    });
    const workspace = {
      id: root.workspaceId,
      kind: "repo" as const,
      name: "nested",
      primaryRepoId: root.repoId,
      rootPath: "/tmp/craig",
      branch: "main",
      status: "active" as const,
      linkedRepoIds: [],
      archivedAt: null,
      createdAt: "",
      updatedAt: "",
    };
    const model = {
      workspaceRoot: "/tmp/craig",
      workspaces: [workspace, {
        ...workspace,
        id: "workspace_other",
        name: "other",
        primaryRepoId: "repo_other",
      }],
      repos: [
        { id: root.repoId, name: "nested", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" },
        { id: "repo_other", name: "other", rootPath: "/tmp/other", defaultBranch: "main", createdAt: "", updatedAt: "" },
      ],
      tasks: [root, child, grandchild, independent, legacyCrossWorkspaceChild, crossWorkspaceChild],
      inspection: null,
    };
    const data = buildShellData({
      ...createInitialShellState(null),
      selectedWorkspaceId: root.workspaceId,
      selectedRepoId: root.repoId,
      selectedTaskId: root.id,
      selectedLeftItemId: `task:${root.id}`,
      focusedRegion: "tasks",
    }, model);
    const taskRows = data.leftTree.filter((row) => row.taskId);

    expect(taskRows.map((row) => row.taskId)).toEqual([
      root.id,
      child.id,
      grandchild.id,
      legacyCrossWorkspaceChild.id,
      independent.id,
      crossWorkspaceChild.id,
    ]);
    expect(taskRows.map((row) => row.indent)).toEqual([2, 4, 4, 4, 2, 2]);
    expect(getLeftItemIds(model)).toEqual([
      `workspace:${workspace.id}`,
      `task:${root.id}`,
      `task:${child.id}`,
      `task:${grandchild.id}`,
      `task:${legacyCrossWorkspaceChild.id}`,
      `task:${independent.id}`,
      `task:${crossWorkspaceChild.id}`,
      `new-task:${root.repoId}`,
      "workspace:workspace_other",
      "new-task:repo_other",
      "new-workspace",
    ]);
  });

  test("surfaces waiting fury reviews without adding nested navigation", () => {
    const task = buildTaskRecord("/tmp/craig", { id: "task_fury", workspaceId: "workspace_fury" });
    const state = { ...createInitialShellState(null), selectedTaskId: task.id, selectedLeftItemId: `task:${task.id}` };
    const data = buildShellData(state, {
      workspaceRoot: "/tmp/craig",
      workspaces: [{
        id: "workspace_fury", kind: "repo", name: "fury", primaryRepoId: task.repoId,
        status: "active", rootPath: "/tmp/craig", branch: "main", linkedRepoIds: [], archivedAt: null,
        createdAt: "", updatedAt: "",
      }],
      repos: [{ id: task.repoId, name: "fury", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
      tasks: [task],
      inspection: null,
      furyApprovalCount: 2,
    });
    expect(data.leftTree.some((row) => row.text === "● 2 Fury approvals waiting" && !row.id)).toBe(true);
  });

  test("renders an actionable empty state when the selected repo has no tasks", () => {
    const repo = { id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" };
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedRepoId: repo.id,
        selectedLeftItemId: `repo:${repo.id}`,
        focusedRegion: "center",
        selectedRunner: "claude",
      },
      {
        workspaceRoot: "/tmp/craig",
        repos: [repo],
        tasks: [],
        inspection: null,
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: false });

    expect(data.footerText).toBe("n new task   Tab tasks   Esc pause   ? help");
    expect(data.tabs).toEqual([{ id: "empty", label: "EMPTY", active: true, focused: true }]);
    expect(data.centerTranscript.map((line) => line.text)).toContain("Press n or choose + New Task to create one with Claude.");
    expect(frame).toContain("EMPTY  no task · bug-fixes");
    expect(frame).toContain("No tasks in bug-fixes.");
    expect(frame).toContain("+ New Task [Claude]");
    expect(frame).not.toContain("Enter attach");
    expect(frame).not.toContain("Press Enter on the AGENT");
  });

  test("renders files tab with right-panel file tree and selected file content", () => {
    const task = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      repoId: "repo_bug_fixes",
      workspaceId: "workspace_bug_fixes",
    });
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedRepoId: "repo_bug_fixes",
        selectedTaskId: task.id,
        selectedLeftItemId: `task:${task.id}`,
        activeTab: "inspection",
        inspectionMode: "files",
        openInspectionKind: "file",
        focusedRegion: "inspector",
        selectedFilePath: "src/app.ts",
      },
      {
        workspaceRoot: "/tmp/craig",
        repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
        tasks: [task],
        inspection: inspectionFixture({ selectedFilePath: "src/app.ts" }),
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: false });

    expect(frame).toContain("FILES");
    expect(frame).toContain("src/app.ts");
    expect(frame).toContain("export const app = true;");
    expect(frame).toContain("  1 │ export const app = true;");
    expect(frame).toContain("app.ts");
  });

  test("renders file content from the current scroll offset", () => {
    const task = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      repoId: "repo_bug_fixes",
      workspaceId: "workspace_bug_fixes",
    });
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedRepoId: "repo_bug_fixes",
        selectedTaskId: task.id,
        selectedLeftItemId: `task:${task.id}`,
        activeTab: "inspection",
        inspectionMode: "files",
        openInspectionKind: "file",
        focusedRegion: "center",
        selectedFilePath: "src/app.ts",
        fileScrollOffset: 2,
      },
      {
        workspaceRoot: "/tmp/craig",
        repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
        tasks: [task],
        inspection: inspectionFixture({ selectedFilePath: "src/app.ts" }),
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: false });

    expect(frame).not.toContain("  1 │ export const app = true;");
    expect(frame).toContain("  3 │ export function run()");
  });

  test("applies syntax color segments to file content", () => {
    const task = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      repoId: "repo_bug_fixes",
      workspaceId: "workspace_bug_fixes",
    });
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedRepoId: "repo_bug_fixes",
        selectedTaskId: task.id,
        selectedLeftItemId: `task:${task.id}`,
        activeTab: "inspection",
        inspectionMode: "files",
        openInspectionKind: "file",
        selectedFilePath: "src/app.ts",
      },
      {
        workspaceRoot: "/tmp/craig",
        repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
        tasks: [task],
        inspection: inspectionFixture({ selectedFilePath: "src/app.ts" }),
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: true });

    expect(frame).toContain("\u001B[38;2;157;124;216;48;2;10;10;10mexport");
    expect(frame).toContain("\u001B[38;2;59;66;97;48;2;10;10;10m  1");
  });

  test("renders review with grouped changed files and selected patch", () => {
    const task = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      repoId: "repo_bug_fixes",
      workspaceId: "workspace_bug_fixes",
    });
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedRepoId: "repo_bug_fixes",
        selectedTaskId: task.id,
        selectedLeftItemId: `task:${task.id}`,
        activeTab: "inspection",
        inspectionMode: "review",
        openInspectionKind: "diff",
        focusedRegion: "inspector",
        selectedDiffPath: "src/app.ts",
      },
      {
        workspaceRoot: "/tmp/craig",
        repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
        tasks: [task],
        inspection: inspectionFixture({ selectedDiffPath: "src/app.ts" }),
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: false });
    expect(frame).toContain("FILES  REVIEW");
    expect(frame).toContain("STAGED");
    expect(frame).toContain("UNSTAGED");
    expect(frame).toContain("  1 │ export const app = false;");
    expect(frame).toContain("  1 │ export const app = true;");
    expect(frame).not.toContain("@@ -1,2 +1,2 @@");
    expect(frame).not.toContain("diff --git a/src/app.ts b/src/app.ts");
    expect(frame).toContain("  4 │   return app;");
    expect(frame).toContain("▸   M  src/app.ts");
  });

  test("renders unified diff rows with deletion and addition colors", () => {
    const task = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      repoId: "repo_bug_fixes",
      workspaceId: "workspace_bug_fixes",
    });
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedRepoId: "repo_bug_fixes",
        selectedTaskId: task.id,
        selectedLeftItemId: `task:${task.id}`,
        activeTab: "inspection",
        inspectionMode: "review",
        openInspectionKind: "diff",
        selectedDiffPath: "src/app.ts",
      },
      {
        workspaceRoot: "/tmp/craig",
        repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
        tasks: [task],
        inspection: inspectionFixture({ selectedDiffPath: "src/app.ts" }),
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: true });

    expect(frame).toContain("\u001B[38;2;157;124;216;48;2;42;17;17mexport");
    expect(frame).toContain("\u001B[38;2;157;124;216;48;2;16;33;15mexport");
  });

  test("renders review panel with tracked PR metadata, GitHub checks, guidance, and actions", () => {
    const task = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      repoId: "repo_bug_fixes",
      workspaceId: "workspace_bug_fixes",
      prs: [{
        provider: "github",
        owner: null,
        repo: null,
        number: 17,
        url: "https://github.com/example/repo/pull/17",
        title: null,
        status: "open",
        draft: false,
        baseBranch: "main",
        headBranch: "craig/task_20260430_02",
        mergeable: true,
        mergeStateStatus: "CLEAN",
        reviewDecision: "REVIEW_REQUIRED",
        requiredChecks: [
          { name: "ci", status: "success", conclusion: "SUCCESS" },
          { name: "docs", status: "skipped", conclusion: "SKIPPED" },
          { name: "e2e", status: "pending", conclusion: null },
        ],
        comments: [
          {
            author: "octocat",
            body: "Please add a regression test for this before merge.",
            createdAt: "2026-05-06T00:01:00.000Z",
            url: "https://github.com/example/repo/pull/17#issuecomment-1",
          },
        ],
        createdAt: null,
        updatedAt: null,
        mergedAt: null,
        lastSyncedAt: "2026-05-06T00:00:00.000Z",
        lastSyncedHeadSha: "abcdef123456",
      }],
    });
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedRepoId: "repo_bug_fixes",
        selectedTaskId: task.id,
        selectedLeftItemId: `task:${task.id}`,
        focusedRegion: "inspector",
        inspectionMode: "review",
      },
      {
        workspaceRoot: "/tmp/craig",
        repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
        tasks: [task],
        inspection: null,
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: false });
    const reviewRows = data.rightInspection?.rows ?? [];

    expect(frame).toContain("FILES  REVIEW");
    expect(frame).toContain("REVIEW   ●");
    expect(frame).toContain("#17");
    expect(frame).toContain("\u001B]8;;https://github.com/example/repo/pull/17\u001B\\  Open in GitHub ↗\u001B]8;;\u001B\\");
    expect(frame).toContain("main → craig/task_20260430_02");
    expect(frame).toContain("merge blocked");
    expect(frame).toContain("review required");
    expect(frame).toContain("✓ ci");
    expect(frame).toContain("○ docs");
    expect(frame).toContain("● e2e");
    expect(frame).toContain("Review comments (1)");
    expect(frame).toContain("octocat ·");
    expect(frame).toContain("Please add a regression test");
    expect(frame).toContain("for this before merge.");
    expect(frame).toContain("R refresh checks");
    expect(frame).toContain("X close task");
    expect(frame).not.toContain("Next:");
    expect(frame).not.toContain("create pr");
    expect(frame).not.toContain("merge pr");
    expect(reviewRows.findIndex((row) => row.id === "review-pr-header")).toBeLessThan(
      reviewRows.findIndex((row) => row.id === "review-changes-header"),
    );

    const colorFrame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: true });
    expect(colorFrame).toContain("\u001B[38;2;224;175;104;48;2;10;10;10m●");
  });

  test("renders the newest active PR and preserves previous terminal PR history", () => {
    const task = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      repoId: "repo_bug_fixes",
      workspaceId: "workspace_bug_fixes",
      prs: [
        {
          provider: "github",
          owner: null,
          repo: null,
          number: 17,
          url: "https://github.com/example/repo/pull/17",
          title: null,
          status: "merged",
          draft: false,
          baseBranch: "main",
          headBranch: "craig/task_20260430_02",
          mergeable: false,
          mergeStateStatus: "UNKNOWN",
          reviewDecision: null,
          requiredChecks: [],
          comments: [],
          createdAt: null,
          updatedAt: null,
          mergedAt: "2026-05-06T00:00:00.000Z",
          lastSyncedAt: "2026-05-06T00:00:00.000Z",
          lastSyncedHeadSha: "oldsha",
        },
        {
          provider: "github",
          owner: null,
          repo: null,
          number: 42,
          url: "https://github.com/example/repo/pull/42",
          title: null,
          status: "open",
          draft: false,
          baseBranch: "main",
          headBranch: "agent/follow-up",
          mergeable: true,
          mergeStateStatus: "CLEAN",
          reviewDecision: null,
          requiredChecks: [],
          comments: [],
          createdAt: null,
          updatedAt: null,
          mergedAt: null,
          lastSyncedAt: "2026-05-06T01:00:00.000Z",
          lastSyncedHeadSha: "newsha",
        },
      ],
    });
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedRepoId: "repo_bug_fixes",
        selectedTaskId: task.id,
        selectedLeftItemId: `task:${task.id}`,
        focusedRegion: "inspector",
        inspectionMode: "review",
      },
      {
        workspaceRoot: "/tmp/craig",
        repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
        tasks: [task],
        inspection: null,
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: false });

    expect(frame).toContain("#42");
    expect(frame).toContain("main → agent/follow-up");
    expect(frame).toContain("+ 1 previous PR");
  });

  test("renders review guidance for failed and unknown checks", () => {
    const baseTask = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      repoId: "repo_bug_fixes",
      workspaceId: "workspace_bug_fixes",
      prs: [{
        provider: "github",
        owner: null,
        repo: null,
        number: 17,
        url: "https://github.com/example/repo/pull/17",
        title: null,
        status: "open",
        draft: false,
        baseBranch: "main",
        headBranch: "craig/task_20260430_02",
        mergeable: true,
        mergeStateStatus: "CLEAN",
        requiredChecks: [{ name: "ci", status: "failed", conclusion: "FAILURE" }],
        createdAt: null,
        updatedAt: null,
        mergedAt: null,
        lastSyncedAt: "2026-05-06T00:00:00.000Z",
        lastSyncedHeadSha: "abcdef123456",
      }],
    });
    const model = {
      workspaceRoot: "/tmp/craig",
      repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
      tasks: [baseTask],
      inspection: null,
    };
    const state = {
      ...createInitialShellState(null),
      selectedRepoId: "repo_bug_fixes",
      selectedTaskId: baseTask.id,
      selectedLeftItemId: `task:${baseTask.id}`,
      focusedRegion: "inspector" as const,
      inspectionMode: "review" as const,
    };

    const failed = renderMainShellFrame(MIN_VIEWPORT, buildShellData(state, model), { panelPolish: false, color: false });
    const unknownTask = {
      ...baseTask,
      prs: [{
        ...baseTask.prs[0]!,
        requiredChecks: [{ name: "coverage", status: "unknown" as const, conclusion: null }],
      }],
    };
    const unknown = renderMainShellFrame(
      MIN_VIEWPORT,
      buildShellData(state, { ...model, tasks: [unknownTask] }),
      { panelPolish: false, color: false },
    );

    expect(failed).toContain("✕ ci");
    expect(unknown).toContain("? coverage");
    expect(failed).not.toContain("Next:");
    expect(unknown).not.toContain("Next:");
  });

  test("renders distinct review header icons for missing, draft, merged, and closed PR states", () => {
    const baseTask = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      repoId: "repo_bug_fixes",
      workspaceId: "workspace_bug_fixes",
    });
    const model = {
      workspaceRoot: "/tmp/craig",
      repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
      tasks: [baseTask],
      inspection: null,
    };
    const state = {
      ...createInitialShellState(null),
      selectedRepoId: "repo_bug_fixes",
      selectedTaskId: baseTask.id,
      selectedLeftItemId: `task:${baseTask.id}`,
      focusedRegion: "inspector" as const,
      inspectionMode: "review" as const,
    };
    const renderTask = (task: typeof baseTask) => renderMainShellFrame(
      MIN_VIEWPORT,
      buildShellData(state, { ...model, tasks: [task] }),
      { panelPolish: false, color: false },
    );
    const renderTaskWithColor = (task: typeof baseTask) => renderMainShellFrame(
      MIN_VIEWPORT,
      buildShellData(state, { ...model, tasks: [task] }),
      { panelPolish: false, color: true },
    );

    const draftTask = {
      ...baseTask,
      prs: [{
        provider: "github" as const,
        owner: null,
        repo: null,
        number: 17,
        url: "https://github.com/example/repo/pull/17",
        title: null,
        status: "draft" as const,
        draft: true,
        baseBranch: null,
        headBranch: null,
        mergeable: false,
        mergeStateStatus: null,
        requiredChecks: [],
        createdAt: null,
        updatedAt: null,
        mergedAt: null,
        lastSyncedAt: null,
        lastSyncedHeadSha: null,
      }],
    };
    const mergedTask = {
      ...draftTask,
      prs: [{ ...draftTask.prs[0]!, status: "merged" as const, draft: false }],
    };
    const closedTask = {
      ...draftTask,
      prs: [{
        ...draftTask.prs[0]!,
        number: 18,
        status: "closed" as const,
        draft: false,
        mergeable: true,
        requiredChecks: [{ name: "ci", status: "success" as const, conclusion: "SUCCESS" }],
      }],
    };

    expect(renderTask(baseTask)).toContain("REVIEW  ○ ○");
    expect(renderTask(draftTask)).toContain("REVIEW   ○");
    expect(renderTask(mergedTask)).toContain("REVIEW   ✓");
    expect(renderTask(closedTask)).toContain("REVIEW   ○");
    expect(renderTaskWithColor(draftTask)).toContain("\u001B[38;2;86;95;137;48;2;10;10;10m");
    expect(renderTaskWithColor(closedTask)).toContain("\u001B[38;2;247;118;142;48;2;10;10;10m");
  });

  test("colors approved review text green in the merge status row", () => {
    const task = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      repoId: "repo_bug_fixes",
      workspaceId: "workspace_bug_fixes",
      prs: [{
        provider: "github" as const,
        owner: null,
        repo: null,
        number: 17,
        url: "https://github.com/example/repo/pull/17",
        title: null,
        status: "open" as const,
        draft: false,
        baseBranch: "main",
        headBranch: "craig/task_20260430_02",
        mergeable: true,
        mergeStateStatus: "CLEAN",
        reviewDecision: "APPROVED",
        requiredChecks: [{ name: "ci", status: "success" as const, conclusion: "SUCCESS" }],
        createdAt: null,
        updatedAt: null,
        mergedAt: null,
        lastSyncedAt: null,
        lastSyncedHeadSha: null,
      }],
    });
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedRepoId: "repo_bug_fixes",
        selectedTaskId: task.id,
        selectedLeftItemId: `task:${task.id}`,
        focusedRegion: "inspector",
        inspectionMode: "review",
      },
      {
        workspaceRoot: "/tmp/craig",
        repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
        tasks: [task],
        inspection: null,
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: true });

    expect(frame).toContain("merge ready · ");
    expect(frame).toContain("\u001B[38;2;158;206;106;48;2;10;10;10mreview approved");
  });

  test("keeps the PR readiness badge pending while CI is still running before surfacing required review as blocked", () => {
    const baseTask = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      repoId: "repo_bug_fixes",
      status: "pr_open",
      prs: [{
        provider: "github" as const,
        owner: null,
        repo: null,
        number: 17,
        url: "https://github.com/example/repo/pull/17",
        title: null,
        status: "open" as const,
        draft: false,
        baseBranch: null,
        headBranch: null,
        mergeable: true,
        mergeStateStatus: "REVIEW_REQUIRED",
        reviewDecision: "REVIEW_REQUIRED",
        requiredChecks: [{ name: "ci", status: "pending" as const, conclusion: null }],
        createdAt: null,
        updatedAt: null,
        mergedAt: null,
        lastSyncedAt: null,
        lastSyncedHeadSha: null,
      }],
    });
    const state = {
      ...createInitialShellState(null),
      selectedRepoId: "repo_bug_fixes",
      selectedTaskId: baseTask.id,
      selectedLeftItemId: `task:${baseTask.id}`,
      focusedRegion: "inspector" as const,
      inspectionMode: "review" as const,
    };
    const model = {
      workspaceRoot: "/tmp/craig",
      repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
      tasks: [baseTask],
      inspection: null,
    };
    const renderTask = (task: typeof baseTask) => renderMainShellFrame(
      MIN_VIEWPORT,
      buildShellData(state, { ...model, tasks: [task] }),
      { panelPolish: false, color: false },
    );

    const checksRunning = renderTask(baseTask);
    const checksPassed = renderTask({
      ...baseTask,
      prs: [{ ...baseTask.prs[0]!, requiredChecks: [{ name: "ci", status: "success" as const, conclusion: "SUCCESS" }] }],
    });

    expect(checksRunning).toContain("REVIEW   ●");
    expect(checksPassed).toContain("REVIEW   ✕");
  });

  test("renders all headers when navigating to review panel on a new single-repo task with no PTY tabs", () => {
    const task = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      repoId: "repo_bug_fixes",
      workspaceId: "ws_bug_fixes",
      ptyTabs: [],
    });
    const workspace = {
      id: "ws_bug_fixes",
      kind: "repo" as const,
      name: "bug-fixes",
      primaryRepoId: "repo_bug_fixes",
      branch: "main",
      status: "active" as const,
      linkedRepoIds: [],
      archivedAt: null,
      createdAt: "",
      updatedAt: "",
    };
    const model = {
      workspaceRoot: "/tmp/craig",
      workspaces: [workspace],
      repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
      tasks: [task],
      inspection: null,
    };
    const state = {
      ...createInitialShellState(null),
      selectedWorkspaceId: "ws_bug_fixes",
      selectedTaskId: task.id,
      selectedLeftItemId: `task:${task.id}`,
      focusedRegion: "inspector" as const,
      inspectionMode: "review" as const,
    };

    const frame = renderMainShellFrame(MIN_VIEWPORT, buildShellData(state, model), { panelPolish: false, color: false });

    expect(frame).toContain("CRAIG  |");
    expect(frame).toContain("WORKSPACES");
    expect(frame).toContain("FILES  REVIEW");
    expect(frame).toContain("craig/task_20260430_02");
  });

  test("renders the PTY terminal surface and terminal-mode hint", () => {
    const frame = renderMainShellFrame(
      MIN_VIEWPORT,
      getMockShellData({
        inputMode: "terminal",
        focusedRegion: "center",
        activeTab: "terminal",
        terminal: {
          status: "running",
          backend: "xterm",
          rows: [
            { segments: [{ text: "$ pwd" }] },
            { segments: [{ text: "/home/developer/workspaces/craig/boston-v2" }] },
          ],
          error: null,
        },
      }),
      { panelPolish: false, color: false },
    );

    expect(frame).toContain("xterm · TERMINAL  task_20260430_02");
    expect(frame).toContain("TERMINAL   ↑↓/PgUp/PgDn scroll   Ctrl+] return to control");
    expect(frame).toContain("$ pwd");
    expect(frame).toContain("/home/developer/workspaces/");
    expect(frame).not.toContain("terminal ▸ terminal mode");
  });

  test("wraps rendered PTY URLs with terminal hyperlinks", () => {
    const frame = renderMainShellFrame(
      MIN_VIEWPORT,
      getMockShellData({
        inputMode: "terminal",
        focusedRegion: "center",
        activeTab: "terminal",
        terminal: {
          status: "running",
          rows: [
            { segments: [{ text: "Open https://x.io/17." }] },
          ],
          error: null,
        },
      }),
      { panelPolish: false },
    );

    expect(frame).toContain("\u001B]8;;https://x.io/17\u001B\\https://x.io/17\u001B]8;;\u001B\\.");
  });

  test("renders the attach hint using concrete agent tab ids", () => {
    const task = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      repoId: "repo_bug_fixes",
      workspaceId: "workspace_bug_fixes",
    });
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedRepoId: "repo_bug_fixes",
        selectedTaskId: task.id,
        selectedLeftItemId: `task:${task.id}`,
        selectedPtyTabId: "task_20260430_02:agent",
        activeTab: "task_20260430_02:agent",
        focusedRegion: "center",
      },
      {
        workspaceRoot: "/tmp/craig",
        repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
        tasks: [task],
        inspection: null,
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: false });

    expect(frame).toContain("Press Enter on the AGENT tab");
    expect(frame).not.toContain("Press Enter on the TERMINAL tab");
  });

  test("renders runner-specific agent tab ids as attached PTY surfaces", () => {
    const task = buildTaskRecord("/tmp/craig", {
      id: "task_20260430_02",
      repoId: "repo_bug_fixes",
      workspaceId: "workspace_bug_fixes",
      ptyTabs: [{
        id: "task_20260430_02:cursor",
        kind: "agent",
        runner: "cursor",
        title: "Cursor",
        command: ["cursor-agent"],
        createdAt: "2026-05-04T00:00:00.000Z",
        updatedAt: "2026-05-04T00:00:00.000Z",
      }],
      selectedPtyTabId: "task_20260430_02:cursor",
    });
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        inputMode: "terminal",
        selectedRepoId: "repo_bug_fixes",
        selectedTaskId: task.id,
        selectedLeftItemId: `task:${task.id}`,
        selectedPtyTabId: "task_20260430_02:cursor",
        activeTab: "task_20260430_02:cursor",
        focusedRegion: "center",
        terminal: {
          status: "running",
          rows: [{ segments: [{ text: "cursor session attached" }] }],
          error: null,
        },
      },
      {
        workspaceRoot: "/tmp/craig",
        repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
        tasks: [task],
        inspection: null,
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: false });

    expect(frame).toContain("cursor session attached");
    expect(frame).not.toContain("Press Enter to attach this PTY-backed agent session.");
  });

  test("renders recoverable PTY startup errors", () => {
    const frame = renderMainShellFrame(
      MIN_VIEWPORT,
      getMockShellData({
        activeTab: "terminal",
        terminal: {
          status: "failed",
          rows: [],
          error: "node-pty native module did not load",
        },
      }),
      { panelPolish: false, color: false },
    );

    expect(frame).toContain("terminal ▸ PTY unavailable");
    expect(frame).toContain("node-pty native module did not load");
    expect(frame).toContain("Fix the native dependency setup");
  });

  test("renders styled terminal emulator rows without breaking panel output", () => {
    const frame = renderMainShellFrame(
      MIN_VIEWPORT,
      getMockShellData({
        inputMode: "terminal",
        focusedRegion: "center",
        activeTab: "terminal",
        terminal: {
          status: "running",
          rows: [{ segments: [{ text: "green", style: { fg: "0dbc79" } }] }],
          error: null,
        },
      }),
      { panelPolish: false, color: true },
    );

    expect(frame).toContain("green");
    expect(frame).toContain("\u001B[38;2;13;188;121");
    expect(frame).not.toContain("terminal ▸ terminal mode");
    expect(frame).toContain("CONTEXT");
  });

  test("preserves full-width terminal background rows for PTY surfaces", () => {
    const frame = renderMainShellFrame(
      MIN_VIEWPORT,
      getMockShellData({
        inputMode: "terminal",
        focusedRegion: "center",
        activeTab: "agent",
        terminal: {
          status: "running",
          rows: [{ segments: [{ text: "> prompt", style: { fg: "e5e5e5", bg: "2a2a2a" } }, { text: " " }] }],
          error: null,
        },
      }),
      { panelPolish: false, color: true },
    );

    const promptLine = frame.split("\n").find((line) => line.includes("> prompt"));
    expect(frame).toContain("> prompt");
    expect(promptLine).toBeDefined();
    expect(promptLine!).toContain("48;2;42;42;42m ");
  });

  test("renders PTY rows with a small horizontal gutter", () => {
    const frame = renderMainShellFrame(
      MIN_VIEWPORT,
      getMockShellData({
        inputMode: "terminal",
        focusedRegion: "center",
        activeTab: "agent",
        terminal: {
          status: "running",
          rows: [{ segments: [{ text: "gutter check" }] }],
          error: null,
        },
      }),
      { panelPolish: false, color: false },
    );

    expect(frame).toContain("  gutter check");
    expect(frame).not.toContain("agent ▸ terminal mode");
  });

  test("clips guttered PTY rows to the physical frame width", () => {
    const frame = renderMainShellFrame(
      MIN_VIEWPORT,
      getMockShellData({
        inputMode: "terminal",
        focusedRegion: "center",
        activeTab: "agent",
        terminal: {
          status: "running",
          rows: [{ segments: [{ text: "x".repeat(MIN_VIEWPORT.width) }] }],
          error: null,
        },
      }),
      { panelPolish: false, color: false },
    );

    expect(frame.split("\n").every((line) => line.length <= MIN_VIEWPORT.width)).toBe(true);
  });

  test("clips wide PTY rows to the physical frame width", () => {
    const frame = renderMainShellFrame(
      MIN_VIEWPORT,
      getMockShellData({
        inputMode: "terminal",
        focusedRegion: "center",
        activeTab: "agent",
        terminal: {
          status: "running",
          rows: [{ segments: [{ text: "Trust this workspace? " + "界".repeat(MIN_VIEWPORT.width) }] }],
          error: null,
        },
      }),
      { panelPolish: false, color: false },
    );

    expect(frame.split("\n").every((line) => displayWidth(line) <= MIN_VIEWPORT.width)).toBe(true);
    expect(frame.split("\n")[0]).toContain("CRAIG");
  });

  test("renders project workspace left panel with icon, task rows, and repo summary", () => {
    const task = buildTaskRecord("/tmp/craig", {
      id: "task_proj_01",
      title: "scaffold api",
      type: "project",
      repoId: "repo_projects",
      workspaceId: "ws_projects",
    });
    const workspace = {
      id: "ws_projects",
      kind: "project" as const,
      name: "projects",
      primaryRepoId: "repo_projects",
      rootPath: "/tmp/projects",
      discoveredRepoIds: ["repo_alpha", "repo_beta", "repo_gamma"],
      branch: "project",
      status: "active" as const,
      linkedRepoIds: ["repo_alpha", "repo_beta", "repo_gamma"],
      archivedAt: null,
      createdAt: "",
      updatedAt: "",
    };
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedWorkspaceId: "ws_projects",
        selectedTaskId: task.id,
        selectedLeftItemId: `task:${task.id}`,
        focusedRegion: "tasks",
      },
      {
        workspaceRoot: "/tmp/projects",
        workspaces: [workspace],
        repos: [
          { id: "repo_alpha", name: "alpha", rootPath: "/tmp/projects/alpha", defaultBranch: "main", createdAt: "", updatedAt: "" },
          { id: "repo_beta", name: "beta", rootPath: "/tmp/projects/beta", defaultBranch: "main", createdAt: "", updatedAt: "" },
          { id: "repo_gamma", name: "gamma", rootPath: "/tmp/projects/gamma", defaultBranch: "main", createdAt: "", updatedAt: "" },
        ],
        tasks: [task],
        inspection: null,
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: false });

    expect(frame).toContain("WORKSPACES");
    expect(frame).toContain("≡ projects");
    expect(frame).toContain("scaffold api");
    expect(frame).toContain("Repos (3)");
    expect(frame).toContain("· alpha");
    expect(frame).toContain("· beta");
    expect(frame).toContain("+ New Project Task");
    expect(frame).not.toContain("+ New Task");
  });

  test("renders only changed or PR-bearing repos in a project task review panel", () => {
    const makeTarget = (repoId: string, status: "ready" | "unavailable"): ProjectTaskRepoTarget => ({
      repoId,
      branch: `craig/proj_01/${repoId}`,
      repoRoot: `/tmp/projects/${repoId}`,
      worktreePath: `/tmp/craig/.craig/worktrees/proj_01/${repoId}`,
      status,
      failureReason: status === "unavailable" ? "checkout failed" : null,
      checks: { source: { type: "repo_config", path: ".craig/config.json" }, lastRunAt: null, status: "not_run", commands: [], results: [] },
      lastCommit: null,
      pullRequest: {
        provider: "github",
        number: repoId === "repo_alpha" ? 12 : null,
        url: repoId === "repo_alpha" ? "https://github.com/example/alpha/pull/12" : null,
        baseBranch: null,
        headBranch: null,
        status: repoId === "repo_alpha" ? "open" : null,
        mergeable: repoId === "repo_alpha",
        mergeStateStatus: null,
        requiredChecks: repoId === "repo_alpha" ? [{ name: "ci", status: "success", conclusion: "SUCCESS" }] : [],
        lastSyncedAt: repoId === "repo_alpha" ? "2026-05-04T00:00:00.000Z" : null,
        lastSyncedHeadSha: null,
      },
      cleanup: { worktreeRemovedAt: null, preservedWorktree: false, warning: null },
    });
    const task = buildTaskRecord("/tmp/projects", {
      id: "task_proj_01",
      title: "scaffold api",
      type: "project",
      repoId: "repo_projects",
      workspaceId: "ws_projects",
      repoTargets: [
        makeTarget("repo_alpha", "ready"),
        makeTarget("repo_beta", "ready"),
        makeTarget("repo_gamma", "unavailable"),
      ],
    });
    const workspace = {
      id: "ws_projects",
      kind: "project" as const,
      name: "projects",
      primaryRepoId: "repo_projects",
      rootPath: "/tmp/projects",
      discoveredRepoIds: ["repo_alpha", "repo_beta", "repo_gamma"],
      branch: "project",
      status: "active" as const,
      linkedRepoIds: ["repo_alpha", "repo_beta", "repo_gamma"],
      archivedAt: null,
      createdAt: "",
      updatedAt: "",
    };
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedWorkspaceId: "ws_projects",
        selectedTaskId: task.id,
        selectedLeftItemId: `task:${task.id}`,
        focusedRegion: "inspector",
        inspectionMode: "review",
      },
      {
        workspaceRoot: "/tmp/projects",
        workspaces: [workspace],
        repos: [
          { id: "repo_alpha", name: "alpha", rootPath: "/tmp/projects/alpha", defaultBranch: "main", createdAt: "", updatedAt: "" },
          { id: "repo_beta", name: "beta", rootPath: "/tmp/projects/beta", defaultBranch: "main", createdAt: "", updatedAt: "" },
          { id: "repo_gamma", name: "gamma", rootPath: "/tmp/projects/gamma", defaultBranch: "main", createdAt: "", updatedAt: "" },
        ],
        tasks: [task],
        inspection: projectInspectionFixture(task.id, "repo_beta/src/app.ts"),
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: false });
    const taskRow = data.leftTree.find((row) => row.taskId === "task_proj_01");
    const modeRow = data.rightInspection?.rows.find((row) => row.id === "inspection-mode");
    const reviewRows = data.rightInspection?.rows ?? [];

    expect(frame).toContain("FILES  REVIEW");
    expect(frame).toContain("#12");
    expect(frame).toContain("✓ ci");
    expect(reviewRows.some((row) => row.id === "project-review:repo_alpha")).toBe(true);
    expect(reviewRows.some((row) => row.id === "project-review:repo_beta")).toBe(true);
    expect(reviewRows.some((row) => row.id === "project-review:repo_gamma")).toBe(false);
    expect(frame).not.toContain("checkout faile");
    expect(taskRow?.prBadge?.map((segment) => segment.text).join("")).toContain("✓");
    expect(modeRow?.segments?.map((segment) => segment.text).join("")).toContain("✓");
    expect(frame).not.toContain("P create pr");
    expect(frame).not.toContain("M merge");
  });

  test("renders previous PR history for each project repo target", () => {
    const alpha = makeProjectReviewTarget("repo_alpha", "craig/proj_01/alpha", 12);
    const beta = makeProjectReviewTarget("repo_beta", "craig/proj_01/beta");
    const task = buildTaskRecord("/tmp/projects", {
      id: "task_proj_01",
      title: "scaffold api",
      type: "project",
      repoId: "repo_projects",
      workspaceId: "ws_projects",
      repoTargets: [alpha, beta],
      prs: [
        makeProjectHistoryPr("alpha", 8, "merged", "craig/proj_01/alpha-runtime"),
        makeProjectHistoryPr("alpha", 12, "open", alpha.branch),
        makeProjectHistoryPr("beta", 9, "merged", "craig/proj_01/beta-runtime"),
      ],
    });
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedWorkspaceId: "ws_projects",
        selectedTaskId: task.id,
        selectedLeftItemId: `task:${task.id}`,
        selectedProjectTargetId: "repo_beta",
        focusedRegion: "inspector",
        inspectionMode: "review",
      },
      {
        workspaceRoot: "/tmp/projects",
        workspaces: [{
          id: "ws_projects",
          kind: "project",
          name: "projects",
          primaryRepoId: "repo_projects",
          rootPath: "/tmp/projects",
          discoveredRepoIds: ["repo_alpha", "repo_beta"],
          branch: "project",
          status: "active",
          linkedRepoIds: ["repo_alpha", "repo_beta"],
          archivedAt: null,
          createdAt: "",
          updatedAt: "",
        }],
        repos: [
          { id: "repo_alpha", name: "alpha", rootPath: "/tmp/projects/alpha", defaultBranch: "main", createdAt: "", updatedAt: "" },
          { id: "repo_beta", name: "beta", rootPath: "/tmp/projects/beta", defaultBranch: "main", createdAt: "", updatedAt: "" },
        ],
        tasks: [task],
        inspection: null,
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: false });
    const reviewRows = data.rightInspection?.rows ?? [];

    expect(reviewRows.some((row) => row.id === "project-review:repo_alpha")).toBe(true);
    expect(reviewRows.some((row) => row.id === "project-review:repo_beta")).toBe(true);
    expect(frame).toContain("craig/proj_01/beta");
    expect(frame).toContain("+ 1 previous PR");
  });

  test("keeps project review rollups green for merged child PRs with stale review metadata", () => {
    const makeMergedTarget = (repoId: string, number: number): ProjectTaskRepoTarget => ({
      repoId,
      branch: `craig/proj_01/${repoId}`,
      repoRoot: `/tmp/projects/${repoId}`,
      worktreePath: `/tmp/craig/.craig/worktrees/proj_01/${repoId}`,
      status: "ready",
      failureReason: null,
      checks: { source: { type: "repo_config", path: ".craig/config.json" }, lastRunAt: null, status: "not_run", commands: [], results: [] },
      lastCommit: null,
      pullRequest: {
        provider: "github",
        number,
        url: `https://github.com/example/${repoId}/pull/${number}`,
        baseBranch: null,
        headBranch: null,
        status: "merged",
        mergeable: false,
        mergeStateStatus: "REVIEW_REQUIRED",
        reviewDecision: "REVIEW_REQUIRED",
        requiredChecks: [{ name: "ci", status: "success", conclusion: "SUCCESS" }],
        lastSyncedAt: "2026-05-04T00:00:00.000Z",
        lastSyncedHeadSha: null,
      },
      cleanup: { worktreeRemovedAt: null, preservedWorktree: false, warning: null },
    });
    const task = buildTaskRecord("/tmp/projects", {
      id: "task_proj_01",
      title: "scaffold api",
      type: "project",
      repoId: "repo_projects",
      workspaceId: "ws_projects",
      repoTargets: [makeMergedTarget("repo_alpha", 12), makeMergedTarget("repo_beta", 13)],
    });
    const workspace = {
      id: "ws_projects",
      kind: "project" as const,
      name: "projects",
      primaryRepoId: "repo_projects",
      rootPath: "/tmp/projects",
      discoveredRepoIds: ["repo_alpha", "repo_beta"],
      branch: "project",
      status: "active" as const,
      linkedRepoIds: ["repo_alpha", "repo_beta"],
      archivedAt: null,
      createdAt: "",
      updatedAt: "",
    };
    const data = buildShellData(
      {
        ...createInitialShellState(null),
        selectedWorkspaceId: "ws_projects",
        selectedTaskId: task.id,
        selectedLeftItemId: `task:${task.id}`,
        focusedRegion: "inspector",
        inspectionMode: "review",
      },
      {
        workspaceRoot: "/tmp/projects",
        workspaces: [workspace],
        repos: [
          { id: "repo_alpha", name: "alpha", rootPath: "/tmp/projects/alpha", defaultBranch: "main", createdAt: "", updatedAt: "" },
          { id: "repo_beta", name: "beta", rootPath: "/tmp/projects/beta", defaultBranch: "main", createdAt: "", updatedAt: "" },
        ],
        tasks: [task],
        inspection: null,
      },
    );

    const frame = renderMainShellFrame(MIN_VIEWPORT, data, { panelPolish: false, color: false });
    const taskRow = data.leftTree.find((row) => row.taskId === "task_proj_01");
    const modeRow = data.rightInspection?.rows.find((row) => row.id === "inspection-mode");

    expect(taskRow?.prBadge?.map((segment) => segment.text).join("")).toContain(" ✓");
    expect(modeRow?.segments?.map((segment) => segment.text).join("")).toContain(" ✓");
    expect(frame).toContain("alpha");
    expect(frame).toContain(" ✓");
    expect(frame).not.toContain(" ●");
  });

  test("renders PTY rows without reapplying Craig center-pane colors after ANSI resets", () => {
    const frame = renderMainShellFrame(
      MIN_VIEWPORT,
      getMockShellData({
        inputMode: "terminal",
        focusedRegion: "center",
        activeTab: "agent",
        terminal: {
          status: "running",
          rows: [{ segments: [{ text: "codex", style: { fg: "29b8db" } }, { text: " output" }] }],
          error: null,
        },
      }),
      { panelPolish: false, color: true },
    );

    const promptLine = frame
      .split("\n")
      .find((line) => line.includes("\u001B[38;2;41;184;219;48;2;10;10;10mcodex"));

    expect(promptLine).toBeDefined();
    expect(promptLine).toContain("\u001B[38;2;41;184;219;48;2;10;10;10mcodex");
    expect(promptLine).not.toContain(
      "\u001B[38;2;230;230;230;48;2;10;10;10m\u001B[38;2;41;184;219m",
    );
    expect(promptLine).not.toContain(
      "\u001B[0m\u001B[38;2;230;230;230;48;2;10;10;10m output",
    );
  });
});

function makeProjectReviewTarget(
  repoId: string,
  branch: string,
  pullRequestNumber: number | null = null,
): ProjectTaskRepoTarget {
  const repository = repoId.replace(/^repo_/, "");
  return {
    repoId,
    branch,
    repoRoot: `/tmp/projects/${repository}`,
    worktreePath: `/tmp/craig/.craig/worktrees/proj_01/${repository}`,
    status: "ready",
    failureReason: null,
    checks: { source: { type: "repo_config", path: ".craig/config.json" }, lastRunAt: null, status: "not_run", commands: [], results: [] },
    lastCommit: null,
    pullRequest: {
      provider: "github",
      owner: "example",
      repo: repository,
      number: pullRequestNumber,
      url: pullRequestNumber ? `https://github.com/example/${repository}/pull/${pullRequestNumber}` : null,
      baseBranch: pullRequestNumber ? "main" : null,
      headBranch: pullRequestNumber ? branch : null,
      status: pullRequestNumber ? "open" : null,
      mergeable: Boolean(pullRequestNumber),
      mergeStateStatus: pullRequestNumber ? "CLEAN" : null,
      requiredChecks: [],
      lastSyncedAt: pullRequestNumber ? "2026-05-04T00:00:00.000Z" : null,
      lastSyncedHeadSha: null,
    },
    cleanup: { worktreeRemovedAt: null, preservedWorktree: false, warning: null },
  };
}

function makeProjectHistoryPr(
  repository: string,
  number: number,
  status: "open" | "merged",
  headBranch: string,
): TaskPR {
  return {
    provider: "github",
    owner: "example",
    repo: repository,
    number,
    url: `https://github.com/example/${repository}/pull/${number}`,
    title: null,
    status,
    draft: false,
    baseBranch: "main",
    headBranch,
    mergeable: status === "open",
    mergeStateStatus: status === "open" ? "CLEAN" : "UNKNOWN",
    reviewDecision: null,
    requiredChecks: [],
    comments: [],
    createdAt: null,
    updatedAt: null,
    mergedAt: status === "merged" ? "2026-05-03T00:00:00.000Z" : null,
    lastSyncedAt: "2026-05-04T00:00:00.000Z",
    lastSyncedHeadSha: null,
  };
}

function displayWidth(value: string): number {
  let width = 0;
  for (const character of Array.from(value)) {
    width += characterWidth(character);
  }

  return width;
}

function characterWidth(character: string): number {
  const codePoint = character.codePointAt(0);
  if (codePoint === undefined) {
    return 0;
  }

  if (codePoint === 0 || codePoint < 32 || (codePoint >= 0x7f && codePoint < 0xa0)) {
    return 0;
  }

  if (
    (codePoint >= 0x0300 && codePoint <= 0x036f) ||
    (codePoint >= 0x1ab0 && codePoint <= 0x1aff) ||
    (codePoint >= 0x1dc0 && codePoint <= 0x1dff) ||
    (codePoint >= 0x20d0 && codePoint <= 0x20ff) ||
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f)
  ) {
    return 0;
  }

  if (
    codePoint >= 0x1100 && (
      codePoint <= 0x115f ||
      codePoint === 0x2329 ||
      codePoint === 0x232a ||
      (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
      (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
      (codePoint >= 0xff00 && codePoint <= 0xff60) ||
      (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
      (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
      (codePoint >= 0x20000 && codePoint <= 0x3fffd)
    )
  ) {
    return 2;
  }

  return 1;
}

describe("file search in inspection panel", () => {
  const task = buildTaskRecord("/tmp/craig", {
    id: "task_20260430_02",
    repoId: "repo_bug_fixes",
    workspaceId: "workspace_bug_fixes",
  });
  const model = {
    workspaceRoot: "/tmp/craig",
    repos: [{ id: "repo_bug_fixes", name: "bug-fixes", rootPath: "/tmp/craig", defaultBranch: "main", createdAt: "", updatedAt: "" }],
    tasks: [task],
    inspection: inspectionFixture({}),
  };
  const baseState = {
    ...createInitialShellState(null),
    selectedRepoId: "repo_bug_fixes",
    selectedTaskId: task.id,
    selectedLeftItemId: `task:${task.id}`,
    activeTab: "inspection" as const,
    inspectionMode: "files" as const,
    focusedRegion: "inspector" as const,
  };

  test("footer shows / search hint when search is inactive", () => {
    const data = buildShellData(baseState, model);
    expect(data.footerText).toContain("/ search");
  });

  test("footer shows active query when search is active", () => {
    const data = buildShellData({ ...baseState, fileSearchQuery: "app" }, model);
    expect(data.footerText).toContain("Search: app");
    expect(data.footerText).not.toContain("/ search");
  });

  test("file tree rows are filtered by active query", () => {
    const data = buildShellData({ ...baseState, fileSearchQuery: "app" }, model);
    const inspectionRows = data.rightInspection?.rows ?? [];
    const fileRows = inspectionRows.filter((r) => r.id !== "file-search" && !r.id.startsWith("mode-"));
    expect(fileRows.some((r) => r.id === "src/app.ts")).toBe(true);
    expect(fileRows.some((r) => r.id === "src")).toBe(false);
  });

  test("non-matching files are hidden when query is active", () => {
    const data = buildShellData({ ...baseState, fileSearchQuery: "README" }, model);
    const inspectionRows = data.rightInspection?.rows ?? [];
    expect(inspectionRows.some((r) => r.id === "src/app.ts")).toBe(false);
  });

  test("search header row appears when query is active", () => {
    const data = buildShellData({ ...baseState, fileSearchQuery: "src" }, model);
    const inspectionRows = data.rightInspection?.rows ?? [];
    expect(inspectionRows.some((r) => r.id === "file-search")).toBe(true);
  });

  test("no search header row when query is null", () => {
    const data = buildShellData(baseState, model);
    const inspectionRows = data.rightInspection?.rows ?? [];
    expect(inspectionRows.some((r) => r.id === "file-search")).toBe(false);
  });
});

describe("workspace browser search", () => {
  const browserEntries = [
    { name: "projects", path: "/home/user/projects", kind: "directory" as const },
    { name: "craig", path: "/home/user/craig", kind: "repo" as const },
    { name: "dotfiles", path: "/home/user/dotfiles", kind: "repo" as const },
  ];

  test("center transcript shows query line when browser search is active", () => {
    const state = {
      ...createInitialShellState(null),
      workspaceBrowser: { cwd: "/home/user", entries: browserEntries, selectedIndex: 0, query: "dot", error: null },
    };
    const data = buildShellData(state, { workspaceRoot: "/home/user", repos: [], tasks: [], inspection: null });
    const transcript = data.centerTranscript.map((l) => l.text).join("\n");
    expect(transcript).toContain("Search: dot");
  });

  test("center transcript shows only filtered entries when search is active", () => {
    const state = {
      ...createInitialShellState(null),
      workspaceBrowser: { cwd: "/home/user", entries: browserEntries, selectedIndex: 0, query: "dot", error: null },
    };
    const data = buildShellData(state, { workspaceRoot: "/home/user", repos: [], tasks: [], inspection: null });
    const transcript = data.centerTranscript.map((l) => l.text).join("\n");
    expect(transcript).toContain("dotfiles");
    expect(transcript).not.toContain("craig");
    expect(transcript).not.toContain("projects");
  });

  test("footer shows active query when browser search is active", () => {
    const state = {
      ...createInitialShellState(null),
      workspaceBrowser: { cwd: "/home/user", entries: browserEntries, selectedIndex: 0, query: "cr", error: null },
    };
    const data = buildShellData(state, { workspaceRoot: "/home/user", repos: [], tasks: [], inspection: null });
    expect(data.footerText).toContain("Search: cr");
  });

  test("footer shows / search hint when browser search is inactive", () => {
    const state = {
      ...createInitialShellState(null),
      workspaceBrowser: { cwd: "/home/user", entries: browserEntries, selectedIndex: 0, query: null, error: null },
    };
    const data = buildShellData(state, { workspaceRoot: "/home/user", repos: [], tasks: [], inspection: null });
    expect(data.footerText).toContain("/ search");
  });
});

function inspectionFixture(input: { selectedFilePath?: string | null; selectedDiffPath?: string | null }): TaskLocalInspection {
  return {
    taskId: "task_20260430_02",
    fileRows: [
      { kind: "directory", path: "src", depth: 0, label: "src" },
      { kind: "file", path: "src/app.ts", depth: 1, label: "app.ts" },
    ],
    filePaths: ["src/app.ts"],
    diffRows: [
      { group: "staged", path: "README.md", status: "M", additions: 1, deletions: 0 },
      { group: "unstaged", path: "src/app.ts", status: "M", additions: 2, deletions: 1 },
    ],
    diffPaths: ["README.md", "src/app.ts"],
    diffContents: {
      "README.md": {
        path: "README.md",
        status: "ready",
        title: "README.md",
        lines: [
          "staged",
          "diff --git a/README.md b/README.md",
          "@@ -1 +1 @@",
          "+after staged",
        ],
        byteLength: 60,
      },
      "src/app.ts": {
        path: "src/app.ts",
        status: "ready",
        title: "src/app.ts",
        lines: [
          "unstaged",
          "diff --git a/src/app.ts b/src/app.ts",
          "@@ -1,2 +1,2 @@",
          "-export const app = false;",
          "+export const app = true;",
          " // after unstaged",
          " export function run() {",
          "   return app;",
          " }",
        ],
        byteLength: 80,
      },
    },
    selectedFilePath: input.selectedFilePath ?? null,
    selectedDiffPath: input.selectedDiffPath ?? null,
    selectedFile: {
      path: input.selectedFilePath ?? null,
      status: "ready",
      title: input.selectedFilePath ?? "No file selected",
      lines: [
        "export const app = true;",
        "const label = \"Craig\";",
        "export function run() {",
        "  return label;",
        "}",
      ],
      byteLength: 24,
    },
    selectedDiff: {
      path: input.selectedDiffPath ?? null,
      status: "ready",
      title: input.selectedDiffPath ?? "No diff selected",
      lines: [
        "unstaged",
        "diff --git a/src/app.ts b/src/app.ts",
        "@@ -1,2 +1,2 @@",
        "-export const app = false;",
        "+export const app = true;",
        " // after unstaged",
        " export function run() {",
        "   return app;",
        " }",
      ],
      byteLength: 80,
    },
    error: null,
  };
}

function projectInspectionFixture(taskId: string, changedPath: string): TaskLocalInspection {
  return {
    taskId,
    fileRows: [],
    filePaths: [changedPath],
    diffRows: [{ group: "unstaged", path: changedPath, status: "M", additions: 1, deletions: 0 }],
    diffPaths: [changedPath],
    diffContents: {},
    selectedFilePath: null,
    selectedDiffPath: changedPath,
    selectedFile: { path: null, status: "empty", title: "No file selected", lines: [], byteLength: null },
    selectedDiff: { path: changedPath, status: "ready", title: changedPath, lines: [], byteLength: 0 },
    error: null,
  };
}
