# ADR-0973: Check agents' memory against the owner rules beside the cycles

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0951](0951-give-the-check-against-canon-calls-of-its-own-and-ask-first-about-what-reaches-agents.md) (where the check runs, its limit of calls, its result, and the stop for an upgrade), [ADR-0925](0925-check-every-memory-entry-against-each-owner-rule-once.md) (at most eight calls a cycle), [ADR-0810](../../maintenance/admission/0810-run-background-knowledge-one-call-at-a-time-while-turns-run.md) and [ADR-0675](../../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md) (one more provider process beside their limit, for one call), [ADR-0787](../../maintenance/admission/0787-assess-owner-turns-outside-the-foreground-share.md) (a memory check in flight does not defer an assessment)
Amended by: [ADR-0991](0991-let-the-check-against-canon-follow-its-answers.md) (the rest between calls follows the answers, not 30 seconds, and a refused call is tried again after three)
Amended by: [ADR-0996](0996-ask-a-changed-rule-about-many-entries-at-once.md) (a changed rule is asked about up to 20 settled entries in one call)
Amended by: [ADR-1065](../../documents/links/1065-compare-decision-records-beside-the-cycles.md) (the comparison of decision records fills the same gaps)
Amended by: [ADR-1062](1062-ask-about-a-contradiction-alone-before-it-holds-an-entry.md) (an entry just written or delivered waits behind open suspicions)
Amended by: [ADR-1079](1079-ask-about-an-entry-once-an-agent-reads-it.md) (a change in the store arms a pass too)
Amended by: [ADR-1147](../../maintenance/cycle-observation/1147-judge-beside-the-cycles-in-a-process-of-its-own.md) (a pass runs in a process of its own beside the resident)
Related: [ADR-0962](../../maintenance/admission/0962-read-the-days-ci-runs-outside-the-full-cycle.md) (work that only waits leaves the cycle), [agent memory entries](../../../../specifications/knowledge/knowledge-store/agent-memory-entries.md), pli_523f7997bf42d2b4dba840b0

## Context

ADR-0951 gave the check eight calls a cycle of its own. On the installed 0.105.20 it does not keep pace with the entries agents write. On 2026-12-25 the entries due a check grew from 3,498 to 3,661 in lervo and from 2,736 to 2,787 in axli.

**The cause.** The check only waits for answers from the provider, yet it waits inside a full cycle, and the host runs one full cycle at a time. Its pace is therefore eight calls times how often a repository's cycle comes, whatever the entries need. Cycles became rarer as more work moved into them. The median time from one cycle to the next, from the host log:

|                                      | lervo | axli  |
| ------------------------------------ | ----- | ----- |
| 2026-12-24, morning UTC              | 358 s | 437 s |
| 2026-12-25, on 0.105.20              | 744 s | 909 s |
| of which waiting for the slot (mean) | 446 s | 588 s |

Meanwhile the host's provider calls leave most of the time free. While a foreground turn runs, one background call may run at a time, and that lane is idle for most of each cycle, because a cycle also reads, writes, and waits.

## Decision

1. **The check runs beside full cycles.** The knowledge resident runs it as it reads the day's CI runs (ADR-0962): on a deadline of its own, one pass at a time in each repository, without the host's full-cycle slot. The end of a cycle arms a pass when none runs or is armed.
2. **One call starts every 30 seconds in each repository** while entries are due. There is no limit of calls a cycle. A pass ends after five minutes, and the next starts a second later and reads the entries again, so an entry just written or just delivered goes first. A pass that finds nothing due waits for the next cycle's end.
3. **Its call runs only into a gap.** Host admission knows it by a purpose of its own, `agent_memory_canon`. It starts only while no other background call runs on the host, of a cycle or of another repository's check. A refused call leaves no waiting row, spends no share, and is tried again after 10 seconds. While it runs, no other caller counts it, so a turn's or a cycle's call never waits for it. The cost of that is one more provider process on the host than ADR-0675 and ADR-0810 allow, for the length of one call. A provider pause, a missing delegation, and the call ceiling hold the check as before; it then tries again after five minutes.
4. **An upgrade no longer has to stop it.** ADR-0951 ended the check when an upgrade waited, because the upgrade waited for the slot the check held. It holds none now. The upgrade ends the resident, whose stop ends the call in progress and is recorded against no entry.
5. **It reports for itself.** The host log gets a line per pass that asked, settled, or failed something, or that was put off: `memoryCheck` holds the counts, the entries still due, why the pass ended, what put a call off, and `noGap`, how often a call found no gap. A pass that found none in its whole time is reported too. The cycle's `agentMemory` result no longer carries them. A pass that throws is the step `canon` in `agent_memory_step_failed`, and is tried again after a growing wait.

6. **A release that fails is tried again.** Nothing but its own release drops a live process's call from the admission table. One that failed on a locked database left its row, which would stop the check on the whole host until the process ends, and its error took the place of the answer. A release is now tried again until it is through, after five seconds and then at waits that double up to five minutes, for every admitted call, and a lock is not thrown to the caller.

The order of entries, one entry in a call, the split of the rules, the record kept before the next call, and the retry of a failed entry stay as they are in ADR-0925 and ADR-0951.

`packages/repository-knowledge-runtime/src/agent-memory-canon.ts` holds the pace, `packages/repository-knowledge-runtime/src/resident-memory-canon.ts` when a pass runs, `packages/repository-knowledge-runtime/src/provider-admission-beside.ts` the admission into a gap, and `apps/cli/src/resident-memory-check-line.ts` the log line.

## What it is expected to do

The records of 2026-12-24 were replayed with one call at each interval and every call admitted. The figure is the share of texts delivered that day whose entry was not checked against every rule: first with the rules unchanged, then with the rule changes of those days. On 0.105.20 it is 100% in lervo and 95% to 97% in axli.

| One call every | Calls a day | lervo     | axli      |
| -------------- | ----------- | --------- | --------- |
| 120 s          | 720         | 38% / 64% | 39% / 55% |
| 60 s           | 1,440       | 16% / 43% | 12% / 33% |
| 40 s           | 2,160       | 4% / 31%  | 3% / 12%  |
| **30 s**       | 2,880       | 2% / 21%  | 0% / 6%   |
| 20 s           | 4,320       | 1% / 14%  | 0% / 4%   |

Below 30 seconds each step costs half as many calls again and gains little. It is a replay, not a result. A call takes about 12 seconds, so two repositories would fill about 80% of the one lane, and the real interval may be nearer 40 seconds. A changed owner rule still asks about every entry again.

## Consequences

- **More provider use.** At about 11,000 tokens a call, up to about 32 million tokens a day in each repository while it catches up. Once caught up, the entries written in a day like 2026-12-24 need about 1,440 calls in lervo, about 16 million tokens. This is accepted: an entry that breaks an owner rule reaches agents until it is checked, and the owner puts this work before usage limits. The interval is one named value; it is raised if the installed day shows that fewer calls keep the same share checked.
- **Shorter cycles.** A cycle no longer waits for up to eight answers, one to two and a half minutes.
- **More usage events.** Each call writes its usage event: up to 2,880 a day in each repository, against 44 and 82 calls on 2026-12-24.
- **More passes that read the entries.** One pass every five minutes reads them from the store. With 3,706 entries in lervo and 2,799 in axli this took 20 to 80 ms once the files were in memory.
- An older CLI on the same host does not know the purpose and counts the call as an active one. It then waits for at most one call. Residents run one version at a time, so this lasts for an upgrade at most.

## Alternatives

- **Raise the limit of calls a cycle.** The replay needs 45 calls a cycle for 8% and 33% unchecked in lervo. At 12 seconds a call the check would hold the host's slot for nine minutes, so cycles would come more rarely still.
- **Send all rules in one call.** It would cut the calls to a third or a fourth. Tried on labelled entries, one call with all rules found 8 and 8 true contradictions in two runs, where the split found 14 and 15, and saved no tokens. The bar was 90%.
- **Let the check take a normal slot.** It would make cycles and turns wait for a check that never ends while entries are due. ADR-0951 refused to run it beside convergence for that reason; the gap removes it.
- **Check only the entries agents receive most.** They already go first. The rest would stay unchecked without anyone deciding so.

## Verification

- `packages/repository-knowledge-runtime/test/agent-memory-canon-pace.test.ts`: one call every 30 seconds whatever a call takes, the end of a pass and the next, a gap that is not free, a pause, and the stops.
- `packages/repository-knowledge-runtime/test/provider-admission-beside.test.ts`: only into a gap, one on the host, counted by no other caller, no waiting row, a pause, and a release that finds the database locked.
- `packages/repository-knowledge-runtime/test/resident-memory-canon.test.ts` and `packages/repository-knowledge-runtime/test/loop-memory-canon.test.ts`: when a pass runs, its failures, a held repository, a pass while a cycle waits for the slot, and a stop that waits for the pass.
- On the installed build, one day in lervo and axli apart: entries written or changed, entries settled, the share of delivered texts not checked yet, calls, tokens, cycles, and convergence calls, against 2026-12-24. Until then the effect is unknown.
