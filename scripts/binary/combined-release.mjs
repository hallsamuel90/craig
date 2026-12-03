// A combined candidate is review material only, not accepted by the old single-target uploader.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { auditDistribution, digest, payloadIdentity } from "./artifact.mjs";
import { versionOrder } from "./linux-elf.mjs";
import { targetConfig } from "./targets.mjs";

export const combinedTargets = ["darwin-arm64", "linux-x64"];
const stableTag = /^craig-cli@(\d+\.\d+\.\d+)$/;
const tapRepository = "hallsamuel90/homebrew-tap";
const formulaName = "craig-cli.rb";
const formulaPath = `Formula/${formulaName}`;
const sha = /^[a-f0-9]{40}$/;

export function verifyCombinedAsset({ bytes, sum, receipt }, target, version, commit, policy, validatePolicy) {
  const name = `craig-${version}-${target}.tar.gz`;
  const hash = digest(bytes);
  assert.equal(sum, `${hash}  ${name}\n`, "Per-target checksum mismatch");
  const files = new Map(auditDistribution(bytes, target).map((file) => [file.path, file.bytes]));
  const metadata = JSON.parse(files.get("build.json"));
  assert.deepEqual(receipt, { format: 1, name, sha256: hash, metadata }, "Missing or mismatched host audit receipt");
  assert.equal(metadata.format, 1);
  assert.equal(metadata.target, target);
  assert.equal(metadata.version, version);
  assert.equal(metadata.commit, commit);
  assert.equal(metadata.dirty, false);
  const config = targetConfig(target);
  for (const field of ["node", "nodeAbi", "nodeArchiveSha256", "upstreamRuntimePathInventorySha256"]) assert.equal(metadata[field], config[field]);
  const manifest = JSON.parse(files.get("payload-manifest.json"));
  assert.match(manifest.identity, /^[a-f0-9]{64}$/);
  assert.equal(manifest.identity, payloadIdentity(manifest.files));
  assert.equal(metadata.payloadIdentity, manifest.identity);
  if (target === "darwin-arm64") validatePolicy({ ...metadata, policy });
  else {
    assert.equal(metadata.signing, "unsigned-linux");
    assert.equal(metadata.notarized, null);
    assert.match(metadata.linkage.glibcFloor, /^\d+(?:\.\d+)+$/);
    assert.ok(versionOrder(metadata.linkage.glibcFloor, config.maxGlibc) <= 0, "Linux candidate exceeds the glibc bound");
  }
  return { name, sha256: hash, metadata };
}

export function verifyCombinedDestination(tag, commit, names, remote) {
  const version = stableTag.exec(tag)?.[1];
  assert.ok(version && versionOrder(version, "0.23.0") > 0, "Combined candidate must use a new stable version after 0.23.0");
  assert.ok(sha.test(commit) && remote.tag === tag && remote.tagCommit === commit, "Remote tag/commit mismatch");
  assert.ok(Array.isArray(remote.assets) && remote.assets.every((asset) => typeof asset?.name === "string"), "Invalid remote asset inventory");
  assert.ok(!remote.assets.some((asset) => names.includes(asset.name)), "Release already contains a candidate asset or SHA256SUMS; cannot overwrite");
}

export async function getPublicTap(fetchPublic = fetch) {
  // The Actions token is scoped to the Craig repository. Read this public
  // tap without sending the token to a different repository.
  async function get(route) {
    const response = await fetchPublic(`https://api.github.com/repos/${tapRepository}/${route}`, {
      redirect: "error", signal: AbortSignal.timeout(15000), headers: { accept: "application/vnd.github+json", "cache-control": "no-cache" },
    });
    if (!response.ok) throw new Error(`Public tap lookup failed: HTTP ${response.status}`);
    return response.json();
  }
  const { sha: commit } = await get("commits/main");
  assert.match(commit, sha);
  const result = await get(`contents/${formulaPath}?ref=${commit}`);
  assert.equal(result.type, "file");
  assert.equal(result.encoding, "base64");
  assert.equal(result.path, formulaPath, "Expected the canonical public Homebrew formula");
  assert.equal((await get("commits/main")).sha, commit, "Public tap main changed during lookup");
  return validateTapSnapshot({ path: result.path, commit, bytes: Buffer.from(result.content, "base64") });
}

function validateFormulaClass(bytes) {
  const classes = [...bytes.toString("utf8").matchAll(/^class (\w+) < Formula$/gm)].map((match) => match[1]);
  assert.deepEqual(classes, ["CraigCli"], "Expected the canonical CraigCli formula class");
}

function validateTapSnapshot(tap) {
  assert.equal(tap.path, formulaPath, "Expected the canonical Formula/craig-cli.rb path");
  assert.match(tap.commit, sha, "Invalid public tap main commit");
  validateFormulaClass(tap.bytes);
  return tap;
}

// Read-only preflight for a reviewed combined plan. Call again just before any
// separately authorized publication or tap update. No legacy formula fallback.
export async function checkCombinedTap(plan, tapSource = getPublicTap) {
  assert.ok(plan?.format === 2 && plan.enabled === false && plan.distribution === "combined-offline-review",
    "Expected a disabled combined review plan");
  assert.equal(plan.tap?.repository, tapRepository, "Unexpected Homebrew tap repository");
  assert.equal(plan.tap.path, formulaPath, "Plan must pin Formula/craig-cli.rb; prepare and review a new candidate");
  assert.match(plan.tap.baseCommit, sha, "Plan must pin the tap main head");
  assert.match(plan.tap.previousSha256, /^[a-f0-9]{64}$/, "Plan must pin the current formula hash");
  const tap = validateTapSnapshot(await tapSource());
  assert.equal(tap.commit, plan.tap.baseCommit, "Public tap head changed; prepare and review a new candidate");
  assert.equal(digest(tap.bytes), plan.tap.previousSha256, "Public formula changed; prepare and review a new candidate");
}

export async function prepareCombined({ args, root, renderFormula, validatePolicy, remoteTarget, tapSource = getPublicTap }) {
  const [policy, tag, mac, linux, destination, ...extra] = args;
  const version = stableTag.exec(tag ?? "")?.[1];
  if (!version || !["unnotarized-preview", "notarized"].includes(policy) || !mac || !linux || !destination || extra.length) {
    throw new Error("Use --combined <policy> <stable tag> <macOS audit directory> <Linux audit directory> <new output directory>");
  }
  // Apple notarization is not claimed or performed by this builder; an independently
  // notarized macOS receipt is required if choosing the stricter policy.
  const run = (command, commandArgs) => execFileSync(command, commandArgs, { cwd: root, encoding: "utf8", timeout: 30000 }).trim();
  const commit = run("git", ["rev-parse", "HEAD"]);
  assert.equal(run("git", ["rev-parse", `${tag}^{commit}`]), commit);
  assert.equal(run("git", ["status", "--porcelain"]), "", "Combined preparation requires clean tagged source");
  assert.equal(JSON.parse(readFileSync(path.join(root, "packages/cli/package.json"))).version, version);
  const directory = path.resolve(destination);
  assert.ok(!existsSync(directory), "Combined output already exists; choose a new directory");
  const sources = [mac, linux];
  const candidates = combinedTargets.map((target, index) => {
    const source = sources[index];
    const bytes = readFileSync(path.join(source, `craig-${version}-${target}.tar.gz`));
    const receiptBytes = readFileSync(path.join(source, `audit-${target}.json`));
    const qualification = verifyCombinedAsset({ bytes, receipt: JSON.parse(receiptBytes),
      sum: readFileSync(path.join(source, "SHA256SUMS"), "utf8") }, target, version, commit, policy, validatePolicy);
    return { ...qualification, bytes, receiptBytes, target };
  });
  assert.notEqual(candidates[0].metadata.payloadIdentity, candidates[1].metadata.payloadIdentity, "Platform payload identities must differ");
  const sums = candidates.map(({ name, sha256 }) => `${sha256}  ${name}\n`).join("");
  const assets = [...candidates.map(({ name, sha256 }) => ({ name, sha256 })), { name: "SHA256SUMS", sha256: digest(sums) }];
  const gh = (commandArgs) => run("gh", commandArgs);
  verifyCombinedDestination(tag, commit, assets.map(({ name }) => name), remoteTarget(gh, tag));
  const tap = validateTapSnapshot(await tapSource());
  const currentVersion = tap.bytes.toString("utf8").match(/^ {2}version "(\d+\.\d+\.\d+)"$/m)?.[1];
  assert.ok(currentVersion && versionOrder(version, currentVersion) > 0, "Tap proposal must upgrade the current version");
  // Recheck after the independent tap lookup, before emitting review material.
  verifyCombinedDestination(tag, commit, assets.map(({ name }) => name), remoteTarget(gh, tag));
  const formula = renderFormula(readFileSync(path.join(root, "packaging/homebrew", `${formulaName}.in`), "utf8"), version,
    `https://github.com/hallsamuel90/craig/releases/download/${encodeURIComponent(tag)}/${candidates[0].name}`, candidates[0].sha256);
  validateFormulaClass(Buffer.from(formula));
  mkdirSync(path.dirname(directory), { recursive: true });
  const staging = mkdtempSync(path.join(path.dirname(directory), ".combined-"));
  try {
    for (const { name, bytes, receiptBytes, target } of candidates) {
      writeFileSync(path.join(staging, name), bytes);
      writeFileSync(path.join(staging, `audit-${target}.json`), receiptBytes);
    }
    writeFileSync(path.join(staging, "SHA256SUMS"), sums);
    writeFileSync(path.join(staging, `${formulaName}.old`), tap.bytes);
    writeFileSync(path.join(staging, formulaName), formula);
    let diff;
    try { execFileSync("git", ["diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", "--", `${formulaName}.old`, formulaName], { cwd: staging, encoding: "utf8" }); }
    catch (error) {
      if (error.status !== 1 || !error.stdout?.startsWith("diff --git ")) throw error;
      const patch = error.stdout.slice(error.stdout.indexOf("\n--- ") + 1);
      const headers = `--- a/${formulaName}.old\n+++ b/${formulaName}\n`;
      assert.ok(patch.startsWith(headers), "Unexpected Homebrew diff headers");
      diff = `diff --git a/${formulaPath} b/${formulaPath}\n--- a/${formulaPath}\n+++ b/${formulaPath}\n` + patch.slice(headers.length);
    }
    assert.ok(diff, "Expected a Homebrew upgrade diff");
    writeFileSync(path.join(staging, "tap-upgrade.diff"), diff);
    rmSync(path.join(staging, `${formulaName}.old`));
    const plan = { format: 2, enabled: false, distribution: "combined-offline-review", policy, tag, commit, assets,
      candidates: candidates.map(({ target, metadata, receiptBytes }) => ({ target, metadata, auditReceiptSha256: digest(receiptBytes) })),
      tap: { repository: tapRepository, path: formulaPath, baseCommit: tap.commit, previousSha256: digest(tap.bytes),
        formulaSha256: digest(formula), diffSha256: digest(diff) } };
    writeFileSync(path.join(staging, "release-assets.json"), JSON.stringify(plan, null, 2) + "\n");
    assert.ok(!existsSync(directory), "Combined output already exists");
    renameSync(staging, directory);
  } finally { rmSync(staging, { recursive: true, force: true }); }
  console.log("Prepared offline combined candidate and tap diff; no release or tap writes.");
}
