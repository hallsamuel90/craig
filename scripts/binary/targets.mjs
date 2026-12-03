import { readFileSync } from "node:fs";

const mac = JSON.parse(readFileSync(new URL("./toolchain.json", import.meta.url)));
const linux = JSON.parse(readFileSync(new URL("./toolchain-linux-x64.json", import.meta.url)));
export const targets = Object.freeze({ [mac.target]: mac, [linux.target]: linux });
export const hostTarget = `${process.platform}-${process.arch}`;
export function targetConfig(target = hostTarget) {
  if (!Object.hasOwn(targets, target)) throw new Error(`Unsupported standalone target: ${target}`);
  return targets[target];
}
