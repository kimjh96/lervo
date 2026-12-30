# Agents finish what they take

Status: `active`
As of: 2026-12-04

This roadmap delivers parts 1 and 2 of [ADR-0696](../../decisions/coordination/conversations/agent-organization/0696-let-agents-finish-what-they-take-without-being-woken.md). An agent no longer ends a turn on work it can do now, and the event it waits on becomes its next turn, so the owner and the product owner stop being the wake-up mechanism. [Agent commitments and the Stop gate](../../specifications/knowledge/knowledge-store/agent-commitments.md) and [commitment waits](../../specifications/knowledge/knowledge-store/commitment-waits.md) state the rules. Part 3, one session per task, follows as its own roadmap entry once it is planned.

## Completion rule

A part is complete only when the owner can observe it in installed use, as the [core outcomes](../../product/vision/core-outcomes.md) require: it is released with the CLI, upgraded on the owner's Mac, and seen in a real conversation. A merged pull request or passing tests alone do not complete it.

## What replaces parts 1 and 2

[ADR-0700](../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md) replaces the `Stop` gate and the waits. Its stage 1 removes them (piece 2, Haru):

- [ ] Lervo asks GitHub nothing about agents' work or memory, except why the settled checks of a commit an agent pushed failed ([ADR-0896](../../decisions/knowledge/store/agent-memory/0896-keep-a-failed-check-as-the-lesson-of-the-agent-that-pushed-it.md)), and a test names the few modules that may ask it.
- [ ] No turn's end is refused for work an agent holds, and no captured commitment wakes its holder.
- [ ] A pull request proves and closes nothing. An entry that already names one keeps it as text.
- [ ] After the upgrade, a repository's provider settings hold no `--observe` handler Lervo wrote, and the user's commands and comments are unchanged.
- [ ] Stored commitments and waits are kept for the move to [work records](../../specifications/knowledge/work-records.md).

Piece 4 (Haru) adds the [work commands](../../specifications/knowledge/work-records/commands.md):

- [ ] An agent assigns, finishes, asks about, returns, and drops work with `lervo work`, and a repeated, empty, or made-up commit counts for nothing new.
- [ ] A turn is shown only the agent's own work, and no line when there is none.
- [ ] No turn's end is refused for a document proposal, and the next turn shows it.
- [ ] A finished sub-conversation closes only when nothing is lost, also by a file that comes in late, and is kept with the reason otherwise.
- [ ] In installed use, a finished sub-conversation's worktree goes unless it holds another repository or a change that is not committed, and what Git ignored in it and commits only its reflog reached come back with it for 30 days ([ADR-0703](../../decisions/coordination/work-records/0703-let-nothing-of-lervos-keep-a-finished-worktree.md), [ADR-0868](../../decisions/coordination/work-records/0868-carry-out-what-git-ignores-instead-of-sorting-it.md), pli_6822e48e, pli_3005c76b).
- [ ] In installed use over one day, no agent keeps a second worktree in a conversation, and no worktree without a launch record stays unless it is listed or counted with the reason ([ADR-0869](../../decisions/coordination/work-records/0869-close-the-places-agents-left.md), pli_fe24bed9).
- [ ] In installed use over one day, also in a repository without Rust, what tools marked as theirs takes at most 10 GiB in the places agents rest in, no place in use loses any of it, and each pass logs what it cleared and what it could not read ([ADR-0888](../../decisions/coordination/work-records/workspace-folders/0888-bound-what-tools-can-make-again-in-resting-places.md), pli_dd1a2839).
- [ ] In installed use, a worktree an agent made inside its place goes once its work landed and it rested a day, one with a change that is not committed or not landed stays, and the counts and the disk are measured before and after ([ADR-0964](../../decisions/coordination/work-records/workspace-folders/0964-close-the-worktrees-agents-made-inside-their-places.md), pli_20bbbf65).
- [ ] In installed use, a sub-conversation whose open work waits only for the owner closes, its session and worktree go, and the owner's answer starts the same agent in the conversation above ([ADR-0879](../../decisions/coordination/work-records/0879-carry-work-that-waits-for-the-owner-to-the-conversation-above.md), pli_30ae837d).
- [x] Every ending of a session ends what its provider started, and lists what still runs with its session without ending it (ADR-0703 decision 5).
- [ ] Removing a conversation or retiring an agent hands its work on.
- [ ] An `@Name` that no open work record backs calls nobody, and the sender's next turn says so once (decided 2026-12-02).
- [ ] A reviewed result whose approval named the commit its merge landed, or named no commit and came before that result, closes at its requester's next normal turn end that shows it. A result that does not close says in the call which review it waits for (pli_a5c467f2).
- [ ] A worker that ends its turn while a command or subagent it started still runs, such as a watch on its own checks, is not sent up, and it does nothing to make that so. The end of that work wakes it, and rule 2 applies after the deadline ([waits](../../specifications/knowledge/work-records/waits.md), pli_cd30d7e1).
