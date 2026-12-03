import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { runtimeRequest } from "../src/shell/runtime/discovery.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });

test.each(["combined", "fragmented", "rejected", "disconnected"])("discovery waits for its matching reply: %s", async (mode) => {
  const root = await mkdtemp(path.join(tmpdir(), "craig-discovery-wire-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const endpoint = path.join(root, "runtime.sock");
  const sockets = new Set<Socket>();
  const requests: unknown[] = [];
  const server = createServer((socket) => {
    sockets.add(socket); socket.on("close", () => sockets.delete(socket));
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += String(chunk);
      if (!buffer.includes("\n")) return;
      const request = JSON.parse(buffer.slice(0, buffer.indexOf("\n")));
      requests.push(request);
      const events = `${JSON.stringify({ type: "lifecycle", state: "ready" })}\n${JSON.stringify({ id: 0, ok: false, error: "Unrelated reply" })}\n`;
      if (mode === "disconnected") { socket.end(events); return; }
      const reply = JSON.stringify({ id: request.id, ok: mode !== "rejected", protocolVersion: 10,
        ...(mode === "rejected" ? { error: "Discovery denied" } : {}) });
      if (mode === "fragmented") {
        socket.write(events + reply.slice(0, 4));
        setImmediate(() => socket.write(reply.slice(4) + "\n"));
      } else socket.write(events + reply + "\n");
    });
  });
  cleanup.push(() => new Promise<void>((resolve, reject) => {
    for (const socket of sockets) socket.destroy();
    server.close((error) => error ? reject(error) : resolve());
  }));
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(endpoint, resolve); });
  const result = runtimeRequest(endpoint, { type: "ping" });
  if (mode === "disconnected") await expect(result).rejects.toThrow("disconnected before responding");
  else await expect(result).resolves.toMatchObject({ id: 1, ok: mode !== "rejected", protocolVersion: 10,
    ...(mode === "rejected" ? { error: "Discovery denied" } : {}) });
  expect(requests).toEqual([{ type: "ping", id: 1 }]);
});
