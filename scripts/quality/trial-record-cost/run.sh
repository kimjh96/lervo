#!/bin/sh
# run.sh <out> <every> <offset> <minutes>: runs every n-th test file with each variant in turn until
# the minutes are over. Each round starts with another variant, so none is always first.
set -eu
out=$1 every=$2 offset=$3 limit=$(($(date +%s) + $4 * 60))
mkdir -p "$out"
files=$(git ls-files 'packages/*/test/*.test.ts' 'apps/cli/test/*.test.ts' 'scripts/*/test/*.test.mjs' |
  sort | awk -v n="$every" -v o="$offset" 'NR % n == o')
echo "$files" | wc -l
order="off on early fb flush"
round=0
while [ "$(date +%s)" -lt "$limit" ]; do
  round=$((round + 1))
  for variant in $order; do
    ledger=$(mktemp -d)
    start=$(date +%s%N)
    status=0
    COST_VARIANT=$variant COST_ROUND=$round COST_OUT=$out LERVO_CI_TEST_FUNCTIONS=off \
      LERVO_CI_TEST_LEDGER_DIRECTORY=$ledger \
      pnpm exec vitest run --maxWorkers=2 --config=scripts/quality/trial-record-cost/vitest.config.mjs \
      $files > "$out/log-$variant-$round.txt" 2>&1 || status=$?
    wall=$((($(date +%s%N) - start) / 1000000))
    echo "WALL {\"variant\":\"$variant\",\"round\":$round,\"wall\":$wall,\"status\":$status}" | tee -a "$out/wall.txt"
    rm -rf "$ledger"
  done
  order="${order#* } ${order%% *}"
done
