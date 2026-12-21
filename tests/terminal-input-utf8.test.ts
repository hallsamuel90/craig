import { expect, test } from "vitest";
import { withUtf8InputBoundaries } from "../src/ui/input/utf8.js";

test("preserves terminal bytes across every UTF-8 split without emitting incomplete characters", () => {
  const text = "\x1b[200~café 日本語 🚀\n\x1b[201~";
  const bytes = Buffer.from(text);
  for (let split = 1; split < bytes.length; split++) {
    const chunks: Buffer[] = [];
    const receive = withUtf8InputBoundaries((chunk) => chunks.push(chunk));
    receive(bytes.subarray(0, split));
    receive(bytes.subarray(split));
    expect(Buffer.concat(chunks)).toEqual(bytes);
    expect(chunks.every((chunk) => !chunk.toString("utf8").includes("�"))).toBe(true);
  }
  const chunks: Buffer[] = [];
  const receive = withUtf8InputBoundaries((chunk) => chunks.push(chunk));
  for (const byte of bytes) receive(Buffer.from([byte]));
  expect(Buffer.concat(chunks).toString("utf8")).toBe(text);
});
