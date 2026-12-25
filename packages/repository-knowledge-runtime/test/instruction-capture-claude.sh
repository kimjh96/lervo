#!/bin/sh
# The Claude provider of the owner-turn capture tests, linked into each test's own directory.
# It answers `--version` itself and starts Node only for a request.
if [ "$1" = "--version" ]; then
  echo "claude-instruction-capture-fixture 1.0.0"
  exit 0
fi
exec /usr/bin/env node "${0%/*}/provider.mjs" "$@"
