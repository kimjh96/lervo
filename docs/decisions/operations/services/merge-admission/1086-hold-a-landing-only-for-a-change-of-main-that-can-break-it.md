# ADR-1086: Hold a landing only for a change of main that can break it

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0889](../continuous-integration/0889-hold-only-the-pull-requests-a-list-entry-names.md), decisions 1 and 4 (which files are lists); [ADR-0800](../continuous-integration/0800-verify-the-ade-inside-the-required-check.md) (which ADE change of `main` holds the ADE pull requests)
Amended by: [ADR-1193](1193-let-one-run-on-main-land-what-passed.md) (for a landing: every other commit on `main` builds it anew)
Related: [ADR-1047](1047-land-passed-pull-requests-together-through-one-verified-landing.md), `pli_c58076c3f99c743d997a12c3`

## Context

A landing verifies up to 10 heads at once (ADR-1047). A pull request that merges beside the queue can hold it, and then every head in it is verified again. ADR-1047 accepted that cost without a count.

The first 23 hours of the queue were counted, from 2026-12-27T22:16:15Z to 2026-12-28T21:05Z:

- 70 pull requests merged through a landing. 52 merged another way, about 34 of them in one hand-made bundle.
- 13 pushes beside the queue arrived while a landing was open. 4 of them held it:

| Landing | Push that held it                       | Reason of the hold                                  | First pass to merge |
| ------- | --------------------------------------- | --------------------------------------------------- | ------------------- |
| #2726   | a hand-made bundle of 780 files (#2623) | shared inputs                                       | 69 min              |
| #2738   | ADE release #2729                       | both sides changed an ADE input                     | 46 min              |
| #2802   | ADE release #2800                       | the same, and both changed `apps/ade/Cargo.lock`    | 15 min              |
| #2865   | #2808                                   | both changed `scripts/code-convention-reviews.json` | 55 min              |

The bundle could break the landing. Three of the four holds came from changes that say little about it:

- **The review registry is a list.** `scripts/code-convention-reviews.json` has one entry for each long source file. #2808 and #2865 changed entries of different files. The registry was not among the lists of ADR-0889, so the shared file held the landing.
- **An ADE release changes no behavior.** It writes the new version into four files, writes the notes, and removes the release intents. It still held every pull request that changed anything the ADE reads.

## Decision

1. **The review registry is the fourth list.** A change to its entries selects by the paths they name, as ADR-0889 decides. Another field, such as the line threshold, or an unreadable registry counts as a change to the whole file.
2. **An ADE release holds only a pull request that changed one of its files.** The push is a release when it changes the notes and `apps/ade/package.json`, and each version file it changes differs only in lines that name the version. Its notes, intents, and version files then no longer hold a pull request for being ADE inputs. Everything else in the same push holds as before.
3. **A shared version file still holds.** A pull request can add a crate to `Cargo.lock` with the old version. That merges without a conflict and fails the version check, so it is verified again.
4. **What cannot be read counts as an ordinary change.** The `hold` job logs which file it was.
5. **Direct merges stay possible.** All 8 ordinary ones after the bundle came from one agent's script, which is corrected apart from this decision. The other 4 were release pull requests, which cannot wait for a landing. Reconsider this when a direct merge that is neither a release nor a fix for a red `main` holds a landing again.

`scripts/shared/ade-version-files.mjs` names the version files for both the release and this rule. Quality scripts may therefore import from `scripts/shared/`, as the distribution and release scripts do.

## Consequences

- **Fewer heads are held.** The 33 newest pushes to `main` by 2026-12-28T21:05Z were replayed with the last known head of each pull request open at the time. The old rule selects 320 heads and the new one 295. For landings it is 4 and 2. The later heads make these estimates.
- **#2802 would still be held,** because it changed `Cargo.lock` too.
- **Most holds have another cause.** 157 of the 295 come from shared inputs, which this decision does not change.
- **One case is left to the run on `main`.** A pull request that changes how the release check reads a version is no longer verified again after a release. ADR-0889 accepts the same limit for the lists.
- **A release push costs up to 8 more API reads.** Another push costs none for this rule.
- **Seen on GitHub:** three ADE releases merged beside an open landing from 2026-12-29 to 2026-12-31, and none of the landings was verified again. Each kept the first attempt of its Code quality run:

| ADE release | Merged               | Landing | Run of the landing | Landing merged after |
| ----------- | -------------------- | ------- | ------------------ | -------------------: |
| #2983       | 2026-12-29T16:17:11Z | #2991   | 52553622512        |               14 min |
| #3062       | 2026-12-30T04:05:08Z | #3067   | 52670878556        |                7 min |
| #3107       | 2026-12-30T13:43:28Z | #3120   | 52757906821        |               10 min |

- **Only #2991 changed files under `apps/ade`,** so only it shows the new rule: the `hold` job of #2983 (run 52561808513) found 0 of 17 open pull requests affected. The old rule could also have passed the other two.
- **Not seen yet:** a landing that shares a version file with an ADE release (decision 3), and one beside a push that changes only the review registry (decision 1).

## Verification

- `scripts/quality/test/ci-main-moved.test.mjs` replays three of the pushes through `hold` with the recorded files. #2808 does not hold #2865, and #2729 does not hold #2738. #2800 holds #2802 by the shared path. It also checks that another line threshold, another crate version, an added line, an ADE source file in the same push, and a refused read still hold.
- `scripts/quality/test/code-convention-reviews.test.mjs` and `scripts/release/test/ade-version-files.test.mjs` check both comparisons.
