# ADR-1149: Stop recording what followed a lesson until something reads it

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0693](../0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (decision 4: a turn an entry reached no longer records what followed), [ADR-0597](../../maintenance/0597-keep-idle-and-non-owner-residents-off-the-repository.md) (a non-owner's owner-turn work no longer waits for a queue)
Related: [ADR-0701](../0701-take-agent-memory-from-work-records-not-from-reading-turns.md), [ADR-0896](0896-keep-a-failed-check-as-the-lesson-of-the-agent-that-pushed-it.md), [ADR-1144](../../repository/canonicalization/patterns/1144-learn-no-skills-from-practice.md), `pli_60e9b9836758fea06bf40e9c`

## Context

ADR-0693 planned to judge a lesson by its effect. It had each turn a lesson reached record three things at once, as `knowledge.memory.effect_recorded`: whether the turn's checks passed, whether the work was corrected, and whether the turn reverted a commit the lesson rests on. The judgment was to come later.

It never came, and nothing reads the records: no code of the product, no script, and no report. On 2026-12-30 the stores of four repositories held 55,919 of them, written since 2026-12-03:

| Field       | Values                     |
| ----------- | -------------------------- |
| `checks`    | `none` in all 55,919       |
| `reverted`  | `false` in all 55,919      |
| `corrected` | `true` in 5,975, about 11% |

`checks` was wrong, not empty. The reader took no command that holds a `;`, `&`, `|`, `$`, `<`, `>`, a backtick, or a line break for a check, and agents run their checks in such commands. It then said that no check ran, although the contract had `unknown` for that. Nari found it while comparing the reader before and after ADR-1144.

Writing them had a cost. Each `Stop` of an agent queued its turn. The resident read the turn's transcript, its commits and reverts, and the deliveries of its session, for these records and nothing else.

## Decision

1. **No turn is queued or read for its effect, and no effect is recorded.** The queue, the reader of a turn's checks and commits, and the read of the deliveries are gone.
2. **The event type stays readable.** Stores keep the records they hold, and every release that reads schema 21 reads them. Nothing deletes them.
3. **A judgment by effect starts from its reader.** Whoever builds it decides first what it compares and what it does with the answer, and then takes the inputs from where they already are: which lesson reached which session is in `knowledge.delivery.recorded`, why work went back is in the lessons and work records, and reverts are in Git. How a turn's checks went would need a reader that says `unknown` when it cannot tell.
4. **What a revert undid is decided as before,** from the base branch, in `packages/repository-knowledge-runtime/src/agent-memory-reverts.ts`.
5. **A host that does not own convergence runs its own owner-turn work in each of its cycles.** ADR-0597 let it start that work only while it saw something queued, and a queued agent turn was one of the things it looked for. That one also started everything else the work does on such a host: judging again a turn whose rule check its `Stop` could not finish, raising a lesson, looking again at the ground of a lesson, the day's rule report, the look at what refused calls did, and the removal of old private files. Without the queue none of these would run until an owner turn came. Each part already asks what it has due, so the gate in front of them, which would have to know them all, is gone.
6. **`agent_memory_unattributed` counts answers that carried no memory.** A `Stop` no longer looks for its session's agent, so it adds nothing to `captures`. The field stays for a record an earlier release wrote, which lasts a day.

## Rejected alternatives

- **Read more shapes of commands.** Each new shape would be one more case, and the value would still have no reader.
- **Say `unknown` instead of `none`.** It would be true, and every record would say it.
- **Keep `corrected` alone.** It repeats what the lessons and work records say, and it still has no reader.

## Consequences

- Judging a lesson by its effect is not built. ADR-0693 said that already; now no record suggests otherwise. How often a mistake is repeated after its lesson is still measured from send-backs ([ADR-1060](1060-count-a-repeat-when-the-same-mistake-returns-not-when-the-same-file-does.md)).
- The private files of turns that were queued at the upgrade stay in `.lervo/state/knowledge/agent-memory/queue/` of a checkout. Nothing reads them, and nothing adds to them. On 2026-12-31 the largest of six repositories on the owner's Mac held 80, and all six together 488 KB. An earlier release that is installed again removes them a day after they were written.
- A host that does not own convergence does more in a cycle in which nothing is due: it looks at each part. How long that takes was not measured. On 2026-12-31 the latest cycle of each of the eight repositories on the owner's Mac ran as the owner.
- On such a host, a worker lock file that names no process now ends every cycle with that error. Before, it did so only when a turn waited in a queue.

## Code

- `packages/repository-knowledge-runtime/src/agent-memory-cycle.ts`: the upkeep without the turns.
- `packages/repository-knowledge-runtime/src/non-owner-cycle.ts`: the owner-turn work on a host that does not own convergence.
- `apps/cli/src/terminal-stop-observation.ts` and `apps/cli/src/memory-session-agent.ts`: a `Stop` that queues only the skill observation, and the count of misses.
