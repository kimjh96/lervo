# ADR-0726: Let each agent keep what it learned, at the moment it learned it

Status: `proposed`
Decision date: 2026-12-05
Amends: [ADR-0693](0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (session-start delivery, what retires an entry, and the notes it removes), [ADR-0701](0701-take-agent-memory-from-work-records-not-from-reading-turns.md) (what becomes memory)

## Context

The owner's purpose for agent memory, from the start: each hired agent's own context and knowledge carry over naturally across sessions and keep building (pli_f9cbb952). A new session of the same agent continues from what its earlier sessions learned and decided, with no one explaining it again, and that still holds after weeks of use ([agent memory](../../../specifications/knowledge/knowledge-store/agent-memory.md)).

That purpose was cut twice. ADR-0701 took entries from work records to fit the background budget, and work records hold only what was finished, not what was learned or decided. The first draft of this decision cut it again, asking for a lesson only after a correction. Every pull request since ADR-0693 tested that the parts work (stored, delivered, counted); none tested that a new session continues. Measured on 2026-12-05 in lervo:

- **Nothing learned is kept.** Of Juno's 79 entries, 75 are `result` entries with subject `plan/<item ID>`, copied from a work's title and finished-when condition; 4 are review feedback that says only that a reviewer found a problem. All 79 have an empty scope. `lervo agent memory record`, the only path for an agent's own words, is almost never used.
- **A new session sees IDs.** Session start carries subject lines only (ADR-0693 decision 3), so it shows `result plan/8e85bea8…`, which no session can act on.
- **Nothing is counted as used.** Delivered text names no memory ID and no way to acknowledge it. `lervo agent memory usage` shows `used: 0` for all 9 agents, after 23 to 326 subject lines shown to each.
- **Memory only grows.** Juno's entries reached 67,933 bytes in 3.5 days, none dormant. Each piece of work adds a new `plan/<ID>` subject, so nothing merges, and only a revert retires an entry.
- **The old notes are still written and injected.** ADR-0693 decision 7 removed them; `work-room-ports.ts` still writes `writeConversationNote`, and `room-context.ts` still puts "Your own notes" into every room block.

## Scope

- **Kept as built:** the per-agent store, merging by subject, the lifecycle (dormancy, supersession, restore), anchors and stale marks, usage counting, recall, and the evidence check (ADR-0693 decisions 1, 4, 5).
- **Redesigned:** what becomes memory (capture), and what a session receives when it starts.
- **Removed:** the conversation note and the room block's notes section.
- **Out of scope:** moving a lesson into team knowledge (the role, the repository, a rule, a skill, or a document) is on hold by the owner (ADR-0693 decision 8).

## What this replaces

| Decision                           | Was                                                            | Now                                                                                             |
| ---------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| ADR-0701 decision 2                | A new `result` entry per finished work, built from its title   | No entry; a session receives its open work's current state from the work ledger (decision 1)    |
| ADR-0701 decision 4                | A new `feedback` entry per `problem` verdict                   | No entry; the verdict is in the work's state, and the worker's own `--learned` keeps the lesson |
| ADR-0701 decision 5                | The agent's own words only through `lervo agent memory record` | The agent's own words at every change of its work (decision 1)                                  |
| ADR-0693 decision 3, session start | Subject lines only, no text                                    | The text of the entries nearest the session's work (decision 2)                                 |
| ADR-0693 decision 5, retirement    | Dormant only on a revert of the cited commit                   | Also when its paths are gone or it went unused (decision 4)                                     |
| ADR-0693 decisions 3 and 7, notes  | Removed on paper, still written and injected                   | Removed in code (decision 6)                                                                    |

ADR-0701 decisions 1 (no AI reads an agent's turn), 3 (decisions from records of a choice), 6, and 7 stay.

## Decision

1. **Memory is kept at every exchange, as the current state of what it concerns.** Collaboration happens between the start and the end of work, so capture happens at each exchange, and each one overwrites the state of its subject instead of adding an entry.
   - **The work's state, from the work ledger.** Assigning, asking, answering, sending back, a verdict, a hand-over, a drop, and a plan change are already `plan.work.changed` and `plan.item.*` events, each naming who made the change, when, and the record's new revision. A session receives each of its open pieces of work as its current state, folded from those events: what changed last and from whom, what was asked and answered, the verdicts, the commits, the title, and the finished-when condition. Nothing is copied into memory, so the state is never stale and never piles up, and it leaves the session's view when the work closes. A copy would also break the store's own rule: a `commitment` entry is refused once work records are written (`agent_memory_commitment_retired`), because the work record is the commitment.
   - **What the agent learned, in its own words.** Every exchange command (`lervo work assign`, `ask`, `return`, `done`, and `lervo plan` changes) also takes `--learned <text>` with optional `--subject`, `--path`, and `--kind`. `lervo work done` and `lervo work return` with a fix require it or `--learned none`, in the same command, so no turn is added. Paths default to the files of the commit the command names. A topic subject, such as `plan/where-verdicts-live`, is overwritten when the agent learns more on it. Kinds are `result` for what it found out, `decision` for what it chose and why, and `feedback` for a correction. These entries outlive the work.
   - **After a correction without a command.** After an owner correction captured for this agent (ADR-0693 decision 2), or a check that failed in the agent's turn and later passed, the `Stop` hook holds the turn once, as it does for an unbacked mention, and names `lervo agent memory record`. It never holds the same moment twice, and never a turn with no such moment.
   - Before a new subject is stored, the command lists the agent's entries whose paths overlap, so the agent extends one instead of adding a near copy. Lervo maintenance agents are exempt (rule_2996940d).

2. **A new session starts with the content, not a list of IDs.** Session start delivers the text of the agent's entries nearest the session's work, chosen by structure only, as the grounding contract requires: first the current state of its open work (decision 1), then entries whose paths overlap the files the session's worktree changed against `main` or the files its open work's commits touched, then entries anchored to its open work, its conversation, or the room's open pull requests. The texts fill a 1,500-character memory share of the start context, about five entries at the median length of 272 characters; remaining entries appear as subject lines while room is left. During the session, an entry's text still arrives before the read or action its scope matches, or when a prompt names its subject or an anchor it holds.

3. **Every delivered entry says how to count it.** A delivered text names its memory ID and ends with `lervo knowledge ack --applied-memory <memory-id>`, so `used` counts entries that changed what an agent did.

4. **Memory is bounded by flow, not by a cap.** A cap would evict useful entries or freeze memory once full. Three ways out keep pace with what enters:
   - **Merge by subject.** An entry on a subject the agent already has is a new version, never a second entry.
   - **Supersede on contradiction.** An entry that reverses an earlier one names it with `--supersedes <memory-id>`, and an owner correction supersedes the entry it contradicts. The earlier one stops being delivered and points to the later one.
   - **Retire on evidence.** An entry goes dormant, with its reason, when every path it names is gone, when a revert undoes the commit it cites, or when it was delivered in 10 separate sessions and never acknowledged. Age alone retires nothing. Recall still finds a dormant entry, and the agent or the owner can restore it.

   Size is an alarm only: `lervo agent memory usage` reports live entries and bytes per agent, and growth in each of four weeks in a row records an `agent_memory_growing` attention entry. The alarm never refuses, evicts, or holds back an entry. Delivery does not grow with the store: the start share, three recalled entries per prompt, and the per-action budget stay fixed.

5. **Concurrent writes lose no update.** One agent may run several sessions at once, and several agents share a piece of work.
   - **Work state** is folded from the work ledger, where each exchange is its own appended event with the record's revision. Two exchanges at once are two events, and the fold shows both.
   - **Entries in the agent's own words** are versioned items in the knowledge store, which has one writer and keeps every version in history (ADR-0687). Today its conflict rule (`decideKnowledgeWrite`) checks a write's base only for owner rules and rule profiles; an `agent_memory` write replaces the item in the order the writer receives it, so a second session's text would replace the first in what sessions receive. `recordAgentMemory` checks `expectedContentHash`, but before the write and outside the writer, so the check is not atomic. This decision makes `agent_memory` a kind whose writes carry the content hash their author read and are decided on it inside the writer, as rule profiles are.
   - **A write on a base that moved is merged, not dropped.** When the item changed since the author read it, the writer stores one version whose text holds the current text and the new one, each with its session, marked `unmerged`. That version is delivered with both texts and a line asking the agent to write them as one. The agent's next record on that subject must give the merged text and the version it merges, and only then does the mark clear. Merging needs no AI call, and nothing waits on it.
   - A repeat of the same text by another session is no change, as today.

6. **The conversation note and the notes section go.** The room stops writing `conversation_note` and the room block stops recalling notes. Notes already written expire as ADR-0693 decision 7 says.

## Within the background budget

ADR-0675 admits four background AI calls an hour for every knowledge stage together, and agents make up to 118 turns an hour (ADR-0701). This decision uses none of the four:

- Work state is folded from work-ledger events that exist already. Lessons are written by the agent's own session, which already runs a model and holds the work's context, in a command it runs anyway; only a correction without a command adds a turn, a few times a day across the team.
- Choosing what to deliver is structural: paths, anchors, and open work. No model ranks entries.
- Merging, superseding, and retiring are driven by subjects, commands, `git`, and delivery counts.

The four calls stay with owner-rule capture and document freshness.

## Acceptance

Merged is not done. The acceptance is the owner's purpose, tested on real agents: a new session, with no re-explaining, continues from what earlier sessions of the same agent learned and decided, shown in transcripts, at one week and again at four weeks after install. Supporting measures check that corrections fall where memory exists, that entries are used, and that delivery, CPU, and store size stay flat over time. The probes, measures, baselines, targets, and the simulation are in [agent memory performance](../../../specifications/knowledge/knowledge-store/agent-memory-performance.md) (pli_3590b35e). Until the reports meet them, the work stays open.

## Alternatives considered

- **A background reader.** Even reading only flagged turns competes with owner-rule capture for four calls an hour, and the reader sees less of the work than the agent that did it.
- **Asking at every turn's end.** 118 reminders an hour become noise, and each costs a turn; the end of work comes in a command the agent runs anyway.
- **Asking only after corrections.** The first draft. It keeps pitfalls but loses what an agent found out or decided without being corrected, which is most of what a new session needs.
- **Rebuilding the memory store.** The store, lifecycle, anchors, and counters fit the purpose; the gap is in what enters and what a session receives.

## Verification

- Work ended with `--learned` stores an entry scoped to the commit's files; work ended with neither `--learned` nor `--learned none` is refused, naming both forms.
- After assigning, asking, answering, sending back, and a verdict on one piece of work, a new session of each involved agent starts with that work's latest change and who made it; once the work closes, it no longer appears.
- Two sessions of one agent record `--learned` on one subject from the same base at once: both texts are in the entry, marked unmerged, and the next record on that subject is asked to merge them; no text is lost. A run of the store writer with concurrent writers shows no write lost.
- An owner correction makes the next `Stop` hold once and name the record command; a turn with no such moment is never held.
- A session whose worktree changed files that an entry names starts with that entry's text, its memory ID, and the acknowledge line, within the 1,500-character share.
- The room block and the room's result path write and recall no conversation note.
- The simulated six-month run, the continuity probes, and the 14- and 28-day reports meet their targets in [agent memory performance](../../../specifications/knowledge/knowledge-store/agent-memory-performance.md).

## Consequences

- A new session picks up what earlier sessions of the same agent learned and decided, and its knowledge builds with its work.
- Every change of work asks for one more field. An agent that answers `none` every time shows in the continuity probes and in `used`, not as a passing check.
- Memory levels off instead of growing with work; nothing useful is evicted to make room. If a way out breaks, the alarm shows a growing agent.
