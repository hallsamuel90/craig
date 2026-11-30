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
pnpm install --frozen-lockfile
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
pnpm build:binary
cp dist/binary/build.json /tmp/craig-first-linux-build.json
pnpm build:binary
node -e '
  const first = require("/tmp/craig-first-linux-build.json");
  const second = require("./dist/binary/build.json");
  if (first.payloadIdentity !== second.payloadIdentity) throw Error("Linux payload identity changed on rebuild");
  console.log("Repeat Linux build payload identity:", second.payloadIdentity);
'
pnpm binary:audit --receipt dist/binary/audit-linux-x64.json
pnpm binary:smoke | tee dist/binary/linux-smoke.log
