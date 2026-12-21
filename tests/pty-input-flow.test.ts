import { createConnection, createServer, type Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { DaemonPtyRuntimeClient } from "../src/shell/runtime/legacy-control.js";
import { getCraigPaths } from "../src/state/craig-paths.js";

test("a key burst retains key/raw/submit/detach order while waiting for acknowledgements", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "craig-input-flow-"));
  const endpoint = path.join(root, "input.sock");
  const received: Record<string, unknown>[] = [];
  const sockets = new Set<Socket>();
  let pending = 0;
  let highWater = 0;
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += String(chunk);
      while (buffer.includes("\n")) {
        const end = buffer.indexOf("\n");
        const request = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
        received.push(request);
        highWater = Math.max(highWater, ++pending);
        setImmediate(() => { pending--; socket.write(`${JSON.stringify({ id: request.id, ok: true })}\n`); });
      }
    });
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(endpoint, resolve));
  const socket = createConnection(endpoint);
  await new Promise<void>((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
  const client = new DaemonPtyRuntimeClient(socket, { paths: getCraigPaths(root), workspaceRoot: root });
  const keys = [..."pasted text".repeat(64)];
  const raw = "\x1b[200~unicode: café 日本語 🚀\nsecond line\x1b[201~";
  try {
    for (const key of keys) client.writeKey(key);
    client.write(raw);
    client.writeKey("ENTER");
    client.detach();
    await vi.waitFor(() => expect(received).toHaveLength(keys.length + 3), { timeout: 5_000 });
    expect(highWater).toBe(1);
    expect(received.map(({ type, key, input }) => ({ type, ...(key === undefined ? {} : { key }), ...(input === undefined ? {} : { input }) }))).toEqual([
      ...keys.map((key) => ({ type: "writeKey", key })),
      { type: "write", input: raw }, { type: "writeKey", key: "ENTER" }, { type: "detach" },
    ]);
  } finally {
    client.disposeAll();
    for (const connection of sockets) connection.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
