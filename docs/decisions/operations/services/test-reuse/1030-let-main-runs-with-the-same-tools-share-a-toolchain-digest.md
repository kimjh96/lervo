# ADR-1030: Let main runs with the same tools share a toolchain digest

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md), Stage 2 (which environment variables G holds)
Related: [ADR-0998](../continuous-integration/0998-read-each-ci-run-into-the-shadow-history-once.md), [Shadow contract](../../../../foundation/ci-test-reuse-shadow.md), `pli_9163b097d0b1c1fe1005815d`

## Context

An earlier result can be reused only under the same toolchain digest G. G holds every environment variable except a list of names known to differ on every run. In the 30 shards of five passed `main` runs of 2026-12-26, no two had the same G, so no test file could be reused. Five variables outside the list caused it:

- **`GITHUB_ARTIFACTS` and `GITHUB_ARTIFACTS_LIST`** (30 values each). A newer Actions runner added these step command files. The list named the five older ones, so a runner update alone ended every match.
- **`npm_execpath`** (30 values) and **`npm_lifecycle_script`** (6). `pnpm test` sets them for the script it starts: the path of the pnpm that runs it, and the command with its shard number.
- **`LERVO_CI_TEST_PROFILE`** (3 values). The plan hands it to the shard to place its files. The isolation set-up deletes it before any test file loads, so no test can read it.

Adding the five names to the list would hold until the next runner or pnpm update.

## Decision

1. **A step command file is known by where it points.** The runner makes all of them in `_runner_file_commands` below `RUNNER_TEMP`. G leaves out every variable whose value is a path in there, whatever its name. No list names them.
2. **G names the step command files it left out,** as the component `stepCommandFiles`. The shadow scans closures for those names together with the fixed run-unique ones, so a file that can read one still reruns as `run_environment_read`. Two shards with different step command files do not share G.
3. **The shard starts Vitest with `pnpm exec vitest run`, not `pnpm test`.** The variables a package script adds then do not exist in the tests, instead of being hidden from G while a test could still read them. A test pins the command.
4. **What only the shard's own process reads is no part of G.** `CI_SHARD_PLACEMENT_ENVIRONMENT` is one list with two readers: the isolation set-up deletes those variables, and G leaves them out. A variable cannot be left out of G and still reach a test.
5. **Everything else stays in G,** including the ref, the event, `NODE_OPTIONS`, `GIT_HTTP_*`, and the two variables that name the runner's cloud.

## Consequences

- **Most shards can match.** Replayed on the recorded value digests of the same 30 shards, 30 different keys become 4. 21 shards of four runs share one, and 3 shards of three runs on another cloud share the second. The fifth run came with a workflow change and shares neither, as it should.
- **G changes once with this decision,** so no earlier result is reusable after the merge.
- **Shards on different clouds still never match.** Whether a result depends on the cloud is not known.
- **This alone does not make a file reusable.** Closures that are incomplete through `host_state` and `shard_written_input` are the next cause, in the [shadow gaps](../../../../foundation/ci-test-reuse-shadow-gaps.md).

## Verification

- `scripts/quality/test/ci-test-toolchain-digest.test.mjs`: fresh step command files, with a name no list holds, leave G equal. The same name pointing elsewhere, another variable below `RUNNER_TEMP`, and one more step command file change it. Every placement variable leaves G equal and is absent from the test's own process. The ref, the event, `NODE_OPTIONS` and the cloud still change G.
- `scripts/quality/test/ci-test-shadow-prediction.test.mjs`: a closure that names a step command file of the current shard reruns.
- `scripts/quality/test/code-quality-workflow.test.mjs` pins the command.
- Two real `main` runs share G: 15 of the 16 first-attempt shards of runs 52304732916, 52342235542 and 52347457628 on 2026-12-28 hold the same one, and the 16th ran on the second cloud.
- The fixed list gained `GITHUB_TRIGGERING_ACTOR` on 2026-12-29: a shard that a bot restarted never shared G with the first attempt, for that name alone.
