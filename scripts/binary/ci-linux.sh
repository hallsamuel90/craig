#!/bin/bash
# Invoked by the read-only GitHub job in the digest-pinned amd64 image.
set -euo pipefail
test "$(uname -m)" = x86_64
cat /etc/os-release
uname -smr
getconf GNU_LIBC_VERSION
mkdir -p "$HOME"
npm install --prefix "$HOME/pnpm" --no-audit --no-fund pnpm@10.7.1
export PATH="$HOME/pnpm/node_modules/.bin:$PATH"
export LC_ALL=C.UTF-8
# Mount and HOME are separate filesystems. An explicit store keeps pnpm
# from creating an untracked .pnpm-store in the tagged checkout.
pnpm install --frozen-lockfile --store-dir "$HOME/pnpm-store"
test -z "$(git status --porcelain)" || { git status --short; exit 1; }
# Require the standard release gates on the pinned distro for exact-tag candidates.
if [[ ${FULL_GATES:-false} = true ]]; then
  pnpm test
  pnpm typecheck
  pnpm lint
  pnpm build
  pnpm build:npm
  pnpm package:audit
  pnpm package:smoke
fi
pnpm binary:test
test -z "$(git status --porcelain)" || { git status --short; exit 1; }
pnpm build:binary
cp dist/binary/build.json /tmp/craig-first-linux-build.json
pnpm build:binary
node -e '
  const first = require("/tmp/craig-first-linux-build.json");
  const second = require("./dist/binary/build.json");
  if (first.dirty || second.dirty) throw Error("Linux builds must use clean source");
  if (first.payloadIdentity !== second.payloadIdentity) throw Error("Linux payload identity changed on rebuild");
  console.log("Repeat Linux build payload identity:", second.payloadIdentity);
'
pnpm binary:audit --receipt dist/binary/audit-linux-x64.json
pnpm binary:smoke | tee dist/binary/linux-smoke.log
