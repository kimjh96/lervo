# ADR-0726: Let each agent keep what it learned, at the moment it learned it

Status: `proposed`
Decision date: 2026-12-05
Amends: [ADR-0693](0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (what session start lists, a bound on each agent's memory, and the notes section it removes), [ADR-0701](0701-take-agent-memory-from-work-records-not-from-reading-turns.md) (who writes a lesson; work records stop writing result and verdict entries)

## Context

Agent memory exists so that each hired agent builds its own context and expertise in its role: Sena keeps the release pitfalls she met, Eren what he learned in the ADE. Lessons that hold rise to the role and the repository and grow into rules and skills (ADR-0693 decision 8, [agent memory](../../../specifications/knowledge/knowledge-store/agent-memory.md)).

It does not do that today. Measured on 2026-12-05 in lervo:

- **No lesson is ever written.** Since ADR-0701, entries come only from work-record fields. Of Juno's 79 entries, 75 are `result` entries with subject `plan/<item ID>` and a text copied from the work's title and finished-when condition; the other 4 are review feedback that says only that a reviewer found a problem with a commit. All 79 have an empty scope. They say what was done, never what was learned. `lervo agent memory record`, the only path for an agent's own words, is almost never used.
- **Nothing reaches the moment it is needed.** An entry's text arrives with the read or action its scope matches, or when a prompt names its subject. An empty scope and a plan-ID subject meet neither, so session start shows lines like `result plan/8e85bea8…` that say nothing a session can judge.
- **Nothing can be counted as used.** `lervo knowledge ack --applied-memory <memory-id|subject>` exists, but no delivered line says so. `lervo agent memory usage` shows `used: 0` for all 9 agents, after 23 to 326 subject lines shown to each.
- **Memory only grows.** Juno's 79 entries hold 67,933 bytes, written from 2026-12-02 to 05, and none is dormant. Each closed plan item adds one `result` entry under a new subject, so nothing merges, and the only path to dormancy is a revert of the cited commit. There is no bound on an agent's entries, so the store grows with every piece of work, while what a session sees stays capped at 500 characters. The owner requires that memory not pile up, spread, or grow over long use (pli_5caee512).
- **The old notes are still written and injected.** ADR-0693 decisions 3 and 7 removed the conversation note and the room block's "Your own notes" section. Neither landed: `work-room-ports.ts` still writes `writeConversationNote` after each result, and `room-context.ts` still recalls the three newest 512-character fragments into every room block.

ADR-0701 measured why no background reader can do this: agents make up to 118 turns an hour, while ADR-0675 admits four background AI calls an hour for every knowledge stage together. Reading turns for lessons cannot keep up, and it would starve owner-rule capture.

## Decision

1. **The agent writes its own lesson, in its own turn.** The agent's session is already running a model and already holds the turn's context; asking it costs no background call. Lervo asks at the moments a lesson exists, which work records and hooks already observe without reading prose:
   - a `problem` verdict on the agent's work, once the agent has sent back the fix;
   - work the agent's requester sent back to it, once it is done again;
   - a check that failed in the agent's turn and passed later in the same work, such as a CI shard or the pre-push check;
   - an owner correction captured for this agent (ADR-0693 decision 2, feedback).

   At the end of such a turn, the `Stop` hook holds the turn once, as it does for an unbacked mention, and says what happened and how to keep it: `lervo agent memory record --kind feedback|decision --subject <topic> --path <glob>... --evidence <ref>`. The agent records one lesson, in one or two sentences, or says why there is none. The hook never holds the same moment twice, and it never holds a turn with no such moment. Juno's memory holds 4 problem verdicts from 2026-12-03 to 04, about two a day, so the hold is rare.

2. **A lesson is scoped to where it applies.** The record names the paths its lesson is about, defaulting to the files of the fix commit it cites, and a topic subject the agent chooses, such as `release/ci-gap-hold`. Its text then arrives, through the existing delivery, before the agent next reads or changes those paths. A lesson about an action, such as `merge` or `push`, names the action instead.

3. **Memory holds only what no other record holds.** A closed plan item already records what was done, with its commit, and a verdict already records who found a problem with what. Work records stop writing `result` and verdict `feedback` entries into agent memory; the verdict becomes the moment that asks for a lesson (decision 1), not an entry of its own. `lervo agent memory recall` also searches the agent's closed work records, so what was done is still found. Session start lists lessons, then open commitments. The `result` and verdict `feedback` entries already written retire, with their plan items as the reason.

4. **Every delivered entry says how to count it.** A delivered text names its memory ID and ends with how to acknowledge it: `lervo knowledge ack --applied-memory <memory-id>`. The acknowledgement records it as used (ADR-0693 decision 4), so `lervo agent memory usage` measures lessons that actually changed what an agent did.

5. **The conversation note and the notes section go.** The room stops writing `conversation_note` after a result, and the room block stops recalling notes. Notes already written expire as ADR-0693 decision 7 says. This completes ADR-0693 decisions 3 and 7.

6. **Memory stays bounded however long an agent works.**
   - **Merge, never append.** A lesson on a subject the agent already has is a new version of that entry. Before a new subject is recorded, the record command lists the agent's lessons whose paths overlap, so the agent extends one instead of adding a near copy.
   - **A fixed size per agent.** An agent holds at most 32 live lessons and 16 open commitments, each text at most 600 characters as today, so one agent's memory stays under about 40 KB. At the bound, a new subject is refused until the agent merges it into an existing lesson or retires one; the refusal names the lessons that were never acknowledged, the least used first. Nothing is dropped silently.
   - **Retire on evidence.** A lesson goes dormant when every path it names is gone from the repository, when a revert undoes the commit it cites (as today), or when it has been delivered 10 times with no acknowledgement. A commitment closes when what it names lands. A dormant entry no longer counts toward the bound, and recall still finds it, marked dormant.
   - **Rise by moving, not copying.** When a lesson rises to the role or the repository (ADR-0693 decision 8), or becomes a rule or a skill, the agent entries it came from retire and point to it. One lesson lives in one place.
   - **Measured.** `lervo agent memory usage` reports each agent's live lessons, open commitments, bytes, and dormant entries next to `used`, so growth is visible.

7. **Everything else in ADR-0693 and ADR-0701 stays:** no AI reads an agent's turn, the evidence check, merging by subject, anchors and stale marks, recall, and rising to the role and the repository for a lesson that holds beyond its agent.

## Budget

- No background AI call is added. The four calls an hour stay with owner-rule capture and document freshness.
- Each lesson costs the agent one command in a turn that already earned it, a few times a day per agent, not once per turn.
- A lesson's text is delivered once per session within the per-action budget that rules share, as today.
- Storage: at most 32 lessons and 16 commitments per agent, under about 40 KB, whatever the number of turns or plan items.

## Alternatives considered

- **A background reader for flagged turns only.** Reading only turns with a problem verdict or a send-back fits the four calls an hour on a quiet day, but it competes with owner-rule capture, and the reader sees less of the turn than the agent that lived it.
- **Lessons from the verdict message text.** ADR-0701 keeps turn and message prose out of records; copying a reviewer's message would bring it back, and a finding is not yet the worker's lesson.
- **Asking at every turn's end.** A reminder that fires 118 times an hour is noise agents learn to ignore; holding only at observed moments keeps it meaningful.

## Verification

- A test drives a `problem` verdict, the fix sent back, and the worker's next `Stop`: the hook holds once and names the record command; after `lervo agent memory record`, the next `Stop` passes; a turn with no such moment is never held.
- A test records a lesson with `--path` and shows its text, with its memory ID and the acknowledge line, delivered before a later read of that path, and `lervo agent memory usage` counting it once it is acknowledged.
- The room block and the room's result path write and recall no conversation note.
- A long-use test closes 10,000 plan items and records 1,000 lessons for one agent across 100 subjects: the agent's live entries stay at or under 32 lessons and 16 commitments and under 40 KB; a 33rd subject is refused with the lessons to merge or retire; a lesson delivered 10 times without acknowledgement goes dormant; and a risen lesson leaves no live copy at the agent level.
- After install, `lervo agent memory usage` shows the retired `result` and verdict `feedback` entries out of every agent's live count.
- In a real session after install: an agent receives a review problem, records a lesson, and in a later turn touches the same path, receives the lesson, and acknowledges it, so its `used` count is 1 or more.

## Consequences

- Each agent accumulates lessons in its own words, scoped to the code they concern, so its expertise grows with its work.
- Lessons that recur across agents rise and can become skills or offered rules, as ADR-0693 decision 8 already decides.
- Session start shows fewer lines, and the ones it shows are lessons a session can judge.
- An agent's memory stays the same size after a year as after a month; what changes is which lessons it holds.
- An agent at its bound spends a command merging or retiring a lesson before it adds one. That is the intended cost of a fixed size.
