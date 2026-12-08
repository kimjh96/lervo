# ADR-0691: Salvage partial test ledgers from cancelled shards

Status: `accepted`
Decision date: 2026-11-30
Amended by: [ADR-0774](../../operations/services/continuous-integration/0774-run-the-code-quality-tests-in-six-shards.md) (A1: a trusted main run passed every shard of its own matrix)
Amends: [ADR-0565](../../operations/services/0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md) (Stage 1 ledgers and Stage 2 trust)

## Context

ADR-0565's ledger reporter writes a shard's ledger only when its Vitest run ends. A shard cancelled by a superseding push never gets there, so its upload finds nothing, although the workflow and ADR-0565 both say that a cancelled shard still has a ledger. A shard that ran tests without a ledger makes the shadow history incomplete, and an incomplete history reruns every file.

Of the 21 runs missing a ledger in the 30 hours before 2026-11-30, 20 were cancelled while their tests ran, and every shard of each still ran its upload step. The other one ran with the ledger switched off. The history was therefore never complete, and Stage 2 never predicted a reuse.

## Decision

- **The reporter keeps what a salvage needs.** When the run starts, it computes G once and writes it with the shard to `start.json`. As each file ends, it appends that file's result to `results.jsonl`. The full ledger at the end uses the same G.
- **A salvage step writes a partial ledger.** After the tests, under the same condition as the upload, a step writes a ledger marked `partial: true` when no full ledger exists. It holds only the files that finished, each with the shard's G and the salvage time. Process records of a file without a result stay out of its files. A last result line cut off mid-write is dropped; an unreadable earlier line leaves the shard without a ledger. Without `start.json` there is no G to compare, so nothing is written and the shard keeps no ledger.
- **Three rules keep a partial ledger from lending a result:**
  - A1: a run on `main`, by a push or the daily audit, is trusted only when it concluded `success` with all four shards passing, as a pull request already was. A superseded main run is cancelled and no longer trusted. Neither is a main run with a failed shard, which loses that run's passes as candidates.
  - A2: no prediction reuses a pass from a partial ledger, whatever its run's trust, because the closures of its files may not have been fully recorded. ADR-0565's rule 2 therefore needs a full ledger.
  - A3: a failure in a partial ledger revokes reuse under ADR-0565's rule 7, which compares only the file, the result, G and the time, so an incomplete closure does not weaken it. The salvage time is a few minutes after the result, which only lengthens the revocation.

## Consequences

- A cancelled shard now contributes the failures it saw, so the history can be complete while superseded runs exist.
- A1 makes fewer runs trusted, which can only lower predicted reuse.
- The salvage step never fails a shard, and `LERVO_CI_TEST_LEDGER=off` still disables the recorder, the reporter and the salvage.

## Verification

- `ci-test-shadow-run.test.mjs` classifies a cancelled main push, a main push with a failed shard, and a successful main push without shard jobs as untrusted (A1 alone).
- `ci-test-shadow-prediction.test.mjs` refuses a pass from a partial ledger of a trusted run while a full ledger beside it is reused (A2 alone), and revokes on a partial ledger's failure under the same G (A3).
- `ci-test-ledger-salvage.test.mjs` covers a missing start, an existing ledger, a cut-off last line, an unreadable earlier line, G and time on every file, and a partial ledger without results that reads as empty rather than missing.
- `ci-test-ledger-reporter.test.mjs` runs a real nested Vitest and checks `start.json` and one result line per finished file.
- `code-quality-workflow.test.mjs` checks the salvage step's place, condition, `continue-on-error` and limit.
