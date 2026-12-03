import { execFileSync } from "node:child_process";

const libraries = new Set([
  "ld-linux-x86-64.so.2", "libatomic.so.1", "libc.so.6", "libdl.so.2",
  "libgcc_s.so.1", "libm.so.6", "libpthread.so.0", "libstdc++.so.6", "libutil.so.1",
]);
export function versionOrder(a, b) {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const difference = (x[i] ?? 0) - (y[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}
export function parseElf({ header, program, dynamic, versions }, kind, maximum) {
  if (!/^\s*Class:\s+ELF64$/m.test(header)
      || !/^\s*Machine:\s+Advanced Micro Devices X86-64$/m.test(header)
      || !(kind === "runtime" ? /^\s*Type:\s+(EXEC|DYN)\b/m : /^\s*Type:\s+DYN\b/m).test(header)) throw new Error("Expected Linux x64 ELF");
  const interpreter = program.match(/Requesting program interpreter: ([^\]]+)/)?.[1] ?? null;
  if (interpreter !== (kind === "runtime" ? "/lib64/ld-linux-x86-64.so.2" : null)) throw new Error("Unexpected ELF interpreter");
  const needed = [...dynamic.matchAll(/\(NEEDED\)\s+Shared library: \[([^\]]+)\]/g)].map((match) => match[1]).sort();
  if (!needed.includes("libc.so.6") || needed.some((lib) => !libraries.has(lib))
      || /\((?:RPATH|RUNPATH|AUDIT|DEPAUDIT|FILTER|AUXILIARY)\)/.test(dynamic)) throw new Error("Unexpected ELF library linkage");
  const needs = versions.split("Version needs section")[1] ?? "";
  const names = [...needs.matchAll(/Name:\s+(\S+)/g)].map((match) => match[1]);
  const glibc = names.filter((name) => name.startsWith("GLIBC_")).map((name) => name.slice(6));
  if (!glibc.length || glibc.some((version) => !/^\d+(?:\.\d+)+$/.test(version))) throw new Error("Unknown glibc version requirement");
  const glibcFloor = glibc.sort(versionOrder).at(-1);
  if (versionOrder(glibcFloor, maximum) > 0) throw new Error(`ELF requires glibc ${glibcFloor}, above allowed ${maximum}`);
  return { interpreter, needed, glibcFloor, symbolVersions: [...new Set(names)].sort() };
}
export function inspectElf(file, kind, maximum) {
  const read = (flag) => execFileSync("/usr/bin/readelf", ["--wide", flag, file], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  return parseElf({ header: read("-h"), program: read("-l"), dynamic: read("-d"), versions: read("-V") }, kind, maximum);
}
