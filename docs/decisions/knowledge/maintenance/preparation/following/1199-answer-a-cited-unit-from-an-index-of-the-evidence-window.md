# ADR-1199: Answer a cited unit from an index of the evidence window

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-1177](1177-ask-for-execution-evidence-only-when-a-citation-needs-it.md) (a lint that asks no longer collects the whole window)
Amends: [ADR-0794](../../../../execution/verification/execution-evidence/0794-carry-the-verified-execution-window-forward-with-its-anchor.md) (the window's file holds the units of its members and of the verification results too; its shape is 2)
Related: [ADR-0554](../../../../execution/verification/0554-bound-what-a-reader-retains-never-history-length.md), [ADR-0649](../../../../execution/verification/0649-answer-knowledge-queries-past-unverifiable-evidence.md), [ADR-0834](../../../../execution/verification/execution-evidence/0834-read-only-the-carried-window-members-a-reader-can-use.md), [ADR-0840](../0840-read-the-evidence-window-apart-from-a-querys-scan.md)
Work record: `pli_ed13bc0c3b87ac06500c4b3f`

## Context

Since ADR-1177 `lervo knowledge lint` reads execution evidence only when a claim or a relation cites a unit that the repository does not hold. One such citation made every lint collect all of it again. ADR-0794 already carried the window from one collection to the next, so the log was not walked again. The rest still grew with the window: each member was loaded and checked against its hash, sorted, checked again, and given a unit. Each verification result was read from its CAS original and verified.

On the registered checkout of this repository, with 65,375 window members and 14 verification results, one answer took 1,086 to 1,318 ms of CPU time. About half of it went to making units of events that had not changed since the last lint.

## Decision

1. The file of the carried window holds the unit ID and the unit version of each member (`packages/repository-knowledge/src/execution-window-units.ts`). A member never changes and its position is never used again, so its row holds until the member leaves. An ask gives rows to the members that came since the last ask and drops those of members that left.
2. An ask first brings the window through the head of the event log, as a collection does, but reads of the carried members only the newest (`advanceVerifiedExecutionWindow`).
3. The index answers for the members that a page collection within the policy's limits returns, and no others. Each row holds the bytes of the members before it. The start of a run that fits a bound is therefore found in an index, not walked. `execution-event-pages.ts` holds the one rule for where pages start, for members in memory and for the index alike.
4. The same file holds the latest completion of each verification and the unit of its result (`verification-result-units.ts`). An ask reads the completions recorded since the last one, and verifies each new result against its CAS original, its event, and its suite as a collection does. It answers for the newest 256 results within 16 MiB, as ADR-0554 selects them.
5. Each hit is verified again before it is answered. A cited event's content must match its hash and give the cited unit. A cited result is read from its CAS original.
6. When the index cannot answer, the lint collects everything as before, and a failure is that collection's to report. This is the case when:
   - the window does not hold, or does not run through the event the ask began with, because a lock kept it from being brought there;
   - a member is missing or altered, or a unit row is not its member's;
   - an event, an original, or a suite cannot be read, a result cannot be verified, or two completions of one verification disagree;
   - the policy's file limit could refuse an event, or refuses a result;
   - the window's file cannot be opened, or another connection keeps its lock;
   - a build of another shape has made the file's tables its own since the ask opened it. Each transaction on the window checks the shape itself (`inWindow`), because an ask waits for originals between its transactions.

   A failure of the unit rows alone, such as a row that cannot be written, is no collection's to report. The lint fails with it as it is.

7. The rows name how units are derived: the unit versions of two fixed sources, one under each evidence adapter. Another project ID or another way to derive a unit gives other names, and the rows are made again. An ask that read results while another ask recorded rows, through a later event or for another project, leaves that one's rows as they are.

Only a lint that asks makes or reads the rows. Other readers of the window write none.

## Measurements

CPU time in ms of one ask, after 20 more events and one more verification result. The asked unit is in the middle of the window. Medians and ranges of 9 rounds, both ways in turn on the same log, which is held in memory. The load average was 46 to 55.

| Window members | Results |              Before |         After | First ask, before | First ask, after |
| -------------: | ------: | ------------------: | ------------: | ----------------: | ---------------: |
|         16,384 |     128 |       355 (340–421) |  12 (9 to 18) |               602 |              674 |
|         32,768 |     256 |       636 (565–838) | 15 (12 to 20) |             1,145 |            1,102 |
|         65,536 |     512 | 1,346 (1,109–1,596) | 18 (10 to 25) |             2,271 |            3,295 |

Four times the log added 6 ms, within the range of one size. The first ask has no window and walks the whole log.

With the real log of this repository (644,000 events, 65,375 members) and a window file in a temporary folder, five rounds took 1,086 to 1,318 ms before and 4 to 5 ms after. The first ask there made the rows in 1,513 ms. The file grew from 84.0 to 95.1 MB. The load average was 41 to 48.

Both ways gave the same answer in every round. These figures are of source bundles and of the ask alone, not of a whole lint. The effect in an installed release is unknown.

## Limits

- Once a day a collection walks the whole log again (ADR-0778). It replaces the members, and the next ask makes all rows again.
- A CAS original that was lost after its result was verified does not fail a lint that cites another unit, where a whole collection would fail. A lint that cites that result still does. So does any command that collects the evidence, such as `lervo migrate knowledge`.
- A member altered after its row was made is found when it is cited, when the window is collected whole, or at the daily walk. Until then a lint that cites another unit does not notice it.
- The same holds for the suite file of a verified result that is later damaged or names another suite: a lint that cites another result does not notice it, where a whole collection would fail. A new or cited result of that suite is verified against the file again.
- A completion event that was read is not read again until the daily walk, which checks every event against its hash. A lint that cites its result reads it at once.
- The rows of verification results stay after a result has left the window, because a later completion must agree with an earlier one. That is one row for each recorded verification, in a file that can be deleted at any time.
- A build from before this decision knows shape 1. When such a build and this one use the same checkout in turn, each makes the file's tables again, and each time one collection reads the window newest first. When the earlier build does so while an ask waits for an original, that ask leaves its answer to the whole collections. This ends when both are upgraded.
- `lervo knowledge query` still loads its own evidence, which is bounded to 4,096 events (ADR-0834).

## Failure and privacy

No event, state, or failure code is added. The rows hold digests, byte counts, event IDs, and verification IDs, and no content. Losing the file costs one collection.

## Alternatives

- **Keep the answer for the cited units.** An event leaves the window when enough others follow it, so the kept answer would still need the window's start. It would also be lost with each new citation.
- **Make the unit of each event when it is recorded.** Every writer would pay for a question that almost nobody asks. ADR-0794 rejected work at append time for the same reason.
- **Look up cited events in the event log.** A unit ID is a digest, so a citation does not say which event it names.

## Verification

- `packages/repository-knowledge/test/cited-evidence-index.test.ts` records events and results in a fixed pseudo-random order. After each of 25 rounds it asks for every unit that the history ever had, and for versions it never had, and compares the answer with that of both whole collections from the first event. It does so with no bound reached, with the count bound, and with the byte bound.
- The same file counts what an ask reads: the events that came since and the originals of new and cited results. It covers each case of decision 6, another project, also at the same time, another store in the place of the first, a window replaced by the daily walk or by another build, a build of shape 1 that makes the tables its own while an ask reads an original, and page starts against a walk over the sources.
- `packages/repository-knowledge/test/evidence-when-cited.test.ts`: a lint whose index answers collects nothing.
- 43 faults were put into the changed modules one at a time, and the two files above failed for each. They first missed two: the results of another store left beside those of the asked one, and two new completions that disagree with each other. A test now covers each.
