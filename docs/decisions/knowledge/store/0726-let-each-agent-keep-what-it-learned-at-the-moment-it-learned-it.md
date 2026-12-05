# ADR-0726: Let each agent keep what it learned, at the moment it learned it

Status: `proposed`
Decision date: 2026-12-05
Amends: [ADR-0693](0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (what session start lists, memory bounded by flow, and the notes section it removes), [ADR-0701](0701-take-agent-memory-from-work-records-not-from-reading-turns.md) (who writes a lesson; work records stop writing result and verdict entries)

## Context

The owner's purpose for agent memory, from the start: each hired agent's own context and knowledge carry over naturally across sessions and keep building (pli_f9cbb952). A new session of the same agent continues from what its earlier sessions learned and decided, with no one explaining it again, and that still holds after weeks of use ([agent memory](../../../specifications/knowledge/knowledge-store/agent-memory.md)).

That purpose was cut twice. ADR-0701 took entries from work records to fit the background budget, and work records hold only what was finished, not what was learned or decided. The first draft of this decision cut it again, asking for a lesson only after a correction, so what an agent found out or decided without being corrected was still lost. Every pull request since ADR-0693 tested that the parts work (stored, delivered, counted), and none tested that a new session continues.

It does not do that today. Measured on 2026-12-05 in lervo:

- **No lesson is ever written.** Since ADR-0701, entries come only from work-record fields. Of Juno's 79 entries, 75 are `result` entries with subject `plan/<item ID>` and a text copied from the work's title and finished-when condition; the other 4 are review feedback that says only that a reviewer found a problem with a commit. All 79 have an empty scope. They say what was done, never what was learned. `lervo agent memory record`, the only path for an agent's own words, is almost never used.
- **Nothing reaches the moment it is needed.** An entry's text arrives with the read or action its scope matches, or when a prompt names its subject. An empty scope and a plan-ID subject meet neither, so session start shows lines like `result plan/8e85bea8…` that say nothing a session can judge.
- **Nothing can be counted as used.** `lervo knowledge ack --applied-memory <memory-id|subject>` exists, but no delivered line says so. `lervo agent memory usage` shows `used: 0` for all 9 agents, after 23 to 326 subject lines shown to each.
- **Memory only grows.** Juno's 79 entries hold 67,933 bytes, written from 2026-12-02 to 05, and none is dormant. Each closed plan item adds one `result` entry under a new subject, so nothing merges, and the only path to dormancy is a revert of the cited commit. Entries come in with every piece of work and almost none go out, so the store grows without end, while what a session sees stays at 500 characters. The owner requires that memory not pile up, spread, or grow over long use, bounded by flow rather than by a cap, because a cap evicts useful entries or freezes memory once full (pli_12e09e6f).
- **The old notes are still written and injected.** ADR-0693 decisions 3 and 7 removed the conversation note and the room block's "Your own notes" section. Neither landed: `work-room-ports.ts` still writes `writeConversationNote` after each result, and `room-context.ts` still recalls the three newest 512-character fragments into every room block.

ADR-0701 measured why no background reader can do this: agents make up to 118 turns an hour, while ADR-0675 admits four background AI calls an hour for every knowledge stage together. Reading turns for lessons cannot keep up, and it would starve owner-rule capture.

## Decision

1. **The agent writes what its next session needs, in its own turn.** The agent's session is already running a model and holds the work's context; writing costs no background call. An entry is what the agent learned or decided that a later session would otherwise have to find out again or be told again: a fact about the code or the host, a decision and its reason, a pitfall. Lervo asks at two kinds of moment:
   - **Every end of a piece of work.** `lervo work done`, and `lervo work return` with a fix, take `--learned <text>` with optional `--subject`, `--path`, and `--kind decision|feedback`, or `--learned none`. An agent session must give one or the other, in the same command, so no extra turn is spent. Paths default to the files of the commit the command names. In lervo, work ended 976 times from 2026-12-03 to 05, so this is where most knowledge is kept.
   - **A correction without a command.** After an owner correction captured for this agent (ADR-0693 decision 2), or a check that failed in the agent's turn and later passed, the `Stop` hook holds the turn once, as it does for an unbacked mention, and names `lervo agent memory record`. It never holds the same moment twice, and never a turn with no such moment.

   Lervo maintenance agents are exempt (rule_2996940d).

2. **An entry reaches the session that needs it.** An entry with paths arrives, through the existing delivery, before the agent next reads or changes them; one about an action, such as `merge`, names the action. An entry with only a topic subject, such as `plan/where-verdicts-live`, arrives when a prompt or the agent's open work names its subject words. Session start lists the subjects nearest the session's open work (its paths, titles, and conversation), not the newest.

3. **Memory holds only what no other record holds.** A closed plan item already records what was done, with its commit, and a verdict already records who found a problem with what. Work records stop writing `result` and verdict `feedback` entries into agent memory; the fix sent back after a verdict carries the worker's own `--learned` instead (decision 1). `lervo agent memory recall` also searches the agent's closed work records, so what was done is still found. Session start lists lessons, then open commitments. The `result` and verdict `feedback` entries already written retire, with their plan items as the reason.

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
- An entry at the end of work costs words in a command the agent runs anyway; only a correction without a command adds a turn, a few times a day across the team.
- A lesson's text is delivered once per session within the per-action budget that rules share, as today.
- Storage: no fixed cap. Work records no longer add an entry per plan item, so live entries grow only with lessons, and merging, superseding, and retirement take them out.

## Performance and acceptance

Merged is not done. The acceptance is the owner's purpose, tested on real agents: a new session, with no re-explaining, continues from what earlier sessions of the same agent learned and decided, shown in transcripts, at one week and again at four weeks after install. The probes and their target are in [agent memory performance](../../../specifications/knowledge/knowledge-store/agent-memory-performance.md). This decision is done only when a report on real agent turns after install meets every target in [agent memory performance](../../../specifications/knowledge/knowledge-store/agent-memory-performance.md) (pli_3590b35e): corrections and redos on paths with a lesson against the same paths before it, lessons used, delivery size and CPU, and store size over time. `lervo agent memory report` gives the baseline and the result from the same events. The report runs 14 and 28 days after install; until it meets the targets, the work stays open.

## Alternatives considered

- **A background reader for flagged turns only.** Reading only turns with a problem verdict or a send-back fits the four calls an hour on a quiet day, but it competes with owner-rule capture, and the reader sees less of the turn than the agent that lived it.
- **Lessons from the verdict message text.** ADR-0701 keeps turn and message prose out of records; copying a reviewer's message would bring it back, and a finding is not yet the worker's lesson.
- **Asking at every turn's end.** A reminder that fires 118 times an hour is noise agents learn to ignore, and each costs a turn. The end of work comes in a command the agent runs anyway.
- **Asking only after corrections.** The first draft of this decision. It keeps pitfalls but loses what an agent found out or decided without being corrected, which is most of what a new session needs.

## Verification

- A test drives an owner correction for an agent and its next `Stop`: the hook holds once and names the record command; after `lervo agent memory record`, the next `Stop` passes; a turn with no such moment is never held.
- A test records a lesson with `--path` and shows its text, with its memory ID and the acknowledge line, delivered before a later read of that path, and `lervo agent memory usage` counting it once it is acknowledged.
- The room block and the room's result path write and recall no conversation note.
- A simulated six-month run drives the real record, delivery, acknowledgement, and retirement code for 9 agents, day by day. Each agent meets about two lessons a day, mostly on subjects it already has; some are contradicted later; and repository changes delete paths. A set of useful lessons is acknowledged whenever delivered, and a set of useless ones never is. The run shows:
  - each agent's live lessons level off: growth over the last two months is a small fraction of the first two;
  - every session start and every action delivery stays within its share on every simulated day;
  - every useful lesson is still live at the end, and every useless one is dormant with its reason;
  - no superseded lesson is still delivered;
  - `agent_memory_growing` fires in a variant where retirement is switched off, and not in the normal run.
- After install, `lervo agent memory usage` shows the retired `result` and verdict `feedback` entries out of every agent's live count.
- A test ends work with `--learned` and with neither `--learned` nor `--learned none`: the first stores an entry scoped to the commit's files, the second is refused naming both forms.
- Continuity probes on real agents at one and four weeks after install meet their target (see Performance and acceptance).
- After install, `lervo agent memory report` at 14 and 28 days meets every target in [agent memory performance](../../../specifications/knowledge/knowledge-store/agent-memory-performance.md).

## Consequences

- Each agent keeps what it learned and decided in its own words, so a new session picks up where the last one left off and its knowledge builds with its work.
- Every end of work asks for one more field. An agent that answers `none` every time shows in the continuity probes and in `used`, not as a passing check.
- Session start shows fewer lines, and the ones it shows are lessons a session can judge.
- An agent's memory levels off instead of growing with its work; what changes over time is which lessons it holds.
- Nothing useful is evicted to make room. The cost is that size depends on the ways out working, so a broken one shows as a growing agent in the alarm rather than as refused lessons.
