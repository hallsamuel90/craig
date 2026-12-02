import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";

vi.mock("../src/shell/runtime/start.js", () => ({ ensureRuntimeRunning: vi.fn(async () => undefined) }));
import { ensureDaemonAgentSession } from "../src/shell/pty-daemon-orchestration.js";
import { getClientRuntimeEndpoint } from "../src/shell/runtime/endpoint.js";
import { getCraigPaths } from "../src/state/craig-paths.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });

test.each([
  { fragmented: false, rejection: false },
  { fragmented: true, rejection: false },
  { fragmented: true, rejection: true },
])("delegated launch matches acknowledgements (fragmented: $fragmented, rejection: $rejection)", async ({ fragmented, rejection }) => {
  const root = await mkdtemp(path.join(tmpdir(), "craig-orchestration-wire-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const paths = getCraigPaths(root);
  const received: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket); socket.on("close", () => sockets.delete(socket));
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += String(chunk);
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const request = JSON.parse(buffer.slice(0, newline)) as { id: number; type: string };
        buffer = buffer.slice(newline + 1);
        received.push(request.type);
        const reply = JSON.stringify(request.type !== "ping" && rejection
          ? { id: request.id, ok: false, error: "Launch denied" }
          : { id: request.id, ok: true, protocolVersion: 10 });
        if (request.type === "ping") socket.write(`${reply}\n`);
        else {
          // ensureSession subscribes its caller to terminal updates before the reply.
          socket.write(`${JSON.stringify({ type: "update", tabId: "task:agent", view: { status: "running", rows: [] } })}\n`);
          socket.write(`${JSON.stringify({ id: request.id - 1, ok: false, error: "Unrelated reply" })}\n`);
          if (fragmented) {
            socket.write(reply.slice(0, 4));
            setImmediate(() => socket.write(`${reply.slice(4)}\n`));
          } else socket.write(`${reply}\n`);
        }
      }
    });
  });
  cleanup.push(() => new Promise<void>((resolve, reject) => {
    for (const socket of sockets) socket.destroy();
    server.close((error) => error ? reject(error) : resolve());
  }));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(getClientRuntimeEndpoint(paths).socketPath, resolve);
  });
  const launch = ensureDaemonAgentSession(paths, {
    taskId: "task", tabId: "task:agent", cwd: root, command: ["fixture-agent"],
  });
  if (rejection) await expect(launch).rejects.toThrow("Launch denied");
  else await expect(launch).resolves.toBeUndefined();
  expect(received).toEqual(["ping", "ensureSession"]);
});
