# ADR-0998: Read each CI run into the shadow history once

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md), rule 1 (which runs the history holds); [ADR-0718](0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md), decision 2 (when the shadow loads)
Related: [Shadow contract](../../../../foundation/ci-test-reuse-shadow.md), `pli_055859f4e64ba9c4bf9967d6`

## Context

The `Test reuse shadow` job predicts which test files could have been reused, and compares each prediction with the result. Reuse can start only after 14 days of such comparisons without a false one (ADR-0565, Stage 2). None was made: all 60 shadow reports read on 2026-12-26 were incomplete with `ci_test_history_api_budget` and predicted no reuse.

Every shadow read the whole 30-hour window again, up to 10 requests for each run. The window held 425 completed runs that day, so the gate asked for up to 4,250 requests. GitHub gives the Actions token 1,000 an hour for the repository, and 250 of them stay free for releases. The cost grew with the runs that had already been read, and the gate read nothing at all when it could not pay for every one.

Most of those runs could not matter. The toolchain digest G covers `GITHUB_REF` and `GITHUB_EVENT_NAME`, and both a reuse and a revocation require the same G. A run of another branch or event therefore never changes a prediction. The 425 runs were in 155 groups of one event and one head branch, with a median of 2 runs and 110 in the largest, the pushes to `main`.

## Decision

1. **The history holds the runs of the current run's event and head branch.** GitHub filters the list. If G ever stops covering the ref or the event, this scope must widen with it. A test pins that both change G.
2. **Each run is read from GitHub once.** The shadow publishes what it read as the artifact `lervo-ci-test-history`, kept for two days: `history.json` names each run, its attempt, its trust, the shards whose ledgers it published and whether it published an input index, and `runs/<id>/` holds the ledgers and input index as the run published them. The next shadow opens the newest store that a listed run published and reads only the runs it lacks.
3. **GitHub's list decides, not the store.** A stored run counts only while the list still has it with the same attempt, since a rerun replaces its ledgers. A store that is missing or unreadable costs requests, never correctness, and the report says why it was not used. Each stored run is compared with the ledgers and index the list names, exactly like one just downloaded, because `gh run download` succeeds when one of several names is missing. A run that lacks a file leaves the store and makes the history incomplete: the missing ledger could hold the failure that revokes reuse.
4. **A window too large for one shadow is finished by later ones.** A shadow reads as many runs as its share of the token pays for, newest first, and stores them. While a run is left, the history is incomplete and every file reruns, as before. The reserve of 250 requests and the check before every eight runs stay.
5. **A run that could not be read is not stored.** It makes the history incomplete, and the next shadow tries it again.
6. **A run whose shards never started costs one request.** Its job list already shows that it has no ledger.
7. **The store takes its name only when it is whole.** A job stopped halfway publishes none, and the next shadow uses the one before.

The raw ledgers are stored rather than a digest of them, so the predictor reads the same bytes as before and no second format needs its own proof.

## Consequences

- **Cost follows new runs, not old ones.** On 2026-12-26 the pushes to `main` had 108 completed runs in the window, 30 of which ran tests. Loading them without a store took 380 requests and 102 seconds on a Mac. Loading them again from that store took 5 requests and 8 seconds.
- **The store costs transfer.** That store is 682 MB on disk and 76 MB compressed. Every shadow of `main` downloads and uploads about that much.
- **One failed read no longer costs the whole window,** but it still makes that shadow's history incomplete.
- **This does not make a file reusable by itself.** Two other causes stand. G's environment part differed in all 30 shards of five passed `main` runs, through values such as `GITHUB_ARTIFACTS` and `npm_execpath`. Three of those runs also had no complete closure in about 2,300 files each, mostly through `host_state` and `shard_written_input`. Both are follow-ups listed in the [shadow gaps](../../../../foundation/ci-test-reuse-shadow-gaps.md).

## Verification

- `scripts/quality/test/ci-test-shadow-history-store.test.mjs` runs shadows one after another against a fake GitHub: the third, fourth and fifth cost the same number of requests, a partial load is finished by the next shadow, a rerun is read again, a run outside the window leaves the store, and a store that is damaged, expired or published by an unlisted run is not used. A store that lost one of a run's two ledgers, and a download that left one out, both make the history incomplete.
- `scripts/quality/test/ci-test-shadow-history.test.mjs` keeps the reserve cases of ADR-0718 with shadows that load together.
- Read on GitHub on 2026-12-27, from the shadow reports of `main` published from 2026-12-26 12:00 to 2026-12-27 07:36 UTC. Of the 10 reports of commits without this change, 10 had `ci_test_history_api_budget` and none had a complete history. Of the 9 reports of commits with it, 1 had that code and 8 had a complete history. The 1 was the first: it had no store to open, read 94 of 106 runs with 224 requests, and left 12 to the next.
- The next 7 push reports each opened the store that an earlier run had published. Their lists held 104 to 108 runs, and they read the 1 to 13 that were missing with 16 to 55 requests. The ninth report was a scheduled run, whose history holds only scheduled runs.
- All 9 reports still predicted no reuse. In the 8 complete ones most files reran as `toolchain_changed`, the first of the two causes above.
