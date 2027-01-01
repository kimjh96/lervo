#!/bin/bash
# One task of the trial: control, rest-<n>, build-<n>, compiler-<n>, sweep <part> <parts>.
set -euo pipefail
# Jobs that share the build changes and the untried faults, as many as the workflow has tasks for.
readonly TASK_PARTS=1
# Caught pairs that the control of the sweep hides; it has to find each.
readonly CONTROL_PAIRS=6
here="${RUNNER_TEMP}/planted"
out="${RUNNER_TEMP}/out"
tools="${RUNNER_TEMP}/tools"
record="${RUNNER_TEMP}/record"
name="${1%-*}"
part="${1##*-}"
export TEST_FILES="${here}/test-files.json" KNOWN_MISSES="${here}/known-misses.json" CAUGHT="${RUNNER_TEMP}/caught.json"
# choose <expression over the state `s`, the results `r` and the part `k`>
choose() { node -e 'const fs = require("node:fs"); const s = JSON.parse(fs.readFileSync(process.argv[1])); const k = Number(process.argv[2]); process.stdout.write(String(eval(process.argv[3])));' "${here}/state.json" "$part" "$1"; }
mark() { node "${here}/marks.mjs" "$tools" . "$record" "${here}/faults.json" "${out}/marks.json" "$1"; }
# A second checkout beside the first one, so that two test files run at once.
second() { cp -a . "${RUNNER_TEMP}/second"; }

case "$name" in
  control)
    choose 'JSON.stringify(s.caught)' > "$CAUGHT"
    second
    CONTROL="$CONTROL_PAIRS" node "${here}/sweep.mjs" ".,${RUNNER_TEMP}/second" "${here}/faults.json" "${out}/control.json" 0 1 "${here}"/marks-*.json.gz
    ;;
  rest)
    node "${here}/run.mjs" . "${here}/faults.json" "$out" "rest-${part}" 1 "$(choose "s.untried.filter((_, i) => i % ${TASK_PARTS} === k).join()")"
    # The faults that no chosen test caught are marked too: the sweep looks for a test that does.
    node -e 'const fs = require("node:fs"); const [all, state] = process.argv.slice(1, 3).map((f) => JSON.parse(fs.readFileSync(f))); const tried = all.filter((f) => !f.skipped).map((f) => [f.id, f.caught]); fs.writeFileSync(process.argv[3], JSON.stringify(Object.fromEntries([...state.uncaught.map((id) => [id, []]), ...tried])));' "${out}/part-rest-${part}.json" "${here}/state.json" "${out}/caught.json"
    mark "${out}/caught.json"
    ;;
  build)
    node "${here}/build-kinds.mjs" "$tools" . "$record" "${here}/faults-build.json" "${out}/build.json" "$part" "$TASK_PARTS"
    ;;
  compiler)
    node "${here}/build-kinds.mjs" "$tools" . "$record" "${here}/faults-compiler.json" "${out}/build.json" 0 1
    ;;
  sweep)
    # The caught faults of the state were swept before.
    node -e 'const fs = require("node:fs"); fs.writeFileSync(process.argv[1], JSON.stringify(Object.assign({}, ...process.argv.slice(2).map((f) => JSON.parse(fs.readFileSync(f))))));' "$CAUGHT" "${RUNNER_TEMP}"/counted/trial-count-rest-*/caught.json
    second
    node "${here}/sweep.mjs" ".,${RUNNER_TEMP}/second" "${here}/faults.json" "${out}/sweep.json" "$2" "$3" "${RUNNER_TEMP}"/counted/trial-count-rest-*/marks.json
    ;;
  *) echo "unknown task $1"; exit 1 ;;
esac
