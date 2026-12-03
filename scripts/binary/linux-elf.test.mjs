import assert from "node:assert/strict";
import { test } from "node:test";
import { parseElf, versionOrder } from "./linux-elf.mjs";
import { targetConfig } from "./targets.mjs";

const runtime = {
  header: "  Class: ELF64\n  Machine: Advanced Micro Devices X86-64\n  Type: EXEC (Executable file)",
  program: "      [Requesting program interpreter: /lib64/ld-linux-x86-64.so.2]",
  dynamic: " 0x0001 (NEEDED) Shared library: [libc.so.6]\n 0x0001 (NEEDED) Shared library: [libstdc++.so.6]",
  versions: "Version needs section '.gnu.version_r' contains 2 entries:\n   0x0010: Name: GLIBCXX_3.4.30\n   0x0020: Name: GLIBC_2.9\n   0x0030: Name: GLIBC_2.34",
};
test("ELF audit records dependencies, dynamic loader and numerical glibc floor", () => {
  assert.ok(versionOrder("2.9", "2.34") < 0);
  assert.deepEqual(parseElf(runtime, "runtime", "2.36"), {
    interpreter: "/lib64/ld-linux-x86-64.so.2", needed: ["libc.so.6", "libstdc++.so.6"], glibcFloor: "2.34",
    symbolVersions: ["GLIBCXX_3.4.30", "GLIBC_2.34", "GLIBC_2.9"],
  });
  assert.equal(parseElf({ ...runtime, header: runtime.header.replace("EXEC", "DYN"), program: "" }, "addon", "2.36").interpreter, null);
});
test("ELF audit rejects wrong machine, loader, RPATH, private/above-floor symbols and unknown libraries", () => {
  for (const [key, value] of [
    ["header", runtime.header.replace("Advanced Micro Devices X86-64", "AArch64")],
    ["program", runtime.program.replace("ld-linux-x86-64.so.2", "ld-musl-x86_64.so.1")],
    ["dynamic", runtime.dynamic + "\n (RUNPATH) Library runpath: [/tmp/debug]"],
    ["dynamic", runtime.dynamic.replace("libstdc++.so.6", "libbad.so.1")],
    ["versions", runtime.versions + "\n Name: GLIBC_PRIVATE"],
    ["versions", runtime.versions + "\n Name: GLIBC_2.37"],
  ]) assert.throws(() => parseElf({ ...runtime, [key]: value }, "runtime", "2.36"));
  assert.throws(() => targetConfig("linux-arm64"), /Unsupported/);
  assert.notEqual(targetConfig("linux-x64").upstreamRuntimePathInventorySha256, targetConfig("darwin-arm64").upstreamRuntimePathInventorySha256);
});
