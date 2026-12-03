import { runtimeMutationContext } from "./runtime/mutation-context.js";
import { requireWorkspaceRuntimeCapabilities } from "./runtime/discovery.js";
import { getClientRuntimeEndpoint } from "./runtime/endpoint.js";
import { createConnection, type Socket } from "node:net";

import type { CraigPaths } from "../state/craig-paths.js";
import { ensureRuntimeRunning } from "./runtime/start.js";
import { resolveRuntimeCompatibility } from "./runtime/compatibility.js";
import type { RuntimeHello } from "../domain/runtime/types.js";
import { hasLiveOrchestrationSupervisor } from "./orchestration-leader.js";

export async function wakeOrchestrationSupervisor(paths: CraigPaths): Promise<boolean> {
  const socket = await connect(getClientRuntimeEndpoint(paths).socketPath).catch(() => null);
  // Sandboxed workers may read workspace state but cannot connect to Unix
  // sockets. A fresh, live leader will poll their already-persisted commands.
  if (!socket) return hasLiveOrchestrationSupervisor(paths);
  try {
    const ping = await request(socket, { type: "ping" });
    if (!resolveRuntimeCompatibility(ping, ["orchestration"]).compatible) return false;
    await requireWorkspaceRuntimeCapabilities(paths, ping, ["orchestration"]);
    await request(socket, { type: "wakeOrchestration" });
    return true;
  } catch {
    return hasLiveOrchestrationSupervisor(paths);
  } finally {
    socket.end();
  }
}

export async function disposeDaemonSessions(paths: CraigPaths, tabIds: string[]): Promise<boolean> {
  if (tabIds.length === 0) return true;
  const socket = await connect(getClientRuntimeEndpoint(paths).socketPath).catch(() => null);
  if (!socket) return false;
  try {
    const ping = await request(socket, { type: "ping" });
    if (!resolveRuntimeCompatibility(ping, ["orchestration"]).compatible) return false;
    await requireWorkspaceRuntimeCapabilities(paths, ping, ["orchestration"]);
    for (const tabId of tabIds) await request(socket, { type: "disposeSession", tabId });
    return true;
  } catch {
    return false;
  } finally {
    socket.end();
  }
}

export async function ensureDaemonAgentSession(
  paths: CraigPaths,
  input: {
    taskId: string;
    tabId: string;
    cwd: string;
    command: string[];
    env?: Record<string, string>;
  },
): Promise<void> {
  await ensureRuntimeRunning(paths);
  const socket = await connect(getClientRuntimeEndpoint(paths).socketPath);
  try {
    const ping = await request(socket, { type: "ping" });
    await requireWorkspaceRuntimeCapabilities(paths, ping, ["delegatedLaunch"]);
    await request(socket, {
      type: "ensureSession",
      taskId: input.taskId,
      tabId: input.tabId,
      size: { columns: 120, rows: 36 },
      spec: { cwd: input.cwd, command: input.command, ...(input.env ? { env: input.env } : {}) },
    });
  } finally {
    socket.end();
  }
}

interface Response extends RuntimeHello {
  id: number;
  ok: boolean;
  protocolVersion?: number;
  error?: string;
}

let requestId = 1;

function request(socket: Socket, input:
  | { type: "ping" | "wakeOrchestration" }
  | { type: "disposeSession"; tabId: string }
  | {
      type: "ensureSession";
      taskId: string;
      tabId: string;
      size: { columns: number; rows: number };
      spec: { cwd: string; command: string[]; env?: Record<string, string> };
    },
): Promise<Response> {
  const id = requestId++;
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timeout = setTimeout(() => {
      cleanup();
      socket.destroy();
      reject(new Error("Craig PTY daemon request timed out."));
    }, 1_000);
    const onData = (chunk: Buffer | string) => {
      buffer += String(chunk);
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let response: Response;
        try { response = JSON.parse(line) as Response; }
        catch {
          cleanup();
          reject(new Error("Invalid Craig PTY daemon response."));
          return;
        }
        // Launching subscribes this socket to asynchronous terminal updates.
        // Only the matching acknowledgement can decide this request's outcome.
        if (response?.id === id) {
          cleanup();
          if (!response.ok) reject(new Error(response.error ?? "Craig PTY daemon request failed."));
          else resolve(response);
          return;
        }
        newline = buffer.indexOf("\n");
      }
    };
    const cleanup = () => {
      clearTimeout(timeout);
      socket.off("data", onData);
    };
    socket.on("data", onData);
    socket.write(`${JSON.stringify({ ...input, id, admissionToken: runtimeMutationContext.getStore() })}\n`);
  });
}

function connect(socketPath: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}
