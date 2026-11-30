# Linux x64 standalone preview and combined release preparation

The standalone preview embeds Node **26.13.0** (native ABI **147**), Craig and its
current terminal stack. Users do not install Node, npm or Bun to start Craig or its
detached runtime processes. Git and your selected coding agent remain separate
requirements. GitHub CLI is needed for GitHub integrations.

## Compatibility

The qualification target is Debian 12 **x86_64**, GNU glibc **2.36**, running in a
digest-pinned Linux userspace on the GitHub Ubuntu 24.04 x64 runner kernel. The
container does not qualify an Ubuntu userspace or a stock Debian kernel.
`craig --binary-info` reports the executable and PTY addon's observed library,
symbol-version and glibc requirements separately. The higher symbol floor is not
a distro support claim. The audit rejects a glibc requirement above 2.36, musl,
non-x86_64 objects, unexpected libraries, dynamic linkage overrides and any loader
other than `/lib64/ld-linux-x86-64.so.2` for the executable. The system must provide
the recorded libraries, including `libatomic.so.1` and `libstdc++.so.6`. No system
shared libraries are included in the archive.

Other distros, older glibc, Alpine/musl, Linux ARM64, Windows and Intel Mac are
not qualified. Linux artifacts are unsigned. Verify the exact bytes against the
versioned GitHub Release checksum inventory. This is not a platform signature.
The macOS asset remains an [ad-hoc, unnotarized ARM64 preview](macos-preview-install.md).

## Download, install, and update manually

Use a [stable Craig GitHub Release](https://github.com/hallsamuel90/craig/releases).
A new npm release may not yet have standalone assets. Select a tag that has
**both archives and SHA256SUMS** for this combined preview. Never mix downloads
from different tags. The existing 0.23.0 release has only macOS assets.

Download `craig-<version>-linux-x64.tar.gz` and `SHA256SUMS` into an empty
directory. Set `version` to the exact release version. The complete checksum file
also contains a Mac entry, so select exactly the requested Linux row if you only
downloaded one archive.

```sh
version='<version>'
archive="craig-${version}-linux-x64.tar.gz"
awk -v file="$archive" '
  NF == 2 && $2 == file { line = $0; count++ }
  END { if (count != 1) exit 1; print line }
' SHA256SUMS > linux-checksum
sha256sum --check --strict linux-checksum
tar -xzf "$archive"
./craig --binary-info
./craig --help
```

Stop if any check fails. Keep the archive's `LICENSE` and
`THIRD_PARTY_NOTICES`. To install in a user-owned directory, place the verified
file in `~/.local/bin` and ensure that directory is on PATH. On upgrade, first
check which executable owns the install with `command -v craig`. Keep a copy of
the previous verified file and its archive. Use a new temporary file in the same
directory and rename it over the old standalone file. The rename should not
replace an installation managed by npm or a different package manager.

```sh
mkdir -p "$HOME/.local/bin"
next=$(mktemp "$HOME/.local/bin/.craig-next.XXXXXX")
install -m 0755 ./craig "$next" &&
  mv -fT -- "$next" "$HOME/.local/bin/craig"
```

Restart Craig deliberately when safe. To roll back, repeat the file replacement
with the retained verified binary, then recheck help and metadata. File rollback
does not promise workspace schema downgrades across arbitrary versions.
Do not delete caches to force a restart or remove resources in use by live
daemon or agent sessions. npm installs retain their existing update/restart path.
Craig never downloads replacements in the standalone channel.

Linux stores extracted resources under
`${XDG_CACHE_HOME:-$HOME/.cache}/craig/runtime-v1`. An unset, empty or relative
`XDG_CACHE_HOME` falls back to `$HOME/.cache`. An absolute override must have
safe ancestors and an owner-controlled cache root, and cannot contain symlinks,
dot components or non-sticky, writable shared ancestors. A root-owned sticky
ancestor such as `/tmp` may be traversed but cannot be the cache root. Craig
creates private managed subdirectories. The cache lives on a filesystem that allows the extracted native
addon to be mapped for execution. macOS keeps
`~/Library/Caches/craig/runtime-v1` without change. For either target, verified
immutable generations, locking, live PID leases, repair and prune behavior stay
in place. Concurrent launches can share a verified generation.

## Build, audit and test without publishing

Use the repository's pinned [Linux toolchain](../../scripts/binary/toolchain-linux-x64.json).
The Linux x64 CI job runs the pinned Debian container on an x64 Linux runner.
The image pins GCC, binutils, Python, sysroot and driver Node. The builder also
checks the GCC/readelf/glibc versions, hashes the official Node tarball before
extracting it, and verifies the exact node-pty and NAN source inputs in the
frozen-lockfile install before compiling. The standalone executable reloads its
own extracted addon during audit. This checks the actual SEA runtime ABI, not
just the driver or an inspection of headers. Node, Craig, the PTY dependency
and other bundled library notices are checked and shipped.

On a clean Linux x64 clone, reproduce the job with Docker:

```sh
image=$(node -p "require('./scripts/binary/toolchain-linux-x64.json').image")
docker run --rm --init --platform linux/amd64 \
  --user "$(id -u):$(id -g)" --env HOME=/tmp/craig-build-home --env CI=true \
  --mount "type=bind,source=$PWD,target=/opt/craig-standalone-checkout" --workdir /opt/craig-standalone-checkout \
  "$image" bash -euo pipefail scripts/binary/ci-linux.sh
```

Use a separate clone/output directory for each platform. CI builds the Linux
payload twice and compares its canonical identity, executes a relocated binary
under a fresh home and XDG cache, blocks Node/npm/Bun and their companion
executables on the CLI/agent child PATH, and checks for any attempted invocation.
It covers cold-start concurrency, corruption repair, lease retention,
daemon boot and control restart, existing attach, create-to-agent worktree cwd,
input/resize, diff/check and a GitHub integration probe. Codex and GitHub are
fixtures. The driver uses pinned Node; this is not a test without Node installed
anywhere. Mac qualification is separate through its hosted build, audit, smoke
and terminal soak. Historical authenticated Codex and Homebrew 0.23.0 evidence
applies to the one Mac only.

## One combined review candidate

After independent implementation review and merge, let Changesets publish the
new npm version and wait for its exact stable GitHub tag. Dispatch
`binary-build.yml` from the reviewed source with that new `release_tag` and the
explicit `unnotarized-preview` policy. Both platform jobs must pass their native checks and the seven standard
source/package gates. The
read-only assembly job downloads the exact archives and native audit receipts
from those jobs and emits one **craig-combined-review-candidate** artifact
containing:

- both unchanged versioned archives and one complete `SHA256SUMS`
- both host audit receipts and an explicitly disabled `release-assets.json`
  containing the exact tag, commit, asset and evidence hashes
- the proposed macOS-only `craig-cli.rb` and an applyable `tap-upgrade.diff`, pinned
  to the current public tap commit and prior `Formula/craig-cli.rb` hash. The
  formula is `CraigCli` and still installs the executable as `craig`

Local/read-only preparation from the same clean tag checkout is also possible:

```sh
pnpm binary:release:prepare --combined unnotarized-preview \
  "craig-cli@$version" dist/native-mac dist/native-linux dist/combined
```

The two input directories must contain their own archive, single-platform
`SHA256SUMS` and appropriate `audit-darwin-arm64.json` or `audit-linux-x64.json`.
They are evidence from native hosts, not a substitute for the native audits.
The assembler reads the public release using `gh` and the public tap over
unauthenticated HTTPS. It cannot publish.
It rejects 0.23.0 and earlier, a moved tag, and any pre-existing target asset or
`SHA256SUMS` at the chosen new tag. Keep the existing macOS archive and sums
untouched. The legacy single-target uploader cannot accept a combined plan.

Automatic macOS-only attachment is held for this release mode even if the old
repository policy variable is enabled. No policy variable should be enabled
for this rollout. Older workflow revisions are not changed retroactively. Do
not rerun an older eligible macOS-only publishing workflow. npm CI is unchanged.

Before any later publication, obtain human approval for the exact combined plan.
Check the remote tag and asset inventory again, reverify both archive hashes
against the plan and complete checksum file, and verify the candidate's host
qualifications. Do not retry, repair, delete or overwrite a partial or
conflicting remote upload. After publishing the approved files, verify the
public downloads and native installation/rollback before touching the tap.
Use the read-only tap check immediately before later approved publication and
again before an approved normal fast-forward tap update:

```sh
pnpm binary:release:prepare --check-tap dist/combined/release-assets.json
```

The check rereads the current main commit and canonical formula bytes. An old
manifest for `Formula/craig.rb`, a moved base, or a changed formula hash requires
new preparation and review. The combined candidate does not recreate the old
formula or modify the tap's rename map or compatibility alias.
