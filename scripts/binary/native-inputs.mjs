import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export const linuxPtyInputs = ["binding.gyp", "package.json", "src/unix/pty.cc"];
export function linuxNanInputs(directory) {
  return ["package.json", "include_dirs.js", "LICENSE.md", ...readdirSync(directory).filter((name) => name.endsWith(".h"))];
}
export function nativeInputDigest(directory, files) {
  const manifest = [...files].sort().map((name) => {
    const file = path.join(directory, name);
    if (!lstatSync(file).isFile()) throw new Error(`Expected regular native input: ${name}`);
    return [name, createHash("sha256").update(readFileSync(file)).digest("hex")];
  });
  return createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
}
