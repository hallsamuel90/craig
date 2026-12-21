import { expect, test, vi } from "vitest";
import { createPasteInput } from "../src/ui/input/paste.js";
import { withUtf8InputBoundaries } from "../src/ui/input/utf8.js";

test("a split paste bypasses key handling and stays separate from submit", () => {
  const events: string[] = [];
  const parser = createPasteInput((chunk) => events.push("key " + chunk), (text) => events.push("paste " + text));
  const receive = withUtf8InputBoundaries(parser.receive);
  const paste = "\x1b[200~first\r\n\x1d\x1b[A🚀\tlast\x1b[201~";
  const data = Buffer.from("a" + paste + "\r");
  for (let split = 1; split < data.length; split++) {
    receive(data.subarray(0, split));
    receive(data.subarray(split));
    expect(events.splice(0)).toEqual(["key a", "paste " + paste, "key \r"]);
  }
});

test("large and consecutive pastes preserve one pair of markers per paste", () => {
  const writes: string[] = [];
  const parser = createPasteInput(() => { throw new Error("unexpected key"); }, (text) => writes.push(text));
  const body = "\x1b[200~" + "a🚀".repeat(100000) + "\x1b[201~";
  const next = "\x1b[200~next\x1b[201~";
  const receive = withUtf8InputBoundaries(parser.receive);
  const bytes = Buffer.from(body + next);
  for (let i = 0; i < bytes.length; i += 4093) receive(bytes.subarray(i, i + 4093));
  expect(writes.pop()).toBe(next);
  expect(writes.join("")).toBe(body);
  expect(writes.length).toBeLessThan(10);
});

test("ordinary Escape is released and reset discards a partial paste", () => {
  vi.useFakeTimers();
  try {
    const keys: string[] = [];
    const parser = createPasteInput((chunk) => keys.push(chunk.toString()), () => { throw new Error("unexpected paste"); });
    parser.receive(Buffer.from("\x1b"));
    vi.advanceTimersByTime(31);
    parser.receive(Buffer.from("\x1b[200~partial"));
    parser.reset();
    parser.receive(Buffer.from("a"));
    expect(keys).toEqual(["\x1b", "a"]);
  } finally { vi.useRealTimers(); }
});

test("an interrupted streaming paste closes before normal input resumes", () => {
  vi.useFakeTimers();
  try {
    const events: string[] = [];
    const parser = createPasteInput((chunk) => events.push("key " + chunk), (text) => events.push(text));
    parser.receive(Buffer.from("\x1b[200~" + "a".repeat(70000)));
    vi.advanceTimersByTime(10_000);
    parser.receive(Buffer.from("b"));
    expect(events).toEqual([expect.stringContaining("\x1b[200~a"), "\x1b[201~", "key b"]);
  } finally { vi.useRealTimers(); }
});
