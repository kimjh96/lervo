# ADR-1003: Keep every waiting tag request and end its wait when it ends

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0767](../../operations/services/continuous-integration/0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md), decision 1 (a pinned request that waits is never replaced); [ADR-0788](../../operations/services/continuous-integration/0788-tag-the-ade-release-before-it-merges-and-drop-the-merge-command-hooks.md) (the same for the ADE)
Related: [CLI version and release management](../../../distribution/cli-version-management.md), `pli_bdb9e0f45ab39f5f4bd8fd87`

## Context

`release-preparation.yml` runs one at a time in the group `cli-release-preparation`. It takes a pinned tag request, and a run after each finished check of `main`. By default GitHub keeps one pending run per group and cancels the one before it.

- **What happened.** On 2026-12-26 the tag request of v0.106.3, run 51950427681, waited for a preparation run. A check of `main` ended meanwhile, and its run cancelled the request at 12:59:14Z. `wait-release.sh tag` read only the tag, so it waited on. A person noticed, and sent the request again 11 minutes later.
- **How often a run is replaced.** Of the last 100 runs, from 2026-12-25T11:59Z to 2026-12-26T13:50Z, 10 were cancelled: 9 of 95 that followed a check of `main`, and 1 of 5 dispatched ones.
- **Why one group.** A preparation run may move `lervo/release-cli` to a new head. If a tag request ran beside it, the tag could name the old head, and the new candidate would then claim a version whose tag names another commit. So a group for each tag request is no answer.

## Decision

1. **The group keeps every waiting run.** `release-preparation.yml` sets `queue: max`, with which GitHub keeps up to 100 pending runs in the group. The runs still go one at a time. `ade-release.yml` has the same shape, a pinned request beside runs of `main`, and sets it too.
2. **A pinned request names itself.** Its run is called `CLI release preparation pinned to PR #<number> at <head>`, as the ADE's names its pull request.
3. **The wait reads the request.** While the tag is absent, `wait-release.sh tag <version>` reads the newest pinned request whose head carries that version. When the request ended without success, the wait exits 1 with `release_tag_request_ended`, the run, how it ended, and the command that requests the tag again. It must read the same ended request in two rounds in a row, because a request just sent again can be listed late. A request it cannot read concludes nothing.

`ade-release-preparation.yml` keeps the default. Its runs only prepare from `main`, and the newest one covers the one it replaces.

## Consequences

- **Runs that were replaced now run.** About 9 in 100 more preparation runs take their turn. A tag request can wait behind them; most runs skip within seconds.
- **A candidate can start from a slightly older commit.** When no candidate is open, the oldest waiting run prepares it, where the newest did before. The later intent goes into the next release, as ADR-0767 already has it.
- **The wait costs at least two more reads a round** while the tag is absent: the list, and the version of the newest request's head. A head of another version is read once per wait.
- **A request sent before this decision has no such name.** The wait then says that no request is listed, and goes on as before.
- **The hundredth waiting run is still a limit.** GitHub cancels a run beyond it. The wait then reports the cancelled request.

## Verification

- `scripts/release/test/deploy-release-wait.test.mjs` covers a request that was cancelled, failed, waits, passed, was sent again, belongs to another version, or cannot be read. `release-preparation-workflow.test.mjs` holds the run's name to the one the wait looks for, and both workflow tests hold the queue.
- On GitHub, 2026-12-26: two throwaway groups each got three runs in one push. The group with `queue: max` kept two runs pending behind the first, with none cancelled 87 seconds after the push. The group without it cancelled one of its two waiting runs 9 seconds after the push. The four runs left were then cancelled by hand, so the two kept runs were not seen starting.
- Not shown yet: a real tag request that waits beside newer runs and keeps its place, which needs this change on `main`.
