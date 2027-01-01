#!/bin/bash
# Builds the workspace in the current directory as the checks do: the native files that another system
# made, in NATIVE_FILES, come first.
set -euo pipefail
node scripts/distribution/native-runtime-transfer.mjs restore "$NATIVE_FILES"
pnpm build
