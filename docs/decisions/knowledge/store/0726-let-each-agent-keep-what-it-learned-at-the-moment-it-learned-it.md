# ADR-0726: Let each agent keep what it learned, at the moment it learned it

Status: `accepted`
Accepted: 2026-12-06 by the owner (pli_819ed4d3)
Decision date: 2026-12-05
Amends: [ADR-0693](0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (session-start delivery, what retires an entry, and the notes it removes), [ADR-0701](0701-take-agent-memory-from-work-records-not-from-reading-turns.md) (what becomes memory), [ADR-0648](../../coordination/conversations/agent-organization/0648-attest-a-conversation-note-by-its-delivery-receipt.md) (no note is written)
Amended by: [ADR-0885](agent-memory/0885-keep-why-a-review-sent-work-back-as-its-authors-lesson.md) (a verdict's reason), [ADR-0941](delivery-evidence/0941-keep-what-each-subagent-received-apart-from-its-session.md) (a version starts from the one any session context received, subagents too), [ADR-1073](../../execution/providers/resource-limits/1073-ask-a-compaction-to-say-each-thing-once.md), [ADR-1095](../../execution/providers/resource-limits/1095-ask-a-compaction-for-the-state-of-the-work-and-an-index.md) (`PreCompact`), [ADR-1071](agent-memory/1071-judge-a-lesson-again-when-its-ground-changes.md) (decision 4), [ADR-1074](agent-memory/1074-bring-a-lesson-on-its-own-files-and-a-folders-lesson-again-only-at-a-write.md) (a lesson's files, frequency and budget)
Amended by: [ADR-0895](agent-memory/0895-judge-repeats-over-one-look-back-and-say-why-a-result-came-back.md)

## Context

The owner's purpose for agent memory, from the start: each hired agent's own context and knowledge carry over naturally across sessions and keep building (pli_f9cbb952). Above all, after its context is compacted or a new session opens, the agent continues as one agent, picking up the work in progress where it was: the current step, the open exchanges, and the next action, not only past lessons (pli_b303ad4c). A new session of the same agent continues from what its earlier sessions learned and decided, with no one explaining it again, and that still holds after weeks of use ([agent memory](../../../specifications/knowledge/knowledge-store/agent-memory.md)).

That purpose was cut twice. ADR-0701 took entries from work records to fit the background budget, and those hold only what was finished, not learned or decided. This decision's first draft cut it again: a lesson only after a correction. Pull requests since ADR-0693 tested the parts (stored, delivered, counted); none tested that a new session continues. Measured on 2026-12-05 in lervo:

- **Nothing learned is kept.** Of Juno's 79 entries, 75 are `result` entries with subject `plan/<item ID>`, copied from a work's title and finished-when condition; 4 are review feedback that says only that a reviewer found a problem. All 79 have an empty scope. `lervo agent memory record`, the only path for an agent's own words, is almost never used.
- **A new session sees IDs.** Session start carries subject lines only (ADR-0693 decision 3), so it shows `result plan/8e85bea8…`, which no session can act on.
- **Nothing is counted as used.** Delivered text names no memory ID and no way to acknowledge it. `lervo agent memory usage` shows `used: 0` for all 9 agents, after 23 to 326 subject lines shown to each.
- **Memory only grows.** Juno's entries reached 67,933 bytes in 3.5 days, none dormant. Each piece of work adds a new `plan/<ID>` subject, so nothing merges, and only a revert retires an entry.
- **The old notes are still written and injected.** ADR-0693 decision 7 removed them; `work-room-ports.ts` still writes `writeConversationNote`, and `room-context.ts` still puts "Your own notes" into every room block.

## Scope

- **Kept as built:** the per-agent store, merging by subject, the lifecycle (dormancy, supersession, restore), anchors and stale marks, usage counting, recall, and the evidence check (ADR-0693 decisions 1, 4, 5).
- **Redesigned:** how an agent resumes its own work after compaction or a restart, what becomes memory (capture), and what a session receives when it starts.
- **Removed:** the conversation note and the room block's notes section.
- **Out of scope:** moving a lesson into team knowledge (the role, the repository, a rule, a skill, or a document) is on hold by the owner (ADR-0693 decision 8).

## What this replaces

| Decision                           | Was                                                            | Now                                                                         |
| ---------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------- |
| ADR-0701 decision 2                | A new `result` entry per finished work, built from its title   | No entry; a session gets its open work's state from the ledger (decision 1) |
| ADR-0701 decision 4                | A new `feedback` entry per `problem` verdict                   | The reason, on its files (ADR-0885)                                         |
| ADR-0701 decision 5                | The agent's own words only through `lervo agent memory record` | The agent's own words at every change of its work (decision 1)              |
| ADR-0693 decision 3, session start | Subject lines only, no text                                    | The text of the entries nearest the session's work (decision 2)             |
| ADR-0693 decision 5, retirement    | Dormant only on a revert of the cited commit                   | Also when its paths are gone or it went unused (decision 4)                 |
| ADR-0693 decisions 3 and 7, notes  | Removed on paper, still written and injected                   | Removed in code (decision 6)                                                |

ADR-0701 decisions 1 (no AI reads an agent's turn), 3 (decisions from records of a choice), 6, and 7 stay.

## Decision

0. **An agent resumes its own work first, after compaction and in every new session.** This decision ranks above the rest. Nothing passes between agents or sessions here: one agent's own working state comes back to it, so it continues as the same agent. Today a provider `SessionStart`, after compaction too, gives only the workstream's title and says its next actions, blockers, and decisions "are not presented as current" (`terminal-degraded-context.ts`); a prompt shows only the first next action, cut short (`terminal-compact-format.ts`). The agent loses its last step, its last commands, and the background tasks it had running. Now every `SessionStart` (`startup`, `resume`, `clear`, `compact`) begins by restoring the agent's working state, written as its own state and intent and built from local reads with no AI call: what it was doing (a checkpoint Lervo writes from the transcript at `PreCompact` and each `Stop`), its plan (the whole workstream, marked stale instead of withheld), its open work (decision 1), and its other live sessions.

   It ends: this is your own work; continue from here without waiting to be told, unless a newer message says otherwise. Details are in [agent memory capture](../../../specifications/knowledge/knowledge-store/agent-memory-capture.md#resuming-your-own-work).

1. **Memory is kept at every exchange, as the current state of what it concerns.** Collaboration happens between the start and the end of work, so capture happens at each exchange, and each one overwrites the state of its subject instead of adding an entry.
   - **The work's state, with the words exchanged.** Assigning, asking, answering, sending back, a verdict, a hand-over, a drop, and a plan change are already work-ledger events naming who changed what and when. A session receives each open piece of work as its current state folded from them. Today the record keeps only that an answer or a finding happened: the room hands the sender's last message to the receiver and keeps nothing, and `messageDigest` is always `null`. Lervo now stores each handed-over message once, content-addressed in the host store, and the event carries its digest, so the state shows the latest request, question and answer, finding, and send-back with their sender and text. Each exchange overwrites what the state shows, and the texts leave with the work. Nothing is copied into memory; a `commitment` entry is refused once work records are written (`agent_memory_commitment_retired`), because the work record is the commitment.
   - **What the agent learned, in its own words.** Every exchange command also takes `--learned <text>`; `lervo work done` and `lervo work return` with a fix require it or `--learned none`, in the same command, so no turn is added. Lervo names a new subject from the commit's files, their common directory; an entry without paths names an existing or new subject. Paths alone never replace a lesson (amended 2026-12-09, pli_c7f6360a): meeting one, the command shows its text and asks for `--learned-subject` or `--learned-new-subject`. A new version replaces the subject's text, so it must start from the version the session received. Text that restates the work record, or is too short to say anything, is refused; `--learned none` is always accepted. Kinds are `result` for what it found out, `decision` for what it chose and why, and `feedback` for a correction. These entries outlive the work.
   - **After a correction without a command.** After an owner correction captured for this agent (ADR-0693 decision 2), or a check that failed in the agent's turn and later passed, the `Stop` hook holds the turn once, as it does for an unbacked mention, and names `lervo agent memory record`. It never holds the same moment twice, and never a turn with no such moment.
   - Lervo maintenance agents are exempt (rule_2996940d). The details and tests are in [agent memory capture](../../../specifications/knowledge/knowledge-store/agent-memory-capture.md).

2. **A new session starts with the content, not a list of IDs.** Session start delivers the text of the agent's entries nearest the session's work, chosen by structure only, as the grounding contract requires: first the current state of its open work (decision 1), then entries whose paths overlap the files the session's worktree changed against `main` or the files its open work's commits touched, then entries anchored to its open work, its conversation, or the room's open pull requests. The texts fill a 1,500-character memory share of the start context, about five entries at the median length of 272 characters; remaining entries appear as subject lines while room is left. During the session, an entry's text still arrives before the read or action its scope matches, or when a prompt names its subject or an anchor it holds.

3. **Every delivered entry says how to count it.** A delivered text names its memory ID and ends with `lervo knowledge ack --applied-memory <memory-id>`, so `used` counts entries that changed what an agent did.

4. **Memory is bounded by flow, not by a cap.** A cap would evict useful entries or freeze memory once full. Three ways out keep pace with what enters:
   - **Merge by subject.** An entry on a subject the agent already has is a new version, never a second entry.
   - **Supersede on contradiction.** An entry that reverses an earlier one names it with `--supersedes <memory-id>`, and an owner correction supersedes the entry it contradicts. The earlier one stops being delivered and points to the later one.
   - **Retire on evidence.** An entry goes dormant, with its reason, when every path it names is gone, when a revert undoes the commit it cites, or when it was delivered in 10 separate sessions and never acknowledged. Age alone retires nothing. Recall still finds a dormant entry, and the agent or the owner can restore it.

   Growth leads to work, never to a cap (amended 2026-12-06, pli_71aee5ca, pli_f14835b3): four growing weeks mean a way out stopped working, so Lervo asks the agent that maintains it to fix it and closes that work when a later week does not grow, with no product owner or lead in between. It runs once the repository writes event schema 24, whose every reader knows Lervo as a party (pli_3a8cf156); details are in [agent memory entries](../../../specifications/knowledge/knowledge-store/agent-memory-entries.md). Nothing is refused, evicted, or held back. Delivery does not grow with the store: the start share, three recalled entries per prompt, and the per-action budget stay fixed.

5. **Concurrent writes lose no update.** One agent may run several sessions at once, and several agents share a piece of work. Work state is appended, never overwritten: each exchange is its own event, and message texts are content-addressed. Entries are versioned items in the knowledge store, which has one writer and keeps every version (ADR-0687), but its conflict rule, `decideKnowledgeWrite`, checks a write's base only for owner rules and rule profiles, and `recordAgentMemory` checks `expectedContentHash` outside the writer. So `agent_memory` writes now carry their base hash and are decided on it inside the writer. A write whose base moved is kept beside the current text in one version marked `unmerged`, delivered with both, and the agent's next write on that subject merges them.

6. **The conversation note and the notes section go.** The room stops writing `conversation_note` and the room block stops recalling notes. Notes already written expire as ADR-0693 decision 7 says.

## Within the background budget

ADR-0675 admits four background AI calls an hour for every knowledge stage together, and agents make up to 118 turns an hour (ADR-0701). This decision uses none of the four:

- Work state is folded from work-ledger events that exist already. Lessons are written by the agent's own session, which already runs a model and holds the work's context, in a command it runs anyway; only a correction without a command adds a turn, a few times a day across the team.
- Choosing what to deliver is structural: paths, anchors, and open work. No model ranks entries.
- Merging, superseding, and retiring are driven by subjects, commands, `git`, and delivery counts.

The four calls stay with owner-rule capture and document freshness.

## Acceptance

Merged is not done. The first acceptance is continuity of work in progress, tested on real agents: compacted or restarted mid-task, the agent's next turn continues the step it was on without being told. The second is the owner's purpose for knowledge: a new session, with no re-explaining, continues from what earlier sessions of the same agent learned and decided, shown in transcripts, at one week and again at four weeks after install. Supporting measures check that corrections fall where memory exists, that entries are used, and that delivery, CPU, and store size stay flat over time. The probes, measures, baselines, targets, and the simulation are in [agent memory performance](../../../specifications/knowledge/knowledge-store/agent-memory-performance.md) (pli_3590b35e). Until the reports meet them, the work stays open.

## Alternatives considered

- **A background reader.** Even reading only flagged turns competes with owner-rule capture for four calls an hour, and the reader sees less of the work than the agent that did it.
- **Asking only after corrections.** The first draft. It keeps pitfalls but loses what an agent found out or decided without being corrected, which is most of what a new session needs.
- **Rebuilding the memory store.** The store, lifecycle, anchors, and counters fit the purpose; the gap is in what enters and what a session receives.
- **Leaving work in progress to the provider's compaction summary.** It covers compaction only, never a new session, and Lervo can neither check nor measure it.

## Verification

- The tests in [agent memory capture](../../../specifications/knowledge/knowledge-store/agent-memory-capture.md#tests) pass: resuming after compaction and session start, work state with the words exchanged, subjects chosen by Lervo, filler refused, and concurrent writes with no update lost.
- An owner correction makes the next `Stop` hold once; a turn with no such moment is never held.
- A session whose worktree changed files that an entry names starts with that entry's text, its memory ID, and the acknowledge line, within the 1,500-character share.
- The room block and the room's result path write and recall no conversation note.
- The resume probes, the simulated six-month run, the continuity probes, and the 14- and 28-day reports meet their targets in [agent memory performance](../../../specifications/knowledge/knowledge-store/agent-memory-performance.md).

## Consequences

- A new session picks up what earlier sessions of the same agent learned and decided, and its knowledge builds with its work.
- Every change of work asks for one more field. An agent that answers `none` every time shows in the continuity probes and in `used`, not as a passing check.
- Memory levels off instead of growing with work; nothing useful is evicted to make room. If a way out breaks, the alarm shows a growing agent.
