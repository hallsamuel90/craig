import { describe, expect, test, vi } from "vitest";

import { isTerminalDetachKey } from "../src/ui/state.js";
import { mapKeyToPtyInput, PtyRuntime } from "../src/ui/pty/runtime.js";
import { createTerminalEmulator, renderTerminalScreenRows, writeTerminalEmulator } from "../src/ui/terminal-xterm.js";
import { createTerminalEmulator as createBackend } from "../src/ui/terminal-emulator.js";
import type { TerminalEmulator, TerminalEmulatorFactory } from "../src/ui/terminal-emulator.js";

describe("PTY runtime", () => {
  test("reports backend write failures and disposes the session only once", async () => {
    const pty = createFakePty();
    const backend = createBackend({ columns: 80, rows: 24 }, { onReply: () => {} });
    const dispose = vi.spyOn(backend, "dispose");
    vi.spyOn(backend, "write").mockRejectedValue(new Error("backend failed"));
    const runtime = new PtyRuntime({ workspaceRoot: "/tmp/craig", spawn: () => pty, createEmulator: () => backend });
    try {
      runtime.ensureSession("task_1", "task_1:agent", { columns: 80, rows: 24 });
      pty.emitData("output");
      await vi.waitFor(() => expect(runtime.getViewState("task_1:agent")).toMatchObject({ status: "failed", error: "backend failed", rows: [] }));
      expect(runtime.getStartupBlocker("task_1:agent", "codex")).toBeNull();
      runtime.resize({ columns: 100, rows: 30 });
      runtime.scrollViewport(-1);
    } finally { runtime.disposeAll(); }
    expect(dispose).toHaveBeenCalledOnce();
    expect(pty.kill).toHaveBeenCalledOnce();
  });

  test("supports a backend with no xterm buffers and lets it own terminal replies", async () => {
    const pty = createFakePty();
    const rows = [{ segments: [{ text: "backend output", href: "https://example.com" }] }];
    const terminal: TerminalEmulator = {
      write: vi.fn(async () => {}),
      resize: vi.fn(),
      renderRows: vi.fn(() => rows),
      getActiveScreenText: () => "Trust this folder?\n1. Trust and continue\n2. Quit",
      getScrollbackLength: () => 2,
      dispose: vi.fn(),
    };
    const createEmulator: TerminalEmulatorFactory = vi.fn((_size, options) => {
      terminal.write = vi.fn(async () => { options.onReply("backend reply"); });
      return terminal;
    });
    const runtime = new PtyRuntime({ workspaceRoot: "/tmp/craig", spawn: () => pty, createEmulator });
    try {
      const size = { columns: 80, rows: 24 };
      expect(runtime.ensureSession("task_1", "task_1:agent", size).rows).toBe(rows);
      expect(createEmulator).toHaveBeenCalledWith(size, expect.objectContaining({ onReply: expect.any(Function) }));
      expect(runtime.getStartupBlocker("task_1:agent", "codex")).toContain("folder trust");
      runtime.scrollViewport(-100);
      expect(runtime.getViewState("task_1:agent").scrolledBack).toBe(true);
      expect(terminal.renderRows).toHaveBeenLastCalledWith(2);
      runtime.scrollViewport(100);
      expect(runtime.getViewState("task_1:agent").scrolledBack).toBe(false);
      pty.emitData("\x1b[6n");
      await vi.waitFor(() => expect(terminal.write).toHaveBeenCalledWith("\x1b[6n"));
      expect(pty.writes).toEqual(["backend reply"]);
      runtime.resize({ columns: 90, rows: 30 });
      expect(terminal.resize).toHaveBeenLastCalledWith({ columns: 90, rows: 30 });
    } finally { runtime.disposeAll(); }
    expect(terminal.dispose).toHaveBeenCalledOnce();
    expect(pty.kill).toHaveBeenCalledOnce();
  });

  test("releases the backend when PTY startup fails", () => {
    const terminal = createBackend({ columns: 80, rows: 24 }, { onReply: () => {} });
    const dispose = vi.spyOn(terminal, "dispose");
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig", createEmulator: () => terminal,
      spawn: () => { throw new Error("PTY spawn failed"); },
    });
    expect(() => runtime.ensureSession("task_1", "task_1:agent", { columns: 80, rows: 24 })).toThrow("PTY spawn failed");
    expect(dispose).toHaveBeenCalledOnce();
    expect(runtime.sessionTabIds()).toEqual([]);
  });

  test("xterm adapter preserves query replies, history bounds and live screen text", async () => {
    const onReply = vi.fn();
    const terminal = createBackend({ columns: 20, rows: 3 }, { onReply });
    try {
      await terminal.write("one\r\ntwo\r\nthree\r\nfour\x1b[6n\x1b[c\x1b[?u");
      expect(onReply.mock.calls.map(([data]) => data)).toEqual(["\x1b[1;1R", "\x1b[?1;2c", "\x1b[?0u"]);
      expect(terminal.getScrollbackLength()).toBe(1);
      expect(terminal.getActiveScreenText()).toBe("two\nthree\nfour");
      expect(terminal.renderRows(1)[0]?.segments[0]?.text.trimEnd()).toBe("one");
    } finally { terminal.dispose(); }
  });

  test("reads startup blockers from the live screen and clears them after the dialog closes", async () => {
    const pty = createFakePty();
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig", shell: "/bin/zsh", env: { TERM: "xterm-256color" }, spawn: vi.fn(() => pty),
    });
    try {
      runtime.ensureSession("task_1", "task_1:agent", { columns: 80, rows: 24 });
      pty.emitData("Trust this folder?\r\n1. Trust and continue\r\n2. Quit");
      await vi.waitFor(() => expect(runtime.getStartupBlocker("task_1:agent", "codex")).toContain("folder trust"));
      pty.emitData("\u001B[H\u001B[2JAsk Codex to do anything");
      await vi.waitFor(() => expect(runtime.getStartupBlocker("task_1:agent", "codex")).toBeNull());
    } finally {
      runtime.disposeAll();
    }
  });

  test("maps Craig terminal-mode keys to PTY input and reserves ctrl+]", () => {
    expect(mapKeyToPtyInput("a")).toBe("a");
    expect(mapKeyToPtyInput("🚀")).toBe("🚀");
    expect(mapKeyToPtyInput("ENTER")).toBe("\r");
    expect(mapKeyToPtyInput("SHIFT_ENTER")).toBe("\n");
    expect(mapKeyToPtyInput("BACKSPACE")).toBe("\x7f");
    expect(mapKeyToPtyInput("UP")).toBe("\x1b[A");
    expect(mapKeyToPtyInput("TAB")).toBe("\t");
    expect(mapKeyToPtyInput("SHIFT_TAB")).toBe("\x1b[Z");
    expect(mapKeyToPtyInput("BACK_TAB")).toBe("\x1b[Z");
    expect(mapKeyToPtyInput("CTRL_C")).toBe("\x03");
    expect(isTerminalDetachKey("\u001D")).toBe(true);
  });

  test("emulates SGR color cells instead of storing ANSI text", async () => {
    const terminal = createTerminalEmulator({ columns: 20, rows: 5 });

    await writeTerminalEmulator(terminal, "\u001B[32mhello\u001B[0m");
    const rows = renderTerminalScreenRows(terminal);

    expect(rows[0]?.segments[0]).toEqual({
      text: "hello",
      style: expect.objectContaining({ fg: "0dbc79" }),
    });
  });

  test("preserves labeled OSC 8 links through wrapping, scrollback and overwrites", async () => {
    const terminal = createTerminalEmulator({ columns: 12, rows: 3 });
    const url = "http://127.0.0.1:4325/";
    await writeTerminalEmulator(terminal, `before\r\n\x1b]8;id=preview;${url}\x1b`);
    await writeTerminalEmulator(terminal, "\\Open preview here\x1b]8;;\x07 plain\r\nlast\r\n");
    const history = renderTerminalScreenRows(terminal, terminal.buffer.active.baseY);
    const links = history.flatMap((row) => row.segments).filter((segment) => segment.href);
    expect(links.map((segment) => segment.text).join("")).toBe("Open preview here");
    expect(links.every((segment) => segment.href === url)).toBe(true);
    expect(history.flatMap((row) => row.segments).find((segment) => segment.text.includes("plain"))?.href).toBeUndefined();
    await writeTerminalEmulator(terminal, "\x1b[r\x1b[H\x1b[2Jreplacement");
    expect(renderTerminalScreenRows(terminal).flatMap((row) => row.segments).some((segment) => segment.href)).toBe(false);
    terminal.dispose();
  });

  test("emulates clear-screen, cursor movement, carriage return, wrapping, and resize", async () => {
    const terminal = createTerminalEmulator({ columns: 6, rows: 4 });

    await writeTerminalEmulator(terminal, "abcdefg");
    expect(toPlainRows(terminal)).toEqual(["abcdef", "g"]);

    await writeTerminalEmulator(terminal, "\rZ");
    expect(toPlainRows(terminal)[1]).toBe("Z");

    await writeTerminalEmulator(terminal, "\u001B[2;4Hxy");
    expect(toPlainRows(terminal)[1]).toBe("Z  xy");

    await writeTerminalEmulator(terminal, "\u001B[H\u001B[2Jafter");
    expect(toPlainRows(terminal)).toEqual(["after"]);

    terminal.resize(10, 3);
    await writeTerminalEmulator(terminal, "\u001B[3;9H!");
    expect(renderTerminalScreenRows(terminal)[2]?.segments.map((segment) => segment.text).join("").trimEnd()).toBe("        !");
  });

  test("spawns one process-local PTY per mock task and forwards writes into the emulator", async () => {
    const fakePty = createFakePty();
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      env: { TERM: "xterm-256color" },
      spawn: vi.fn(() => fakePty),
    });

    const initial = runtime.ensureSession("task_20260430_02", "task_20260430_02:terminal", { columns: 80, rows: 24 });
    runtime.writeKey("a");
    runtime.writeKey("ENTER");
    fakePty.emitData("ok\r\n");
    await vi.waitFor(() => expect(runtime.getViewState("task_20260430_02:terminal").rows[0]?.segments[0]?.text).toContain("ok"));
    const updated = runtime.getViewState("task_20260430_02:terminal");

    expect(initial.status).toBe("running");
    expect(fakePty.writes).toEqual(["a", "\r"]);
    expect(updated.rows[0]?.segments[0]?.text).toContain("ok");
  });

  test("delivers one safely encoded prompt to the requested tab without changing the attached tab", () => {
    const firstPty = createFakePty();
    const secondPty = createFakePty();
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      env: { TERM: "xterm-256color" },
      spawn: vi.fn()
        .mockReturnValueOnce(firstPty)
        .mockReturnValueOnce(secondPty),
    });

    runtime.ensureSession("task_1", "task_1:agent", { columns: 80, rows: 24 });
    runtime.ensureSession("task_2", "task_2:agent", { columns: 80, rows: 24 });
    runtime.writeToSession("task_1:agent", "\u001b[200~review this\nthen report\u001b[201~");
    runtime.writeToSession("task_1:agent", "\r");
    runtime.write("attached input");

    expect(firstPty.writes).toEqual(["\u001b[200~review this\nthen report\u001b[201~", "\r"]);
    expect(secondPty.writes).toEqual(["attached input"]);
  });

  test("observes submitted input, output, and process exits as session activity", () => {
    const fakePty = createFakePty();
    const onActivity = vi.fn();
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      env: { TERM: "xterm-256color" },
      spawn: vi.fn(() => fakePty),
      onActivity,
    });

    runtime.ensureSession("task_1", "task_1:agent", { columns: 80, rows: 24 });
    expect(onActivity).toHaveBeenLastCalledWith(expect.objectContaining({
      taskId: "task_1",
      tabId: "task_1:agent",
      sessionState: "running",
    }));
    onActivity.mockClear();

    runtime.writeKey("a");
    expect(onActivity).not.toHaveBeenCalled();
    runtime.writeKey("ENTER");
    expect(onActivity).toHaveBeenLastCalledWith(expect.objectContaining({ sessionState: "running" }));

    fakePty.emitData("working");
    expect(onActivity).toHaveBeenLastCalledWith(expect.objectContaining({ sessionState: "running" }));

    fakePty.emitExit(7);
    expect(onActivity).toHaveBeenLastCalledWith(expect.objectContaining({
      sessionState: "exited",
      exitCode: 7,
    }));
  });

  test("retains spawn failures as activity until the tab is disposed", () => {
    const onActivity = vi.fn();
    const onActivityRemoved = vi.fn();
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      spawn: vi.fn(() => {
        throw new Error("agent executable missing");
      }),
      onActivity,
      onActivityRemoved,
    });

    expect(() => runtime.ensureSession("task_1", "task_1:agent", { columns: 80, rows: 24 }))
      .toThrow("agent executable missing");
    expect(runtime.getActivitySnapshots()).toEqual([
      expect.objectContaining({ tabId: "task_1:agent", sessionState: "failed" }),
    ]);

    runtime.disposeSession("task_1:agent");
    expect(runtime.getActivitySnapshots()).toEqual([]);
    expect(onActivityRemoved).toHaveBeenCalledWith("task_1:agent");
  });

  test("does not emit or update activity while observation is disabled", () => {
    const fakePty = createFakePty();
    const onActivity = vi.fn();
    const onActivityRemoved = vi.fn();
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      spawn: vi.fn(() => fakePty),
      activityEnabled: false,
      onActivity,
      onActivityRemoved,
    });

    runtime.ensureSession("task_1", "task_1:agent", { columns: 80, rows: 24 });
    fakePty.emitData("preview disabled");
    expect(runtime.getActivitySnapshots()).toEqual([]);
    expect(onActivity).not.toHaveBeenCalled();

    runtime.setActivityEnabled(true);
    expect(runtime.getActivitySnapshots()).toEqual([
      expect.objectContaining({ tabId: "task_1:agent", sessionState: "running" }),
    ]);
    expect(onActivity).toHaveBeenCalledTimes(1);

    runtime.setActivityEnabled(false);
    const retainedSnapshot = runtime.getActivitySnapshots()[0];
    fakePty.emitData("disabled again");
    expect(runtime.getActivitySnapshots()[0]).toEqual(retainedSnapshot);
    expect(onActivityRemoved).not.toHaveBeenCalled();
  });

  test("reuses a terminal screen snapshot until PTY output changes it", async () => {
    const fakePty = createFakePty();
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      env: { TERM: "xterm-256color" },
      spawn: vi.fn(() => fakePty),
    });

    runtime.ensureSession("task_20260430_02", "task_20260430_02:terminal", { columns: 80, rows: 24 });
    const initialRows = runtime.getViewState("task_20260430_02:terminal").rows;
    expect(runtime.getViewState("task_20260430_02:terminal").rows).toBe(initialRows);

    fakePty.emitData("updated\r\n");
    await vi.waitFor(() => expect(runtime.getViewState("task_20260430_02:terminal").rows).not.toBe(initialRows));
  });

  test("answers core terminal capability probes so runner CLIs can finish bootstrapping", () => {
    const fakePty = createFakePty();
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      env: { TERM: "xterm-256color" },
      spawn: vi.fn(() => fakePty),
    });

    runtime.ensureSession("task_20260430_02", "task_20260430_02:agent", { columns: 80, rows: 24 });
    fakePty.emitData("\u001B[6n\u001B[c\u001B[?u\u001B]10;?\u001B\\\u001B]11;?\u001B\\");

    expect(fakePty.writes).toEqual([
      "\u001B[1;1R",
      "\u001B[?1;2c",
      "\u001B[?0u",
    ]);
  });

  test("does not inject OSC color responses into interactive tabs", () => {
    const agentPty = createFakePty();
    const terminalPty = createFakePty();
    const spawn = vi.fn()
      .mockReturnValueOnce(agentPty)
      .mockReturnValueOnce(terminalPty);
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      env: { TERM: "xterm-256color" },
      spawn,
    });

    runtime.ensureSession("task_20260430_02", "task_20260430_02:agent", { columns: 80, rows: 24 });
    runtime.ensureSession("task_20260430_02", "task_20260430_02:terminal", { columns: 80, rows: 24 });
    agentPty.emitData("\u001B]10;?\u001B\\\u001B]11;?\u001B\\");
    terminalPty.emitData("\u001B]10;?\u001B\\\u001B]11;?\u001B\\");

    expect(agentPty.writes).toEqual([]);
    expect(terminalPty.writes).toEqual([]);
  });

  test("a worktree shell accepts user input but cannot receive automated agent prompts", () => {
    const agent = createFakePty();
    const shell = createFakePty();
    const spawn = vi.fn().mockReturnValueOnce(agent).mockReturnValueOnce(shell);
    const runtime = new PtyRuntime({ workspaceRoot: "/tmp", directCommand: true, shell: "/bin/sh", spawn });
    try {
      runtime.ensureSession("task", "agent", { columns: 80, rows: 24 }, {
        cwd: "/tmp", command: [process.execPath], returnToShell: true,
        env: { CRAIG_AGENT_CAPABILITY: "token", CRAIG_AGENT_TAB_ID: "agent", CRAIG_TASK_ID: "task" },
      });
      runtime.resize({ columns: 112, rows: 32 });
      agent.emitExit(0);
      expect(spawn).toHaveBeenLastCalledWith("/bin/sh", ["-l"], expect.objectContaining({ cwd: "/tmp", cols: 112, rows: 32 }));
      const env = spawn.mock.calls[1]![2].env;
      expect(env.CRAIG_TASK_ID).toBe("task");
      expect(env.CRAIG_AGENT_CAPABILITY).toBeUndefined();
      expect(env.CRAIG_AGENT_TAB_ID).toBeUndefined();
      expect(runtime.hasRunningSession("agent")).toBe(false);
      expect(runtime.getRunningAgentCapabilities()).toEqual([]);
      expect(runtime.getActivitySnapshots()[0]).toMatchObject({ sessionState: "exited", exitCode: 0 });
      expect(() => runtime.writeToSession("agent", "queued prompt\r")).toThrow("not running");
      runtime.writeToSession("agent", "pwd", true);
      runtime.writeKey("ENTER");
      expect(shell.writes).toEqual(["pwd", "\r"]);
      shell.emitExit(0);
      expect(runtime.getViewState("agent").status).toBe("exited");
      expect(spawn).toHaveBeenCalledTimes(2);
    } finally { runtime.disposeAll(); }
  });

  test("restarts an exited PTY session when the task is reattached", async () => {
    const firstPty = createFakePty();
    const secondPty = createFakePty();
    const spawn = vi.fn()
      .mockReturnValueOnce(firstPty)
      .mockReturnValueOnce(secondPty);
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      env: { TERM: "xterm-256color" },
      spawn,
    });

    runtime.ensureSession("task_20260430_02", "task_20260430_02:terminal", { columns: 80, rows: 24 });
    firstPty.emitExit(0);
    await vi.waitFor(() => expect(runtime.getViewState("task_20260430_02:terminal").status).toBe("exited"));

    runtime.ensureSession("task_20260430_02", "task_20260430_02:terminal", { columns: 90, rows: 30 });
    runtime.writeKey("b");

    expect(spawn).toHaveBeenCalledTimes(2);
    expect(firstPty.kill).toHaveBeenCalledTimes(1);
    expect(secondPty.writes).toEqual(["b"]);
    expect(runtime.getViewState("task_20260430_02:terminal").status).toBe("running");
  });

  test("spawns the PTY inside the selected task worktree when the session spec resolves one", async () => {
    const worktreePath = "/tmp/craig/task-worktree";
    const spawn = vi.fn(() => createFakePty());
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      env: { TERM: "xterm-256color" },
      spawn,
      resolveSessionSpec: () => ({
        cwd: worktreePath,
        command: [],
      }),
    });

    runtime.ensureSession("task_20260430_02", "task_20260430_02:terminal", { columns: 80, rows: 24 });

    expect(spawn).toHaveBeenCalledWith(
      "/bin/zsh",
      [],
      expect.objectContaining({
        cwd: worktreePath,
      }),
    );
  });

  test("passes session env overrides into spawned PTYs", async () => {
    const spawn = vi.fn(() => createFakePty());
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      env: { TERM: "xterm-256color", GIT_CEILING_DIRECTORIES: "/tmp/existing" },
      spawn,
      resolveSessionSpec: () => ({
        cwd: "/tmp/craig/task-bundle",
        command: [],
        env: { GIT_CEILING_DIRECTORIES: "/tmp/existing:/tmp/craig/task-bundle" },
      }),
    });

    runtime.ensureSession("task_20260430_02", "task_20260430_02:terminal", { columns: 80, rows: 24 });

    expect(spawn).toHaveBeenCalledWith(
      "/bin/zsh",
      [],
      expect.objectContaining({
        env: expect.objectContaining({
          GIT_CEILING_DIRECTORIES: "/tmp/existing:/tmp/craig/task-bundle",
        }),
      }),
    );
  });

  test("boots command tabs through the shell so they fall back to the same terminal", () => {
    const spawn = vi.fn(() => createFakePty());
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      env: { TERM: "xterm-256color" },
      spawn,
      resolveSessionSpec: () => ({
        cwd: "/tmp/craig/task-worktree",
        command: ["/bin/echo", "ready"],
      }),
    });

    runtime.ensureSession("task_20260430_02", "task_20260430_02:agent", { columns: 80, rows: 24 });

    expect(spawn).toHaveBeenCalledWith(
      "/bin/zsh",
      ["-lc", "'/bin/echo' 'ready'; exec '/bin/zsh' -l"],
      expect.objectContaining({
        cwd: "/tmp/craig/task-worktree",
      }),
    );
  });

  test("scrolls the attached terminal viewport through scrollback", async () => {
    const fakePty = createFakePty();
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      env: { TERM: "xterm-256color" },
      spawn: vi.fn(() => fakePty),
    });

    runtime.ensureSession("task_20260430_02", "task_20260430_02:terminal", { columns: 12, rows: 4 });
    fakePty.emitData("line1\r\nline2\r\nline3\r\nline4\r\nline5\r\nline6\r\n");
    await vi.waitFor(() => expect(runtime.getViewState("task_20260430_02:terminal").rows.some((row) => row.segments.some((segment) => segment.text.includes("line6")))).toBe(true));

    runtime.scrollViewport(-2);
    const scrolled = runtime.getViewState("task_20260430_02:terminal").rows.map((row) => row.segments.map((segment) => segment.text).join(""));

    expect(scrolled.join("\n")).toContain("line3");
    expect(scrolled.join("\n")).toContain("line4");
  });

  test("retains Codex inline transcript growth in scrollback above its composer", async () => {
    const fakePty = createFakePty();
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      spawn: vi.fn(() => fakePty),
    });
    const tabId = "task_1:agent";
    runtime.ensureSession("task_1", tabId, { columns: 20, rows: 6 });
    fakePty.emitData("one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nprompt");
    // Codex grows a top-aligned scroll region with CSI S, which may be split
    // across PTY chunks. xterm's default SU drops 'one' and 'two' entirely.
    fakePty.emitData("\x1b[1;5r\x1b[2");
    fakePty.emitData("S");
    await vi.waitFor(() => expect(runtime.getViewState(tabId).rows[0]?.segments.map((part) => part.text).join("").trimEnd()).toBe("three"));
    expect(runtime.getViewState(tabId).rows[5]?.segments.map((part) => part.text).join("")).toContain("prompt");

    runtime.scrollViewport(-2);
    const history = runtime.getViewState(tabId);
    expect(history.scrolledBack).toBe(true);
    expect(history.rows[0]?.segments.map((part) => part.text).join("").trimEnd()).toBe("one");
    expect(history.rows[1]?.segments.map((part) => part.text).join("").trimEnd()).toBe("two");
    runtime.scrollViewport(2);
    expect(runtime.getViewState(tabId).rows[5]?.segments.map((part) => part.text).join("")).toContain("prompt");
    runtime.disposeAll();
  });

  test("keeps alternate-screen and interior-region scrolling out of terminal history", async () => {
    const terminal = createTerminalEmulator({ columns: 20, rows: 6 });
    await writeTerminalEmulator(terminal, "one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nprompt");
    await writeTerminalEmulator(terminal, "\x1b[2;5r\x1b[2S");
    expect(terminal.buffer.active.baseY).toBe(0);
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe("one");
    await writeTerminalEmulator(terminal, "\x1b[?1049h\x1b[r\x1b[2S");
    expect(terminal.buffer.active.baseY).toBe(0);
    terminal.dispose();
  });

  test.each(["", "\x1b[?6h"])("preserves the screen, cursor and colors while retaining CSI S history (origin %j)", async (origin) => {
    const terminal = createTerminalEmulator({ columns: 20, rows: 6 });
    const baseline = createTerminalEmulator({ columns: 20, rows: 6 });
    const output = `one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nprompt\x1b[1;5r${origin}\x1b[4;3H\x1b[32m\x1b[2S!`;
    await new Promise<void>((resolve) => baseline.write(output, resolve));
    // Exercise arbitrary PTY boundaries, including inside escape sequences.
    await Promise.all([...output].map((char) => writeTerminalEmulator(terminal, char)));
    expect(renderTerminalScreenRows(terminal)).toEqual(renderTerminalScreenRows(baseline));
    expect(terminal.buffer.active.cursorX).toBe(baseline.buffer.active.cursorX);
    expect(terminal.buffer.active.cursorY).toBe(baseline.buffer.active.cursorY);
    expect(terminal.buffer.active.baseY).toBe(2);
    expect(baseline.buffer.active.baseY).toBe(0);
    terminal.dispose();
    baseline.dispose();
  });

  test("does not interpret scroll-like text inside an OSC string as terminal history", async () => {
    const terminal = createTerminalEmulator({ columns: 20, rows: 6 });
    await writeTerminalEmulator(terminal, "\x1b]2;title\x1b[");
    await writeTerminalEmulator(terminal, "2S\x07visible");
    expect(terminal.buffer.active.baseY).toBe(0);
    expect(toPlainRows(terminal)).toEqual(["visible"]);
    terminal.dispose();
  });

  test("sessionTabIds returns ids of all open sessions and excludes disposed ones", async () => {
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      env: { TERM: "xterm-256color" },
      spawn: vi.fn(() => createFakePty()),
    });

    expect(runtime.sessionTabIds()).toEqual([]);

    runtime.ensureSession("task_1", "task_1:agent", { columns: 80, rows: 24 });
    runtime.ensureSession("task_1", "task_1:terminal", { columns: 80, rows: 24 });
    expect(runtime.sessionTabIds()).toEqual(expect.arrayContaining(["task_1:agent", "task_1:terminal"]));
    expect(runtime.sessionTabIds()).toHaveLength(2);

    runtime.disposeSession("task_1:agent");
    expect(runtime.sessionTabIds()).toEqual(["task_1:terminal"]);

    runtime.disposeAll();
    expect(runtime.sessionTabIds()).toEqual([]);
  });

  test("scrolling the viewport does not emit a runtime update by itself", async () => {
    const fakePty = createFakePty();
    const onUpdate = vi.fn();
    const runtime = new PtyRuntime({
      workspaceRoot: "/tmp/craig",
      shell: "/bin/zsh",
      env: { TERM: "xterm-256color" },
      spawn: vi.fn(() => fakePty),
      onUpdate,
    });

    runtime.ensureSession("task_20260430_02", "task_20260430_02:terminal", { columns: 12, rows: 4 });
    onUpdate.mockClear();
    runtime.scrollViewport(-2);

    expect(onUpdate).not.toHaveBeenCalled();
  });
});

function toPlainRows(terminal: ReturnType<typeof createTerminalEmulator>): string[] {
  return renderTerminalScreenRows(terminal)
    .map((row) => row.segments.map((segment) => segment.text).join("").trimEnd())
    .filter((row) => row.length > 0);
}

function createFakePty() {
  /* eslint-disable no-unused-vars */
  const dataListeners: Array<(...args: [string]) => void> = [];
  const exitListeners: Array<(...args: [{ exitCode: number }]) => void> = [];
  /* eslint-enable no-unused-vars */

  return {
    pid: 123,
    cols: 80,
    rows: 24,
    process: "zsh",
    handleFlowControl: false,
    writes: [] as Array<string | Buffer>,
    /* eslint-disable no-unused-vars */
    onData(listener: (...args: [string]) => void) {
      dataListeners.push(listener);
      return { dispose: vi.fn() };
    },
    onExit(listener: (...args: [{ exitCode: number }]) => void) {
      exitListeners.push(listener);
      return { dispose: vi.fn() };
    },
    /* eslint-enable no-unused-vars */
    on: vi.fn(),
    resize(columns: number, rows: number) {
      this.cols = columns;
      this.rows = rows;
    },
    clear: vi.fn(),
    write(input: string | Buffer) {
      this.writes.push(input);
    },
    kill: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    emitData(chunk: string) {
      for (const listener of dataListeners) {
        listener(chunk);
      }
    },
    emitExit(exitCode: number) {
      for (const listener of exitListeners) {
        listener({ exitCode });
      }
    },
  };
}
