import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { archiveFiles, digest, makePayload, manifestOf } from "./artifact.mjs";
import { checkCombinedTap, getPublicTap, prepareCombined, verifyCombinedAsset, verifyCombinedDestination } from "./combined-release.mjs";
import { renderFormula, validatePolicy, validateReleaseTarget } from "./release-plan.mjs";
import { targetConfig } from "./targets.mjs";

const tapPath = "Formula/craig-cli.rb";
const version = "0.23.1", tag = `craig-cli@${version}`, commit = "b".repeat(40), policy = "unnotarized-preview";
function fixture(target, sha = commit, overrides = {}) {
  const { node, nodeAbi, nodeArchiveSha256, upstreamRuntimePathInventorySha256 } = targetConfig(target);
  const payload = makePayload([{ path: "cli.js", bytes: Buffer.from(target) }]);
  const mac = target === "darwin-arm64";
  const metadata = { format: 1, node, nodeAbi, nodeArchiveSha256, upstreamRuntimePathInventorySha256, version, commit: sha, target, dirty: false,
    payloadIdentity: payload.identity, signing: mac ? "ad-hoc-development-only" : "unsigned-linux", notarized: mac ? false : null,
    ...(mac ? {} : { linkage: { glibcFloor: "2.34" } }), ...overrides };
  const name = `craig-${version}-${target}.tar.gz`;
  const bytes = archiveFiles([{ path: "craig", bytes: Buffer.from(target), mode: 0o755 }, { path: "LICENSE", bytes: Buffer.from("MIT") },
    { path: "THIRD_PARTY_NOTICES", bytes: Buffer.from("Fixture") }, { path: "build.json", bytes: Buffer.from(JSON.stringify(metadata)) },
    { path: "payload-manifest.json", bytes: Buffer.from(JSON.stringify({ identity: payload.identity, files: manifestOf(payload.files) })) }]);
  return { bytes, sum: `${digest(bytes)}  ${name}\n`, receipt: { format: 1, name, sha256: digest(bytes), metadata } };
}
test("combined release rejects wrong target, source, checksum, receipts, and platform qualification", () => {
  const asset = fixture("linux-x64");
  const verify = (input, target = "linux-x64") => verifyCombinedAsset(input, target, version, commit, policy, validatePolicy);
  assert.equal(verify(asset).metadata.signing, "unsigned-linux");
  assert.equal(verify(fixture("darwin-arm64"), "darwin-arm64").metadata.signing, "ad-hoc-development-only");
  assert.throws(() => verify({ ...asset, sum: "invalid" }), /checksum mismatch/);
  assert.throws(() => verify({ ...asset, receipt: {} }), /audit receipt/);
  assert.throws(() => verify(fixture("linux-x64", "a".repeat(40))));
  assert.throws(() => verify(fixture("linux-x64", commit, { dirty: true })));
  assert.throws(() => verify(asset, "darwin-arm64"));
  assert.throws(() => verify(fixture("linux-x64", commit, { notarized: true })));
  assert.throws(() => verify(fixture("linux-x64", commit, { linkage: { glibcFloor: "2.37" } })), /glibc bound/);
  assert.throws(() => verify(fixture("darwin-arm64", commit, { signing: "developer-id" }), "darwin-arm64"), /ad-hoc/);
});

test("combined destination refuses an earlier version and any prior checksum or platform asset", () => {
  const names = ["craig-0.23.1-darwin-arm64.tar.gz", "craig-0.23.1-linux-x64.tar.gz", "SHA256SUMS"];
  const remote = { tag, tagCommit: commit, assets: [] };
  assert.doesNotThrow(() => verifyCombinedDestination(tag, commit, names, remote));
  assert.throws(() => verifyCombinedDestination("craig-cli@0.23.0", commit, names, remote), /new stable version/);
  assert.throws(() => verifyCombinedDestination(tag, commit, names, { ...remote, tagCommit: "a".repeat(40) }), /Remote tag/);
  for (const name of names) assert.throws(() => verifyCombinedDestination(tag, commit, names, { ...remote, assets: [{ name }] }), /cannot overwrite/);
});

test("assembly produces exact reviewed archive bytes, full checksums, and an applyable tap upgrade", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "craig-combined-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "checkout");
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
  mkdirSync(path.join(root, "packages/cli"), { recursive: true });
  mkdirSync(path.join(root, "packaging/homebrew"), { recursive: true });
  const template = readFileSync(new URL("../../packaging/homebrew/craig-cli.rb.in", import.meta.url), "utf8");
  writeFileSync(path.join(root, "packaging/homebrew/craig-cli.rb.in"), template);
  writeFileSync(path.join(root, "packages/cli/package.json"), JSON.stringify({ version }));
  git("init", "-b", "main");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture");
  git("tag", tag);
  const head = git("rev-parse", "HEAD");
  const targets = ["darwin-arm64", "linux-x64"];
  const buildPaths = targets.map((target) => path.join(dir, target));
  for (const [i, target] of targets.entries()) {
    const folder = buildPaths[i];
    const { receipt, sum, bytes } = fixture(target, head);
    mkdirSync(folder);
    writeFileSync(path.join(folder, receipt.name), bytes);
    writeFileSync(path.join(folder, "SHA256SUMS"), sum);
    writeFileSync(path.join(folder, `audit-${target}.json`), JSON.stringify(receipt));
  }
  const baseFormula = renderFormula(template, "0.23.0", "https://github.com/hallsamuel90/craig/releases/download/craig-cli%400.23.0/craig-0.23.0-darwin-arm64.tar.gz", "e".repeat(64));
  const output = path.join(dir, "combined");
  const options = { args: [policy, tag, ...buildPaths, output], root, validatePolicy, renderFormula,
    remoteTarget: () => ({ tag, tagCommit: head, assets: [] }), tapSource: async () => ({ path: tapPath, commit, bytes: Buffer.from(baseFormula) }) };
  let checks = 0;
  await assert.rejects(prepareCombined({ ...options, remoteTarget: () => ({ tag, tagCommit: head,
    assets: checks++ === 0 ? [] : [{ name: "SHA256SUMS" }] }) }), /cannot overwrite/);
  await prepareCombined(options);
  await assert.rejects(prepareCombined(options), /already exists/);
  const read = (name, encoding) => readFileSync(path.join(output, name), encoding);
  const plan = JSON.parse(read("release-assets.json"));
  assert.equal(plan.enabled, false);
  assert.throws(() => validateReleaseTarget(plan, { tag, tagCommit: head, assets: [] }), /inventory/);
  assert.equal(plan.tap.baseCommit, commit);
  assert.equal(plan.tap.path, tapPath);
  await checkCombinedTap(plan, options.tapSource);
  await assert.rejects(checkCombinedTap({ ...plan, tap: { ...plan.tap, path: undefined } }, options.tapSource), /Plan must pin/);
  await assert.rejects(checkCombinedTap({ ...plan, tap: { ...plan.tap, path: "Formula/craig.rb" } }, options.tapSource), /Plan must pin/);
  await assert.rejects(checkCombinedTap({ ...plan, tap: { ...plan.tap, baseCommit: "c".repeat(40) } }, options.tapSource), /tap head changed/);
  await assert.rejects(checkCombinedTap({ ...plan, tap: { ...plan.tap, previousSha256: "c".repeat(64) } }, options.tapSource), /formula changed/);
  await assert.rejects(checkCombinedTap(plan, async () => ({
    path: tapPath, commit, bytes: Buffer.from(baseFormula.replace("class CraigCli", "class Craig")),
  })), /canonical CraigCli/);
  assert.equal(plan.tap.diffSha256, digest(read("tap-upgrade.diff")));
  for (const asset of plan.assets) assert.equal(asset.sha256, digest(read(asset.name)));
  assert.equal(read("SHA256SUMS", "utf8"), plan.assets.slice(0, 2).map((asset) => `${asset.sha256}  ${asset.name}\n`).join(""));
  const tap = path.join(dir, "tap");
  mkdirSync(path.join(tap, "Formula"), { recursive: true });
  writeFileSync(path.join(tap, tapPath), baseFormula);
  execFileSync("git", ["apply", path.join(output, "tap-upgrade.diff")], { cwd: tap });
  assert.equal(digest(readFileSync(path.join(tap, tapPath))), plan.tap.formulaSha256);
  assert.match(read("craig-cli.rb", "utf8"), /craig-0\.23\.1-darwin-arm64\.tar\.gz/);
  assert.match(read("craig-cli.rb", "utf8"), /^class CraigCli < Formula$/m);
  assert.doesNotMatch(read("tap-upgrade.diff", "utf8"), /Formula\/craig\.rb/);
  assert.deepEqual(readdirSync(path.join(tap, "Formula")), ["craig-cli.rb"]);
  assert.ok(!readdirSync(output).includes("craig.rb"));
});

test("live tap lookup requests only the canonical path at the current main commit", async () => {
  const paths = [];
  let move = false, missing = false;
  const bytes = Buffer.from("class CraigCli < Formula\nend\n");
  const fetchPublic = async (url, { headers }) => {
    assert.equal(headers.authorization, undefined);
    const path = new URL(url).pathname + new URL(url).search;
    paths.push(path);
    if (path.endsWith("/commits/main")) {
      return Response.json({ sha: move && paths.length === 3 ? "d".repeat(40) : commit });
    }
    if (missing) return new Response(null, { status: 404 });
    return Response.json({ path: tapPath, type: "file", encoding: "base64", content: bytes.toString("base64") });
  };
  assert.deepEqual(await getPublicTap(fetchPublic), { path: tapPath, commit, bytes });
  assert.deepEqual(paths, [
    "/repos/hallsamuel90/homebrew-tap/commits/main",
    `/repos/hallsamuel90/homebrew-tap/contents/${tapPath}?ref=${commit}`,
    "/repos/hallsamuel90/homebrew-tap/commits/main",
  ]);
  paths.length = 0;
  move = true;
  await assert.rejects(getPublicTap(fetchPublic), /changed during lookup/);
  paths.length = 0;
  missing = true;
  await assert.rejects(getPublicTap(fetchPublic), /HTTP 404/);
  assert.equal(paths.length, 2, "Must not fall back to the old formula path");
});
