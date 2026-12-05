# ADR-0726: Let each agent keep what it learned, at the moment it learned it

Status: `proposed`
Decision date: 2026-12-05
Amends: [ADR-0693](0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (what session start lists, memory bounded by flow, and the notes section it removes), [ADR-0701](0701-take-agent-memory-from-work-records-not-from-reading-turns.md) (who writes a lesson; work records stop writing result and verdict entries)

## Context

Agent memory exists so that each hired agent builds its own context and expertise in its role: a release engineer keeps the release pitfalls it met, an ADE engineer what it learned in the ADE ([agent memory](../../../specifications/knowledge/knowledge-store/agent-memory.md)).

It does not do that today. Measured on 2026-12-05 in lervo:

- **No lesson is ever written.** Since ADR-0701, entries come only from work-record fields. Of Juno's 79 entries, 75 are `result` entries with subject `plan/<item ID>` and a text copied from the work's title and finished-when condition; the other 4 are review feedback that says only that a reviewer found a problem with a commit. All 79 have an empty scope. They say what was done, never what was learned. `lervo agent memory record`, the only path for an agent's own words, is almost never used.
- **Nothing reaches the moment it is needed.** An entry's text arrives with the read or action its scope matches, or when a prompt names its subject. An empty scope and a plan-ID subject meet neither, so session start shows lines like `result plan/8e85bea8…` that say nothing a session can judge.
- **Nothing can be counted as used.** `lervo knowledge ack --applied-memory <memory-id|subject>` exists, but no delivered line says so. `lervo agent memory usage` shows `used: 0` for all 9 agents, after 23 to 326 subject lines shown to each.
- **Memory only grows.** Juno's 79 entries hold 67,933 bytes, written from 2026-12-02 to 05, and none is dormant. Each closed plan item adds one `result` entry under a new subject, so nothing merges, and the only path to dormancy is a revert of the cited commit. Entries come in with every piece of work and almost none go out, so the store grows without end, while what a session sees stays at 500 characters. The owner requires that memory not pile up, spread, or grow over long use, bounded by flow rather than by a cap, because a cap evicts useful entries or freezes memory once full (pli_12e09e6f).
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

6. **Memory is bounded by flow, not by a cap.** A fixed size would either evict a useful lesson when memory is full or refuse new ones, so memory would go stale. Instead, every way a lesson enters has a way out, and three ways out keep size level, because what leaves keeps pace with what enters:
   - **Merge by subject.** A lesson on a subject the agent already has is a new version of that entry, never a second entry. Before a new subject is recorded, the record command lists the agent's lessons whose paths overlap, so the agent extends one instead of adding a near copy.
   - **Supersede on contradiction.** A lesson that reverses an earlier one names it with `--supersedes <memory-id>`, and an owner correction supersedes the entry it contradicts (ADR-0693 decision 2). The earlier entry stops being delivered and points to the later one.
   - **Retire on evidence.** A lesson goes dormant, with its reason, when every path it names is gone from the repository, when a revert undoes the commit it cites (as today), or when it was delivered in 10 separate sessions and never acknowledged. Age alone never retires a lesson: one whose paths nobody touched for months stays, because nothing showed it wrong or useless. A commitment closes when what it names lands. Recall still finds a dormant entry, marked dormant, and the agent or the owner can restore it.

   **Size is an alarm only.** `lervo agent memory usage` reports each agent's live lessons, open commitments, bytes, and dormant entries next to `used`. When an agent's live lessons grow in each of four weeks in a row, Lervo records an `agent_memory_growing` attention entry naming the agent and its newest subjects, so a missing way out is found and fixed. The alarm never refuses, evicts, or holds back a lesson.

   **Delivery stays flat whatever the size.** Session start keeps its 500-character share, a prompt recalls at most 3 entries, and an action's text shares the rules' per-action budget. A larger memory changes which lessons are chosen, not how much a session receives.

7. **Everything else in ADR-0693 and ADR-0701 stays:** no AI reads an agent's turn, the evidence check, merging by subject, anchors and stale marks, and recall.

8. **Moving a lesson into team knowledge is out of scope.** The owner put on hold raising a lesson to the role, the repository, a rule, a skill, or a document and dropping it from the agent's memory (ADR-0693 decision 8). This decision neither builds it nor counts on it to bound size.

## Budget

- No background AI call is added. The four calls an hour stay with owner-rule capture and document freshness.
- Each lesson costs the agent one command in a turn that already earned it, a few times a day per agent, not once per turn.
- A lesson's text is delivered once per session within the per-action budget that rules share, as today.
- Storage: no fixed cap. Work records no longer add an entry per plan item, so live entries grow only with lessons, and merging, superseding, and retirement take them out.

## Performance

Merged is not done. This decision is done only when a report on real agent turns after install meets every target in [agent memory performance](../../../specifications/knowledge/knowledge-store/agent-memory-performance.md) (pli_3590b35e): corrections and redos on paths with a lesson against the same paths before it, lessons used, delivery size and CPU, and store size over time. `lervo agent memory report` gives the baseline and the result from the same events. The report runs 14 and 28 days after install; until it meets the targets, the work stays open.

## Alternatives considered

- **A background reader for flagged turns only.** Reading only turns with a problem verdict or a send-back fits the four calls an hour on a quiet day, but it competes with owner-rule capture, and the reader sees less of the turn than the agent that lived it.
- **Lessons from the verdict message text.** ADR-0701 keeps turn and message prose out of records; copying a reviewer's message would bring it back, and a finding is not yet the worker's lesson.
- **Asking at every turn's end.** A reminder that fires 118 times an hour is noise agents learn to ignore; holding only at observed moments keeps it meaningful.

## Verification

- A test drives a `problem` verdict, the fix sent back, and the worker's next `Stop`: the hook holds once and names the record command; after `lervo agent memory record`, the next `Stop` passes; a turn with no such moment is never held.
- A test records a lesson with `--path` and shows its text, with its memory ID and the acknowledge line, delivered before a later read of that path, and `lervo agent memory usage` counting it once it is acknowledged.
- The room block and the room's result path write and recall no conversation note.
- A simulated six-month run drives the real record, delivery, acknowledgement, and retirement code for 9 agents, day by day. Each agent meets about two lessons a day, mostly on subjects it already has; some are contradicted later; and repository changes delete paths. A set of useful lessons is acknowledged whenever delivered, and a set of useless ones never is. The run shows:
  - each agent's live lessons level off: growth over the last two months is a small fraction of the first two;
  - every session start and every action delivery stays within its share on every simulated day;
  - every useful lesson is still live at the end, and every useless one is dormant with its reason;
  - no superseded lesson is still delivered;
  - `agent_memory_growing` fires in a variant where retirement is switched off, and not in the normal run.
- After install, `lervo agent memory usage` shows the retired `result` and verdict `feedback` entries out of every agent's live count.
- In a real session after install: an agent receives a review problem, records a lesson, and in a later turn touches the same path, receives the lesson, and acknowledges it, so its `used` count is 1 or more.
- After install, `lervo agent memory report` at 14 and 28 days meets every target in [agent memory performance](../../../specifications/knowledge/knowledge-store/agent-memory-performance.md).

## Consequences

- Each agent accumulates lessons in its own words, scoped to the code they concern, so its expertise grows with its work.
- Session start shows fewer lines, and the ones it shows are lessons a session can judge.
- An agent's memory levels off instead of growing with its work; what changes over time is which lessons it holds.
- Nothing useful is evicted to make room. The cost is that size depends on the ways out working, so a broken one shows as a growing agent in the alarm rather than as refused lessons.
