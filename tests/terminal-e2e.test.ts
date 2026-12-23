import { listTaskCreateOperations } from "../src/domain/runtime/task-create/store.js";
import { stripVTControlCharacters } from "node:util";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, test, vi } from "vitest";
import { spawn, type IPty } from "node-pty";
import XtermHeadless from "@xterm/headless";

import { createCraigState, createGitRepo, writeRepoRecord, writeTaskRecord } from "./test-helpers.js";
import { runCommand } from "../src/shared/exec.js";
import { getCraigPaths } from "../src/state/craig-paths.js";
import { createDaemonPtyRuntime, requestDaemonShutdown, servePtyDaemon } from "../src/ui/pty/daemon.js";
import { resolveExecutablePath } from "../src/shared/command-path.js";
import { configService } from "../src/domain/config/index.js";
import { createPlan } from "../src/shell/fury-runtime.js";
import { readFuryApproval, listFuryRuns } from "../src/domain/orchestration/index.js";
import { taskService } from "../src/domain/task/index.js";
import { createChildTaskAndSession } from "../src/shell/delegation.js";
import { stopFixtureRuntimes } from "./runtime-fixtures.js";
import { ensureTaskCapabilities } from "../src/domain/orchestration/index.js";

function withoutAgentContext(workspaceRoot: string): Record<string, string | undefined> {
  const environment: Record<string, string | undefined> = { ...process.env, CRAIG_RUNTIME_CACHE: join(workspaceRoot, "runtime-cache") };
  delete environment.CRAIG_AGENT_CAPABILITY;
  delete environment.CRAIG_AGENT_TAB_ID;
  delete environment.CRAIG_TASK_ID;
  delete environment.CRAIG_WORKSPACE_ROOT;
  return environment;
}

async function createAgentFixture(ghosttyTerminal: boolean) {
  const repoRoot = process.cwd();
  const workspaceRoot = await mkdtemp(join(tmpdir(), "craig-terminal-agent-")).then((value) => realpath(value));
  const paths = await createCraigState(workspaceRoot, ["task_20260430_02"]);
  const sourceRepo = join(workspaceRoot, "repo-a");
  await mkdir(sourceRepo);
  const timestamp = new Date().toISOString();
  await writeRepoRecord(workspaceRoot, {
    id: "repo_a", name: "repo-a", rootPath: sourceRepo, defaultBranch: "main", createdAt: timestamp, updatedAt: timestamp,
  }, {
    id: "workspace_repo_a", primaryRepoId: "repo_a", branch: "main", status: "active", linkedRepoIds: [], archivedAt: null, createdAt: timestamp, updatedAt: timestamp,
  });
  await writeTaskRecord(workspaceRoot, {
    id: "task_20260430_02", repoId: "repo_a", workspaceId: "workspace_repo_a", repoRoot: sourceRepo, worktreePath: sourceRepo,
    selectedPtyTabId: "task_20260430_02:agent",
  });
  await configService.save(paths, { previews: { ghosttyTerminal }, runners: { codex: { path: join(workspaceRoot, "codex") } } });
  await writeLeftPaneTaskUiState(workspaceRoot);
  return { repoRoot, workspaceRoot, paths, sourceRepo };
}

describe("Craig terminal mode E2E", () => {
  test.each([false, true])("Ctrl+C exits the agent into a worktree shell (Ghostty: %s)", async (ghosttyTerminal) => {
    const { repoRoot, workspaceRoot, paths, sourceRepo } = await createAgentFixture(ghosttyTerminal);
    const agent = join(workspaceRoot, "codex");
    await writeFile(agent, `#!/usr/bin/env node
      process.stdin.setRawMode(true);
      process.stdin.on("data", chunk => {
        if (chunk.includes(3)) process.exit(0);
      });
      console.log("agent_ready_for_interrupt");
    `);
    await chmod(agent, 0o755);
    const shell = join(workspaceRoot, "test-shell");
    await writeFile(shell, '#!/bin/sh\nexport PS1="shell_ready> "\nexec /bin/sh -i\n', { mode: 0o755 });
    const output = new PtyOutputBuffer();
    const child = spawn(resolveTestTsxBin(repoRoot), [resolve(repoRoot, "src/cli.ts"), "--workspace-root", workspaceRoot], {
      cwd: workspaceRoot, cols: 120, rows: 36,
      env: { ...withoutAgentContext(workspaceRoot), CI: "", TERM: "xterm-256color", SHELL: shell, PATH: `${workspaceRoot}:${process.env.PATH ?? ""}` },
    });
    output.connect(child);
    try {
      await output.waitFor("> Resume workspace", 15_000); child.write("\r");
      await output.waitFor("test task"); child.write("\r");
      await output.waitFor("agent_ready_for_interrupt");
      child.write("\x03");
      await output.waitFor("shell_ready>");
      child.write("pwd > shell-cwd\r");
      await waitForFileText(join(sourceRepo, "shell-cwd"), sourceRepo, 5000);
      child.write("exit\r");
      await output.waitFor("[process exited 0]");
    } finally {
      child.kill();
      await stopFixtureRuntimes(paths, join(workspaceRoot, "runtime-cache"));
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  }, 45_000);

  test.each([false, true])("pastes a large input burst without truncation (Ghostty: %s)", async (ghosttyTerminal) => {
    const { repoRoot, workspaceRoot, paths } = await createAgentFixture(ghosttyTerminal);
    const inputFile = join(workspaceRoot, "received-input");
    const agent = join(workspaceRoot, "codex");
    await writeFile(agent, `#!/usr/bin/env node
      const fs = require("node:fs");
      process.stdin.setRawMode(true);
      let received = "";
      process.stdin.on("data", chunk => {
        fs.appendFileSync(${JSON.stringify(inputFile)}, chunk);
        received += chunk.toString();
        if (received.endsWith("__paste_complete__")) process.stdout.write("\\x1b[?2004h");
      });
      process.stdout.write("paste_receiver_ready\\r\\n");
      process.stdin.resume();
    `);
    await chmod(agent, 0o755);

    const output = new PtyOutputBuffer();
    const child = spawn(resolveTestTsxBin(repoRoot), [resolve(repoRoot, "src/cli.ts"), "--workspace-root", workspaceRoot], {
      cwd: workspaceRoot, cols: 120, rows: 36,
      env: { ...withoutAgentContext(workspaceRoot), CI: "", TERM: "xterm-256color", PATH: `${workspaceRoot}:${process.env.PATH ?? ""}` },
    });
    output.connect(child);
    try {
      await output.waitFor("> Resume workspace", 15_000); child.write("\r");
      await output.waitFor("test task"); child.write("\r");
      await output.waitFor("paste_receiver_ready");
      expect(output.bracketedPaste).toBe(false);
      // Plain keyboard bursts must still work alongside native clipboard paste.
      const payload = `${"0123456789abcdef".repeat(128)}__paste_complete__`;
      child.write(payload);
      await waitForFileText(inputFile, "__paste_complete__", 12_000);
      expect(await readFile(inputFile, "utf8")).toBe(payload);
      await vi.waitFor(() => expect(output.bracketedPaste).toBe(true));
      const clipboard = `${"café 日本語 🚀\n".repeat(128)}\x1d\t__unicode_complete__`;
      const bracketed = `\x1b[200~${clipboard}\x1b[201~`;
      output.paste(child, clipboard);
      await waitForFileText(inputFile, "__unicode_complete__\x1b[201~", 12_000);
      expect(await readFile(inputFile, "utf8")).toBe(payload + bracketed);
      child.write("\x1d");
      await vi.waitFor(() => expect(output.bracketedPaste).toBe(false));
    } catch (error) {
      const received = await readFile(inputFile, "utf8").catch(() => "");
      throw new Error(`Paste receiver got ${received.length} characters. ${String(error)}`, { cause: error });
    } finally {
      child.kill();
      await stopFixtureRuntimes(paths, join(workspaceRoot, "runtime-cache"));
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  }, 45_000);

  test("approves the reviewed Fury plan through real terminal keys without starting a run", async () => {
    const repoRoot = process.cwd();
    const workspaceRoot = await mkdtemp(join(tmpdir(), "craig-terminal-fury-approval-")).then((value) => realpath(value));
    const paths = await createCraigState(workspaceRoot, ["task_20260430_02"]);
    const sourceRepo = join(workspaceRoot, "repo-a");
    await mkdir(sourceRepo);
    await createGitRepo(sourceRepo);
    await writeFile(join(sourceRepo, "README.md"), "# Fury approval fixture\n");
    await runCommand("git", ["add", "README.md"], { cwd: sourceRepo });
    await runCommand("git", ["commit", "-m", "fixture"], { cwd: sourceRepo });
    const timestamp = new Date().toISOString();
    await writeRepoRecord(workspaceRoot, {
      id: "repo_a", name: "repo-a", rootPath: sourceRepo, defaultBranch: "main", createdAt: timestamp, updatedAt: timestamp,
    }, {
      id: "workspace_repo_a", primaryRepoId: "repo_a", branch: "main", status: "active", linkedRepoIds: [],
      archivedAt: null, createdAt: timestamp, updatedAt: timestamp,
    });
    await writeTaskRecord(workspaceRoot, {
      id: "task_20260430_02", repoId: "repo_a", workspaceId: "workspace_repo_a", repoRoot: sourceRepo,
      worktreePath: sourceRepo, selectedPtyTabId: "task_20260430_02:agent",
    });
    const stubDir = await createCodexHarnessStub(workspaceRoot);
    await configService.save(paths, { previews: { agentOrchestration: true }, runners: { codex: { path: join(stubDir, "codex") } } });
    await writeLeftPaneTaskUiState(workspaceRoot);
    const file = join(workspaceRoot, ".craig", "fury", "approve.yaml");
    await mkdir(join(workspaceRoot, ".craig", "fury"), { recursive: true });
    await writeFile(file, `version: 1
name: terminal-approval
limits: { max_concurrency: 1, max_tasks: 1, timeout: 10m }
steps:
  review:
    human_review: { title: Review the scope, summary: Explicit human approval is required. }
`);
    const { plan } = await createPlan(paths, file, {}, "task_20260430_02", { type: "human", source: "cli", processId: process.pid });
    const output = new PtyOutputBuffer();
    const child = spawn(resolveTestTsxBin(repoRoot), [resolve(repoRoot, "src/cli.ts"), "--workspace-root", workspaceRoot], {
      cwd: workspaceRoot, cols: 120, rows: 36,
      env: { ...withoutAgentContext(workspaceRoot), CI: "", PATH: `${stubDir}:${process.env.PATH ?? ""}`, TERM: "xterm-256color" },
    });
    output.connect(child);
    try {
      await output.waitFor("> Resume workspace", 15_000); child.write("\r");
      await output.waitFor("Fury plan to approve"); child.write("f");
      await output.waitFor("DIAGRAM");
      child.write("\x1b[B".repeat(4));
      await output.waitFor("Enter approve plan");
      await expect(readFuryApproval(paths, plan.id)).rejects.toMatchObject({ code: "FURY_APPROVAL_REQUIRED" });
      child.write("\r");
      await output.waitFor("waiting to start");
      expect(await readFuryApproval(paths, plan.id)).toMatchObject({ planHash: plan.planHash, approvedBy: { source: "tui" } });
      expect(await listFuryRuns(paths)).toHaveLength(0);
    } finally { child.kill(); await cleanupTerminalWorkspace(workspaceRoot); }
  }, 45000);

  test("enters terminal mode and supports detach and reattach", async () => {
    const repoRoot = process.cwd();
    const workspaceRoot = await mkdtemp(join(tmpdir(), "craig-terminal-e2e-")).then((value) => realpath(value));
    await createCraigState(workspaceRoot, ["task_20260430_02"]);
    const sourceRepo = join(workspaceRoot, "repo-a");
    await mkdir(sourceRepo, { recursive: true });
    await writeRepoRecord(
      workspaceRoot,
      {
        id: "repo_a",
        name: "repo-a",
        rootPath: sourceRepo,
        defaultBranch: "main",
        createdAt: "2026-05-04T00:00:00.000Z",
        updatedAt: "2026-05-04T00:00:00.000Z",
      },
      {
        id: "workspace_repo_a",
        primaryRepoId: "repo_a",
        branch: "main",
        status: "active",
        linkedRepoIds: [],
        archivedAt: null,
        createdAt: "2026-05-04T00:00:00.000Z",
        updatedAt: "2026-05-04T00:00:00.000Z",
      },
    );
    const taskWorktree = join(workspaceRoot, "worktrees", "repo-a", "task_20260430_02");
    await mkdir(taskWorktree, { recursive: true });
    await writeTaskRecord(workspaceRoot, {
      id: "task_20260430_02",
      repoId: "repo_a",
      workspaceId: "workspace_repo_a",
      worktreePath: taskWorktree,
    });
    const cursorMarker = "craig_e2e_cursor_ok";
    const output = new PtyOutputBuffer();
    await writeInitialUiState(workspaceRoot);

    const child = spawn(resolveTestTsxBin(repoRoot), [resolve(repoRoot, "src/cli.ts")], {
      cwd: workspaceRoot,
      cols: 120,
      rows: 36,
      env: {
        ...withoutAgentContext(workspaceRoot),
        CI: "",
        SHELL: process.env.SHELL ?? "/bin/zsh",
        TERM: "xterm-256color",
      },
    });

    output.connect(child);

    try {
      await output.waitFor("> Resume workspace", 15_000);
      child.write("\r");
      await output.waitFor("╭─ ");
      child.write("\r");
      await output.waitFor("TERMINAL   ↑↓/PgUp/PgDn scroll");

      child.write(`printf '\\033[3;12H${cursorMarker}'\r`);
      await output.waitForLatestFrame(cursorMarker);
      child.write("\u001D");
      await output.waitForLatestFrame("╭─ ");
      child.write("\r");
      await output.waitForLatestFrame("TERMINAL   ↑↓/PgUp/PgDn scroll");
      await output.waitForLatestFrame(cursorMarker);

      expect(stripVTControlCharacters(output.value)).toContain("TERMINAL   ↑↓/PgUp/PgDn scroll");
      expect(output.latestFrame()).toContain(cursorMarker);
    } finally {
      child.kill();
      await cleanupTerminalWorkspace(workspaceRoot);
    }
  }, 45000);

  test.each([
    { panelPolish: false, expiredCapability: false, ghosttyTerminal: false },
    { panelPolish: false, expiredCapability: false, ghosttyTerminal: true },
    { panelPolish: true, expiredCapability: false, ghosttyTerminal: false },
    { panelPolish: false, expiredCapability: true, ghosttyTerminal: false },
  ])("incremental center rendering starts Codex in the selected task worktree (panel polish: $panelPolish, expired capability: $expiredCapability, Ghostty: $ghosttyTerminal)", async ({ panelPolish, expiredCapability, ghosttyTerminal }) => {
    const repoRoot = process.cwd();
    const workspaceRoot = await mkdtemp(join(tmpdir(), "craig-terminal-e2e-")).then((value) => realpath(value));
    await createCraigState(workspaceRoot, ["task_20260430_02"]);
    await configService.save(getCraigPaths(workspaceRoot), { previews: { panelPolish, agentOrchestration: expiredCapability, ghosttyTerminal } });
    const sourceRepo = join(workspaceRoot, "repo-a");
    await mkdir(sourceRepo, { recursive: true });
    await createGitRepo(sourceRepo);
    await writeFile(join(sourceRepo, "README.md"), "# repo-a\n", "utf8");
    await runCommand("git", ["add", "README.md"], { cwd: sourceRepo });
    await runCommand("git", ["commit", "-m", "init"], { cwd: sourceRepo });
    await writeRepoRecord(
      workspaceRoot,
      {
        id: "repo_a",
        name: "repo-a",
        rootPath: sourceRepo,
        defaultBranch: "main",
        createdAt: "2026-05-04T00:00:00.000Z",
        updatedAt: "2026-05-04T00:00:00.000Z",
      },
      {
        id: "workspace_repo_a",
        primaryRepoId: "repo_a",
        branch: "main",
        status: "active",
        linkedRepoIds: [],
        archivedAt: null,
        createdAt: "2026-05-04T00:00:00.000Z",
        updatedAt: "2026-05-04T00:00:00.000Z",
      },
    );
    const taskWorktree = join(workspaceRoot, "worktrees", "repo-a", "task_20260430_02");
    await mkdir(taskWorktree, { recursive: true });
    await writeTaskRecord(workspaceRoot, {
      id: "task_20260430_02",
      repoId: "repo_a",
      workspaceId: "workspace_repo_a",
      worktreePath: taskWorktree,
      selectedPtyTabId: "task_20260430_02:agent",
    });
    if (expiredCapability) {
      const paths = getCraigPaths(workspaceRoot);
      const task = await taskService.getTask(paths, "task_20260430_02");
      const environment = await ensureTaskCapabilities(paths, task);
      const id = environment.CRAIG_AGENT_CAPABILITY!.split(".")[0]!;
      const file = join(paths.orchestrationDir, "capabilities", `${id}.json`);
      const record = JSON.parse(await readFile(file, "utf8"));
      await writeFile(file, JSON.stringify({ ...record, expiresAt: "2020-01-01T00:00:00.000Z" }));
    }
    const codexStubDir = await createCodexHarnessStub(workspaceRoot);
    await writeAgentUiState(workspaceRoot);
    const output = new PtyOutputBuffer();

    const child = spawn(resolveTestTsxBin(repoRoot), [resolve(repoRoot, "src/cli.ts")], {
      cwd: workspaceRoot,
      cols: 120,
      rows: 36,
      env: {
        ...withoutAgentContext(workspaceRoot),
        CI: "",
        PATH: `${codexStubDir}:${process.env.PATH ?? ""}`,
        SHELL: process.env.SHELL ?? "/bin/zsh",
        TERM: "xterm-256color",
      },
    });

    output.connect(child);

    try {
      await output.waitFor("> Resume workspace", 15_000);
      child.write("\r");
      await output.waitFor("╭─ ");
      child.write("\r");
      await output.waitFor("codex_stub_started");
      await output.waitForLatestFrame(["codex_stub_started", "codex_stub_bottom_bar", "codex_stub_task_dir:", "codex_stub_prompt:", "TERMINAL   ↑↓/PgUp/PgDn scroll"]);
      const frame = output.latestFrame();
      expect(stripVTControlCharacters(frame)).toContain("TERMINAL   ↑↓/PgUp/PgDn scroll");
      expect(frame).toContain("codex_stub_started");
      expect(frame).toContain("codex_stub_prompt:");
      expect(frame).toContain("codex_stub_bottom_bar");
      expect(output.value).toContain("48;2;42;42;42");
      expect(frame).toContain("codex_stub_task_dir:task_20260430_02");
      expect(frame).toContain("codex_embedded_flags:yes");
      if (expiredCapability) expect(frame).toContain("codex_stub_capability_valid:yes");
      expect(output.value).toContain("\x1b]8;;http://127.0.0.1:4325/\x1b\\Open preview");

      child.write("craig_scroll_probe\r");
      await output.waitFor("scroll_probe_live");
      // Clear the output capture so a marker painted before scrollback cannot
      // satisfy the assertion. Only a new Craig redraw can show the old line.
      output.value = "";
      child.write("\x1b[<64;60;10M\x1b[<64;60;10M");
      await output.waitFor("scroll_probe_oldest");
      output.value = "";
      child.write("\x1b[6~");
      await output.waitFor("scroll_probe_live");
      output.value = "";
      child.write("\x1b[5~");
      await output.waitFor("scroll_probe_oldest");
    } finally {
      child.kill();
      await cleanupTerminalWorkspace(workspaceRoot);
    }
  }, 45000);

  test.each([{ panelPolish: false, ghosttyTerminal: false }, { panelPolish: true, ghosttyTerminal: false }, { panelPolish: false, ghosttyTerminal: true }])("creating a new task starts Codex in the new task worktree (panel polish: $panelPolish, Ghostty: $ghosttyTerminal)", async ({ panelPolish, ghosttyTerminal }) => {
    const repoRoot = process.cwd();
    const workspaceRoot = await mkdtemp(join(tmpdir(), "craig-terminal-e2e-create-")).then((value) => realpath(value));
    await createCraigState(workspaceRoot, []);
    const sourceRepo = join(workspaceRoot, "repo-a");
    await mkdir(sourceRepo, { recursive: true });
    await createGitRepo(sourceRepo);
    await writeFile(join(sourceRepo, "README.md"), "# repo-a\n", "utf8");
    await runCommand("git", ["add", "README.md"], { cwd: sourceRepo });
    await runCommand("git", ["commit", "-m", "init"], { cwd: sourceRepo });
    await writeRepoRecord(
      workspaceRoot,
      {
        id: "repo_a",
        name: "repo-a",
        rootPath: sourceRepo,
        defaultBranch: "main",
        createdAt: "2026-05-04T00:00:00.000Z",
        updatedAt: "2026-05-04T00:00:00.000Z",
      },
      {
        id: "workspace_repo_a",
        primaryRepoId: "repo_a",
        branch: "main",
        status: "active",
        linkedRepoIds: [],
        archivedAt: null,
        createdAt: "2026-05-04T00:00:00.000Z",
        updatedAt: "2026-05-04T00:00:00.000Z",
      },
    );
    await configService.save(getCraigPaths(workspaceRoot), { previews: { agentOrchestration: true, panelPolish, ghosttyTerminal } });
    const codexStubDir = await createCodexHarnessStub(workspaceRoot);
    await writeRepoUiState(workspaceRoot);
    const output = new PtyOutputBuffer();

    const child = spawn(resolveTestTsxBin(repoRoot), [
      resolve(repoRoot, "src/cli.ts"), "--workspace-root", workspaceRoot,
    ], {
      cwd: workspaceRoot,
      cols: 120,
      rows: 36,
      env: {
        ...withoutAgentContext(workspaceRoot),
        CI: "",
        PATH: `${codexStubDir}:${process.env.PATH ?? ""}`,
        SHELL: process.env.SHELL ?? "/bin/zsh",
        TERM: "xterm-256color",
      },
    });

    output.connect(child);

    try {
      await output.waitFor("> Resume workspace", 15_000);
      child.write("\r");
      await output.waitFor("+ New Task");
      child.write("n");
      await output.waitFor("NEW TASK");
      child.write("create e2e task");
      child.write("\r");
      // Host output can arrive before create finishes switching shell input mode.
      // Observe the agent and terminal-mode footer in the same completed frame.
      await output.waitFor("codex_stub_started");
      await output.waitForLatestFrame(["codex_stub_started", "codex_stub_bottom_bar", "codex_stub_task_dir:", "codex_stub_prompt:", "TERMINAL   ↑↓/PgUp/PgDn scroll"]);
      const frame = output.latestFrame();
      expect(stripVTControlCharacters(frame)).toContain("TERMINAL   ↑↓/PgUp/PgDn scroll");
      expect(frame).toContain("codex_stub_started");
      expect(frame).toContain("codex_stub_task_dir:task_");
      expect(frame).toContain("codex_stub_prompt:");
      expect(frame).toContain("codex_stub_capability:present");
      expect(frame).toContain("codex_embedded_flags:yes");
      expect(frame).not.toContain("[process exited");
      const operations = await listTaskCreateOperations(getCraigPaths(workspaceRoot));
      expect(operations).toHaveLength(1);
      expect(operations[0]).toMatchObject({ state: "completed", agentTabId: `${operations[0]!.taskId}:agent` });
      expect(operations[0]!.creationViewToken).toBeTruthy();
      expect(frame).toContain(`codex_stub_task_dir:${operations[0]!.taskId}`);
    } finally {
      child.kill();
      await cleanupTerminalWorkspace(workspaceRoot);
    }
  }, 45000);

  test.each([
    ["cursor", "cursor-agent"],
    ["claude", "claude"],
    ["pi", "pi"],
  ] as const)("attaching the selected %s agent task starts the runner in that task worktree", async (runner, executable) => {
    const repoRoot = process.cwd();
    const workspaceRoot = await mkdtemp(join(tmpdir(), `craig-terminal-e2e-${runner}-`)).then((value) => realpath(value));
    await createCraigState(workspaceRoot, ["task_20260430_02"]);
    if (runner === "pi") {
      await configService.save(getCraigPaths(workspaceRoot), { previews: { piRunner: true } });
    }
    const sourceRepo = join(workspaceRoot, "repo-a");
    await mkdir(sourceRepo, { recursive: true });
    await createGitRepo(sourceRepo);
    await writeFile(join(sourceRepo, "README.md"), "# repo-a\n", "utf8");
    await runCommand("git", ["add", "README.md"], { cwd: sourceRepo });
    await runCommand("git", ["commit", "-m", "init"], { cwd: sourceRepo });
    await writeRepoRecord(
      workspaceRoot,
      {
        id: "repo_a",
        name: "repo-a",
        rootPath: sourceRepo,
        defaultBranch: "main",
        createdAt: "2026-05-04T00:00:00.000Z",
        updatedAt: "2026-05-04T00:00:00.000Z",
      },
      {
        id: "workspace_repo_a",
        primaryRepoId: "repo_a",
        branch: "main",
        status: "active",
        linkedRepoIds: [],
        archivedAt: null,
        createdAt: "2026-05-04T00:00:00.000Z",
        updatedAt: "2026-05-04T00:00:00.000Z",
      },
    );
    const taskWorktree = join(workspaceRoot, "worktrees", "repo-a", "task_20260430_02");
    await mkdir(taskWorktree, { recursive: true });
    await writeTaskRecord(workspaceRoot, {
      id: "task_20260430_02",
      repoId: "repo_a",
      workspaceId: "workspace_repo_a",
      runner,
      worktreePath: taskWorktree,
      selectedPtyTabId: "task_20260430_02:agent",
    });
    const stubDir = await createSimpleAgentHarnessStub(workspaceRoot, executable, runner);
    await writeAgentUiState(workspaceRoot);
    const output = new PtyOutputBuffer();

    const child = spawn(resolveTestTsxBin(repoRoot), [resolve(repoRoot, "src/cli.ts")], {
      cwd: workspaceRoot,
      cols: 120,
      rows: 36,
      env: {
        ...withoutAgentContext(workspaceRoot),
        CI: "",
        PATH: `${stubDir}:${process.env.PATH ?? ""}`,
        SHELL: process.env.SHELL ?? "/bin/zsh",
        TERM: "xterm-256color",
      },
    });

    output.connect(child);

    try {
      await output.waitFor("> Resume workspace", 15_000);
      child.write("\r");
      await output.waitFor("╭─ ");
      child.write("\r");
      await output.waitForLatestFrame(`${runner}_stub_task_dir_ok`);
      const frame = output.latestFrame();
      expect(frame).toContain(`${runner}_stub_started`);
      expect(frame).toContain(`${runner}_stub_task_dir_ok`);
    } finally {
      child.kill();
      await cleanupTerminalWorkspace(workspaceRoot);
    }
  }, 45000);

  test("enter on the selected left-pane task row opens the agent PTY without crashing", async () => {
    const repoRoot = process.cwd();
    const workspaceRoot = await mkdtemp(join(tmpdir(), "craig-terminal-e2e-")).then((value) => realpath(value));
    await createCraigState(workspaceRoot, ["task_20260430_02"]);
    const sourceRepo = join(workspaceRoot, "repo-a");
    await mkdir(sourceRepo, { recursive: true });
    await createGitRepo(sourceRepo);
    await writeFile(join(sourceRepo, "README.md"), "# repo-a\n", "utf8");
    await runCommand("git", ["add", "README.md"], { cwd: sourceRepo });
    await runCommand("git", ["commit", "-m", "init"], { cwd: sourceRepo });
    await writeRepoRecord(
      workspaceRoot,
      {
        id: "repo_a",
        name: "repo-a",
        rootPath: sourceRepo,
        defaultBranch: "main",
        createdAt: "2026-05-04T00:00:00.000Z",
        updatedAt: "2026-05-04T00:00:00.000Z",
      },
      {
        id: "workspace_repo_a",
        primaryRepoId: "repo_a",
        branch: "main",
        status: "active",
        linkedRepoIds: [],
        archivedAt: null,
        createdAt: "2026-05-04T00:00:00.000Z",
        updatedAt: "2026-05-04T00:00:00.000Z",
      },
    );
    const taskWorktree = join(workspaceRoot, "worktrees", "repo-a", "task_20260430_02");
    await mkdir(taskWorktree, { recursive: true });
    await writeTaskRecord(workspaceRoot, {
      id: "task_20260430_02",
      repoId: "repo_a",
      workspaceId: "workspace_repo_a",
      worktreePath: taskWorktree,
      selectedPtyTabId: "task_20260430_02:agent",
    });
    const codexStubDir = await createCodexHarnessStub(workspaceRoot);
    await writeLeftPaneTaskUiState(workspaceRoot);
    const output = new PtyOutputBuffer();

    const child = spawn(resolveTestTsxBin(repoRoot), [resolve(repoRoot, "src/cli.ts")], {
      cwd: workspaceRoot,
      cols: 120,
      rows: 36,
      env: {
        ...withoutAgentContext(workspaceRoot),
        CI: "",
        PATH: `${codexStubDir}:${process.env.PATH ?? ""}`,
        SHELL: process.env.SHELL ?? "/bin/zsh",
        TERM: "xterm-256color",
      },
    });

    output.connect(child);

    try {
      await output.waitFor("> Resume workspace", 15_000);
      child.write("\r");
      await output.waitFor("test task");
      child.write("\r");
      await output.waitFor("codex_stub_started");
      await output.waitForLatestFrame(["codex_stub_started", "codex_stub_bottom_bar", "codex_stub_task_dir:", "codex_stub_prompt:", "TERMINAL   ↑↓/PgUp/PgDn scroll"]);
      const frame = output.latestFrame();
      expect(stripVTControlCharacters(frame)).toContain("TERMINAL   ↑↓/PgUp/PgDn scroll");
      expect(frame).toContain("codex_stub_prompt:");
      expect(frame).not.toContain("[process exited");
    } finally {
      child.kill();
      await cleanupTerminalWorkspace(workspaceRoot);
    }
  }, 45000);

  test("a delegated Cursor child starts once, accepts work while unselected, and remains navigable", async () => {
    const repoRoot = process.cwd();
    const workspaceRoot = await mkdtemp(join(tmpdir(), "craig-terminal-prompt-e2e-"))
      .then((value) => realpath(value));
    const paths = await createCraigState(workspaceRoot, ["task_parent"]);
    const sourceRepo = join(workspaceRoot, "repo-a");
    await mkdir(sourceRepo, { recursive: true });
    await createGitRepo(sourceRepo);
    await writeFile(join(sourceRepo, "README.md"), "# repo-a\n", "utf8");
    await runCommand("git", ["add", "README.md"], { cwd: sourceRepo });
    await runCommand("git", ["commit", "-m", "init"], { cwd: sourceRepo });
    await writeRepoRecord(workspaceRoot, {
      id: "repo_a", name: "repo-a", rootPath: sourceRepo, defaultBranch: "main",
      createdAt: "2026-08-11T00:00:00.000Z", updatedAt: "2026-08-11T00:00:00.000Z",
    }, {
      id: "workspace_repo_a", primaryRepoId: "repo_a", branch: "main", status: "active", linkedRepoIds: [],
      archivedAt: null, createdAt: "2026-08-11T00:00:00.000Z", updatedAt: "2026-08-11T00:00:00.000Z",
    });
    const parent = await writeTaskRecord(workspaceRoot, {
      id: "task_parent", repoId: "repo_a", workspaceId: "workspace_repo_a",
      repoRoot: sourceRepo, worktreePath: sourceRepo, rootTaskId: "task_parent",
    });

    const harnessDir = join(workspaceRoot, "prompt-harness");
    const harnessPath = join(harnessDir, "agent-stub.js");
    const launchLog = join(harnessDir, "launches.jsonl");
    const input = join(harnessDir, "child.input");
    const accepted = join(harnessDir, "child.accepted");
    await mkdir(harnessDir, { recursive: true });
    await writeFile(harnessPath, `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(launchLog)}, JSON.stringify(process.argv.slice(2)) + "\\n");
process.stdin.setEncoding("utf8");
if (process.stdin.isTTY) process.stdin.setRawMode(true);
let pasteReceived = false;
process.stdin.on("data", (chunk) => {
  fs.appendFileSync(${JSON.stringify(input)}, chunk);
  if (chunk.includes("\\u001b[201~")) pasteReceived = true;
  if (pasteReceived && chunk === "\\r") {
    fs.appendFileSync(${JSON.stringify(accepted)}, "submitted\\n");
  }
});
process.stdin.resume();
setInterval(() => {}, 1000);
`, "utf8");
    await chmod(harnessPath, 0o755);
    await configService.save(paths, {
      previews: { agentOrchestration: true },
      runners: { cursor: { enabled: true, path: harnessPath } },
    });

    const daemon = servePtyDaemon(paths);
    let client: Awaited<ReturnType<typeof createDaemonPtyRuntime>> | null = null;
    try {
      const initialPrompt = "Implement the isolated child phase";
      const created = await createChildTaskAndSession(paths, {
        parentTaskId: parent.id,
        repoId: "repo_a",
        prompt: initialPrompt,
        runner: "cursor",
        idempotencyKey: "hands-on-child",
      });
      const childTask = await taskService.getTask(paths, created.taskId);
      const childTab = childTask.ptyTabs.find((tab) => tab.kind === "agent")!.id;
      await waitForFileText(accepted, "submitted", 8_000);
      expect((await readFile(launchLog, "utf8")).trim().split("\n")).toEqual([
        JSON.stringify([]),
      ]);
      expect(await readFile(input, "utf8")).toBe(`\u001b[200~${initialPrompt}\u001b[201~\r`);

      client = await createDaemonPtyRuntime({
        paths,
        workspaceRoot,
        activityEnabled: true,
        resolveSessionSpec: () => ({
          cwd: childTask.worktreePath,
          command: [harnessPath],
        }),
      });
      await client.ensureSession(childTask.id, childTab, { columns: 80, rows: 24 });
      expect((await readFile(launchLog, "utf8")).trim().split("\n")).toEqual([JSON.stringify([])]);
      await vi.waitFor(async () => {
        expect(await taskService.getTask(paths, childTask.id)).toMatchObject({ status: "running" });
      });
      const runningChildTask = await taskService.getTask(paths, childTask.id);
      expect(runningChildTask).toMatchObject({
        parentTaskId: parent.id,
        rootTaskId: parent.id,
        delegationDepth: 1,
        status: "running",
      });

      const marker = "prompt_for_unselected_child";
      const execution = await runCommand(resolveTestTsxBin(repoRoot), [
        resolve(repoRoot, "src/cli.ts"),
        "--workspace-root", workspaceRoot,
        "agent", "send",
        "--task", childTask.id,
        "--tab", childTab,
        "--prompt", marker,
        "--delivery", "immediate",
        "--json",
      ], { cwd: repoRoot, env: { ...withoutAgentContext(workspaceRoot), CI: "1" } });

      const sendResult = JSON.parse(execution.stdout);
      expect(sendResult).toMatchObject({
        command: "agent.send",
        ok: true,
        data: { command: { taskId: childTask.id, agentTabId: childTab, state: "queued" } },
      });
      await waitForFileText(input, marker);
      await vi.waitFor(async () => {
        expect((await readFile(accepted, "utf8")).trim().split("\n")).toHaveLength(2);
      });
      const captured = await readFile(input, "utf8");
      expect(captured.match(new RegExp(marker, "g"))).toHaveLength(1);
      expect(captured).toBe(
        `\u001b[200~${initialPrompt}\u001b[201~\r` +
        `\u001b[200~${marker}\u001b[201~\r`,
      );
      expect((await readFile(launchLog, "utf8")).trim().split("\n")).toHaveLength(1);
      const inspection = await runCommand(resolveTestTsxBin(repoRoot), [
        resolve(repoRoot, "src/cli.ts"),
        "--workspace-root", workspaceRoot,
        "command", "show", sendResult.data.command.id,
        "--json",
      ], { cwd: repoRoot, env: { ...withoutAgentContext(workspaceRoot), CI: "1" } });
      expect(JSON.parse(inspection.stdout)).toMatchObject({
        data: { command: { state: "delivered", attempts: 1 } },
      });
    } finally {
      client?.disposeAll();
      await requestDaemonShutdown(paths);
      await daemon;
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  }, 45000);

  test("restarting Craig reattaches to a live daemon-owned agent tab without relaunching Codex", async () => {
    const repoRoot = process.cwd();
    const workspaceRoot = await mkdtemp(join(tmpdir(), "craig-terminal-daemon-e2e-")).then((value) => realpath(value));
    await createCraigState(workspaceRoot, ["task_20260430_02"]);
    const sourceRepo = join(workspaceRoot, "repo-a");
    await mkdir(sourceRepo, { recursive: true });
    await createGitRepo(sourceRepo);
    await writeFile(join(sourceRepo, "README.md"), "# repo-a\n", "utf8");
    await runCommand("git", ["add", "README.md"], { cwd: sourceRepo });
    await runCommand("git", ["commit", "-m", "init"], { cwd: sourceRepo });
    await writeRepoRecord(
      workspaceRoot,
      {
        id: "repo_a",
        name: "repo-a",
        rootPath: sourceRepo,
        defaultBranch: "main",
        createdAt: "2026-05-04T00:00:00.000Z",
        updatedAt: "2026-05-04T00:00:00.000Z",
      },
      {
        id: "workspace_repo_a",
        primaryRepoId: "repo_a",
        branch: "main",
        status: "active",
        linkedRepoIds: [],
        archivedAt: null,
        createdAt: "2026-05-04T00:00:00.000Z",
        updatedAt: "2026-05-04T00:00:00.000Z",
      },
    );
    const taskWorktree = join(workspaceRoot, "worktrees", "repo-a", "task_20260430_02");
    await mkdir(taskWorktree, { recursive: true });
    await writeTaskRecord(workspaceRoot, {
      id: "task_20260430_02",
      repoId: "repo_a",
      workspaceId: "workspace_repo_a",
      worktreePath: taskWorktree,
      selectedPtyTabId: "task_20260430_02:agent",
    });
    const codexStubDir = await createCodexHarnessStub(workspaceRoot);
    const launchFile = join(workspaceRoot, "codex-harness", "launch-count.txt");
    await writeAgentUiState(workspaceRoot);

    try {
      const firstOutput = new PtyOutputBuffer();
      const first = spawn(resolveTestTsxBin(repoRoot), [resolve(repoRoot, "src/cli.ts")], {
        cwd: workspaceRoot,
        cols: 120,
        rows: 36,
        env: {
          ...withoutAgentContext(workspaceRoot),
          CI: "",
          CODEX_STUB_LAUNCH_FILE: launchFile,
          PATH: `${codexStubDir}:${process.env.PATH ?? ""}`,
          SHELL: process.env.SHELL ?? "/bin/zsh",
          TERM: "xterm-256color",
        },
      });
      firstOutput.connect(first);
      await firstOutput.waitFor("> Resume workspace", 15_000);
      first.write("\r");
      await firstOutput.waitFor("╭─ ");
      first.write("\r");
      await firstOutput.waitForLatestFrame(["codex_stub_started", "codex_stub_bottom_bar"]);
      first.kill();
      await delay(500);

      const secondOutput = new PtyOutputBuffer();
      const second = spawn(resolveTestTsxBin(repoRoot), [resolve(repoRoot, "src/cli.ts")], {
        cwd: workspaceRoot,
        cols: 120,
        rows: 36,
        env: {
          ...withoutAgentContext(workspaceRoot),
          CI: "",
          CODEX_STUB_LAUNCH_FILE: launchFile,
          PATH: `${codexStubDir}:${process.env.PATH ?? ""}`,
          SHELL: process.env.SHELL ?? "/bin/zsh",
          TERM: "xterm-256color",
        },
      });
      secondOutput.connect(second);
      await secondOutput.waitFor("> Resume workspace", 15_000);
      second.write("\r");
      await secondOutput.waitForLatestFrame(["codex_stub_started", "codex_stub_bottom_bar"]);
      // Check the retained terminal before quit may replace it with a menu.
      expect(secondOutput.latestFrame()).toContain("codex_stub_bottom_bar");
      second.write("\u001D");
      second.write("q");
      await delay(500);

      const launchCount = await readFile(launchFile, "utf8");
      expect(launchCount.trim()).toBe("1");
    } finally {
      await cleanupTerminalWorkspace(workspaceRoot);
    }
  }, 45000);
});

async function cleanupTerminalWorkspace(workspaceRoot: string): Promise<void> {
  // Foreground teardown can still be releasing its last attach hold. Wait for
  // verified shutdown rather than treating that short retention as test failure.
  await vi.waitFor(() => requestDaemonShutdown(getCraigPaths(workspaceRoot)), { timeout: 35000, interval: 50 });
  await rm(workspaceRoot, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}

async function writeInitialUiState(workspaceRoot: string): Promise<void> {
  const runtimeDir = join(workspaceRoot, ".craig", "runtime");
  await mkdir(runtimeDir, { recursive: true });
  await writeFile(
    join(runtimeDir, "ui-state.json"),
    JSON.stringify({
      version: 1,
      selectedRepoId: "repo_a",
      selectedWorkspaceId: "workspace_repo_a",
      selectedTaskId: "task_20260430_02",
      selectedPtyTabId: "task_20260430_02:terminal",
      inputMode: "control",
      focusedRegion: "center",
      activeTab: "terminal",
      selectedActionId: "commit",
      updatedAt: "2026-05-04T00:00:00.000Z",
    }),
  );
}

async function writeAgentUiState(workspaceRoot: string): Promise<void> {
  const runtimeDir = join(workspaceRoot, ".craig", "runtime");
  await mkdir(runtimeDir, { recursive: true });
  await writeFile(
    join(runtimeDir, "ui-state.json"),
    JSON.stringify({
      version: 1,
      selectedRepoId: "repo_a",
      selectedWorkspaceId: "workspace_repo_a",
      selectedTaskId: "task_20260430_02",
      selectedPtyTabId: "task_20260430_02:agent",
      inputMode: "control",
      focusedRegion: "center",
      activeTab: "agent",
      selectedActionId: "commit",
      updatedAt: "2026-05-04T00:00:00.000Z",
    }),
  );
}

async function writeRepoUiState(workspaceRoot: string): Promise<void> {
  const runtimeDir = join(workspaceRoot, ".craig", "runtime");
  await mkdir(runtimeDir, { recursive: true });
  await writeFile(
    join(runtimeDir, "ui-state.json"),
    JSON.stringify({
      version: 1,
      selectedRepoId: "repo_a",
      selectedWorkspaceId: "workspace_repo_a",
      selectedTaskId: null,
      selectedPtyTabId: null,
      inputMode: "control",
      focusedRegion: "center",
      activeTab: "agent",
      selectedActionId: "commit",
      updatedAt: "2026-05-04T00:00:00.000Z",
    }),
  );
}

async function writeLeftPaneTaskUiState(workspaceRoot: string): Promise<void> {
  const runtimeDir = join(workspaceRoot, ".craig", "runtime");
  await mkdir(runtimeDir, { recursive: true });
  await writeFile(
    join(runtimeDir, "ui-state.json"),
    JSON.stringify({
      version: 1,
      selectedRepoId: "repo_a",
      selectedWorkspaceId: "workspace_repo_a",
      selectedTaskId: "task_20260430_02",
      selectedPtyTabId: "task_20260430_02:agent",
      inputMode: "control",
      focusedRegion: "tasks",
      activeTab: "agent",
      selectedActionId: "commit",
      updatedAt: "2026-05-04T00:00:00.000Z",
    }),
  );
}

async function createCodexHarnessStub(workspaceRoot: string): Promise<string> {
  const stubDir = join(workspaceRoot, "codex-harness");
  const stubPath = join(stubDir, "codex");
  const probePath = join(stubDir, "codex-probe.js");
  await mkdir(stubDir, { recursive: true });
  await writeFile(
    probePath,
    `const expected = [
  { query: "\\u001B[6n", match: /\\u001B\\[\\d+;\\d+R/ },
  { query: "\\u001B[c", match: /\\u001B\\[\\?.*c/ },
  { query: "\\u001B[?u", match: /\\u001B\\[\\?\\d+u/ },
];

process.stdin.setEncoding("utf8");
if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
}
process.stdin.resume();

let buffer = "";
let index = 0;
let launched = false;

// A service-created PTY starts at 120x36 before the UI attaches its panel.
// Behave like a terminal app: redraw the screen when that size changes.
function paintFixture() {
  process.stdout.write("\\x1b[2J\\x1b[H");
  if (process.env.CRAIG_AGENT_CAPABILITY) {
    const fs = require("node:fs");
    const token = process.env.CRAIG_AGENT_CAPABILITY;
    const id = token.split(".")[0];
    const record = JSON.parse(fs.readFileSync(process.env.CRAIG_WORKSPACE_ROOT + "/.craig/orchestration/capabilities/" + id + ".json", "utf8"));
    const valid = record.token === token && !record.revokedAt && Date.parse(record.expiresAt) > Date.now();
    process.stdout.write("codex_stub_capability_valid:" + (valid ? "yes" : "no") + "\\n");
  }
  process.stdout.write("codex_stub_started\\n");
  process.stdout.write(\`codex_stub_cwd:\${process.cwd().slice(-24)}\\n\`);
  process.stdout.write(\`codex_stub_task_dir:\${process.cwd().split("/").pop()}\\n\`);
  process.stdout.write(\`codex_stub_prompt:\${process.argv.slice(2).join(" ").slice(0, 20)}\\n\`);
  process.stdout.write(\`codex_stub_capability:\${process.env.CRAIG_AGENT_CAPABILITY ? "present" : "missing"}\\n\`);
  process.stdout.write(\`codex_embedded_flags:\${["--no-alt-screen", "--no-daemon"].every((flag) => process.argv.includes(flag)) ? "yes" : "no"}\\n\`);
  process.stdout.write("\\x1b]8;;http://127.0.0.1:4325/\\x1b\\\\Open preview\\x1b]8;;\\x1b\\\\\\n");
  const rows = Number(process.stdout.rows || 0);
  if (rows > 0) {
    process.stdout.write(\`\\u001B[\${rows};1H\\u001B[48;2;42;42;42;38;2;229;229;229mcodex_stub_bottom_bar\\u001B[0m\`);
  }
}
process.stdout.on("resize", () => { if (launched) paintFixture(); });

const maybeAdvance = () => {
  while (index < expected.length) {
    const probe = expected[index];
    const match = buffer.match(probe.match);
    if (!match) {
      return;
    }
    buffer = buffer.slice(buffer.indexOf(match[0]) + match[0].length);
    index += 1;
    if (index < expected.length) {
      process.stdout.write(expected[index].query);
    }
  }

  if (index === expected.length && !launched) {
    launched = true;
    if (process.env.CODEX_STUB_LAUNCH_FILE) {
      const fs = require("node:fs");
      const current = Number(fs.existsSync(process.env.CODEX_STUB_LAUNCH_FILE) ? fs.readFileSync(process.env.CODEX_STUB_LAUNCH_FILE, "utf8") : "0");
      fs.writeFileSync(process.env.CODEX_STUB_LAUNCH_FILE, String(current + 1));
    }
    paintFixture();
  }
};

process.stdin.on("data", (chunk) => {
  buffer += chunk;
  if (launched && buffer.includes("craig_scroll_probe")) {
    buffer = "";
    const rows = Number(process.stdout.rows || 30);
    process.stdout.write("\\x1b[r\\x1b[2J\\x1b[Hscroll_probe_oldest\\r\\n");
    for (let row = 2; row < rows; row++) process.stdout.write(\`history_\${row}\\r\\n\`);
    process.stdout.write(\`composer\\x1b[1;\${rows - 1}r\\x1b[5S\\x1b[\${rows - 2};1Hscroll_probe_live\`);
    return;
  }
  maybeAdvance();
});

process.stdout.write(expected[0].query);
`,
    "utf8",
  );
  await writeFile(
    stubPath,
    `#!/bin/sh
set -eu
if [ "\${1:-}" = "--help" ]; then
  exit 0
fi
exec node "${probePath}" "$@"
`,
    "utf8",
  );
  await chmod(stubPath, 0o755);
  return stubDir;
}

async function createSimpleAgentHarnessStub(workspaceRoot: string, executable: string, marker: string): Promise<string> {
  const stubDir = join(workspaceRoot, `${marker}-harness`);
  const stubPath = join(stubDir, executable);
  await mkdir(stubDir, { recursive: true });
  await writeFile(
    stubPath,
    `#!/bin/sh
set -eu
if [ "\${1:-}" = "--help" ]; then
  exit 0
fi
echo "${marker}_stub_started"
if [ "$(basename "$PWD")" = "task_20260430_02" ]; then
  echo "${marker}_stub_task_dir_ok"
else
  echo "${marker}_stub_task_dir_bad:$(basename "$PWD")"
fi
printf "${marker}_stub_prompt:%.20s\\n" "$*"
sleep 5
`,
    "utf8",
  );
  await chmod(stubPath, 0o755);
  return stubDir;
}

function resolveTestTsxBin(repoRoot: string): string {
  return resolveExecutablePath(resolve(repoRoot, "node_modules/.bin/tsx")) ?? resolveExecutablePath("tsx") ?? resolve(repoRoot, "node_modules/.bin/tsx");
}

class PtyOutputBuffer {
  value = "";
  private readonly screen = new XtermHeadless.Terminal({ cols: 120, rows: 36, scrollback: 0, allowProposedApi: true });

  get bracketedPaste(): boolean { return this.screen.modes.bracketedPasteMode; }

  paste(child: IPty, text: string): void {
    child.write(this.bracketedPaste ? `\x1b[200~${text}\x1b[201~` : text);
  }

  connect(child: IPty): void {
    this.screen.onData((reply) => child.write(reply));
    child.onData((chunk) => this.append(chunk));
    child.onExit(() => this.screen.dispose());
  }

  append(chunk: string): void {
    this.screen.write(chunk);
    this.value += chunk;
    if (this.value.length > 2_000_000) {
      this.value = this.value.slice(-2_000_000);
    }
  }

  async waitFor(needle: string, timeoutMs = 7000): Promise<void> {
    const start = Date.now();

    while (Date.now() - start < timeoutMs) {
      if (this.latestFrame().includes(needle) || stripVTControlCharacters(this.value).includes(needle)) {
        return;
      }

      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }

    throw new Error(`Timed out waiting for ${JSON.stringify(needle)}.\n\nLast output:\n${this.value.slice(-5000)}`);
  }

  latestFrame(): string {
    // Craig renders incremental cursor-addressed patches. A raw suffix after
    // the last header is not a frame: unchanged rows may have been emitted much
    // earlier. Replay the stream as a terminal to inspect the actual screen.
    const buffer = this.screen.buffer.active;
    return Array.from({ length: this.screen.rows }, (_, row) =>
      buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "",
    ).join("\n");
  }

  async waitForLatestFrame(needle: string | readonly string[], timeoutMs = 7000): Promise<void> {
    const start = Date.now();

    while (Date.now() - start < timeoutMs) {
      const frame = this.latestFrame();
      if ((typeof needle === "string" ? [needle] : needle).every((text) => frame.includes(text))) {
        return;
      }

      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }

    throw new Error(`Timed out waiting for ${JSON.stringify(needle)} in latest frame.\n\nLatest frame:\n${this.latestFrame().slice(-5000)}`);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function waitForFileText(filePath: string, expected: string, timeoutMs = 5_000): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const value = await readFile(filePath, "utf8").catch(() => "");
    if (value.includes(expected)) return;
    await delay(25);
  }
  throw new Error(`Timed out waiting for ${JSON.stringify(expected)} in ${filePath}.`);
}
