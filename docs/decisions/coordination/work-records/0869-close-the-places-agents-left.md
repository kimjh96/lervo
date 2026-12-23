# ADR-0869: Close the places agents left

Status: `accepted`
Decision date: 2026-12-22
Related: [ADR-0661](../conversations/agent-organization/0661-let-every-member-of-a-conversation-work-in-it-from-its-own-worktree.md), [ADR-0703](0703-let-nothing-of-lervos-keep-a-finished-worktree.md), [ADR-0868](0868-carry-out-what-git-ignores-instead-of-sorting-it.md) ([closing](../../../specifications/knowledge/work-records/closing.md))

## Context

A member's worktree closes with its conversation. Two kinds of worktree were never reached by a close:

- **A place the agent left.** An agent works in one place of a conversation, the one its newest launch record names. When its first place once read as gone, the next call prepared a second, and the first stayed for as long as the conversation went on.
- **A place no launch record names.** The host keeps 256 launch records. Once a record leaves, no session can be opened in its worktree, and no close finds it.

We counted on the owner's Mac on 2026-12-22, reading only. Of 47 worktrees Lervo made for this project, 27 were in use, 7 were places an agent had left, 8 had no launch record, and 5 belonged to closed conversations ([ADR-0868](0868-carry-out-what-git-ignores-instead-of-sorting-it.md) covers those). None of the 20 held an uncommitted change.

## Decision

1. **Once per start of the resident core, the places nobody works in are closed.** It runs before the worktrees earlier closes left are tried again. Nothing looks by the clock.
2. **A member's place is unused when its agent works in a newer one.** The newest launch record of that agent in that conversation names another worktree that stands, and the conversation goes on. An agent whose newer place has no worktree keeps the older one. Only the worktree at the path Lervo derives for the branch is closed: once that one is gone, whoever has the branch checked out made that folder themselves.
3. **A worktree without a launch record is unused when its coordination record says whose it was and nothing else names that conversation.** No launch record, no note of a record that left for the bound, and no open work may name it. A member's coordination record does not say which conversation it took part in, so open work there does not hold the place, and need not: no session can come back to it. It must stand at the path Lervo derives for a `lervo/…` branch.
4. **It rests a day first.** A place prepared, or whose coordination record changed, within 24 hours stays.
5. **It closes as a finished conversation does.** The same looks come first, the same things leave it standing, and the same 30 days bring it back. Whether it is still unused is asked again right before it goes. The conversation it belongs to, and that conversation's work, do not change.
6. **What cannot be told is left and counted.** A worktree with no record of whose it was stays. The core's log counts it, with the places closed, left, taken up again, waiting past 32 per start, and the projects whose records did not read.
   - **A missing record counts as gone only while the records are whole.** A launch-record file whose content does not read is set aside with its bytes, and the file a write begins in its place, or in place of a missing one, says since when it is kept. A worktree whose conversation began before that may have had a record, so it stays and is counted, for as long as it stands. _(Added 2026-12-23: Lervo 0.105.3 wrote over such a file at the next launch, and the start after that closed the worktrees of open conversations.)_
   - **What still reads goes on, and the owner is told.** The records in such a file that read by themselves are taken back at once, so their conversations stay listed. What was lost beside them is unknown, so each is marked as [ADR-0884](workspace-folders/0884-look-at-every-folder-before-an-owners-removal-takes-the-first.md) marks a conversation that lost a member's record, and removing it never claims to know every folder. Two records that damage joined into one are not taken back when a key repeats, nor is one whose place in the text is inside another object, such as a record that lost the line opening its nested object. A join that repeats no key and stands in the list as a record does, or a field that is gone whole, is not detected. The newest 8 set-aside files stay, and Lervo removes older ones itself. An attention item reports, after the fact, how many conversations came back and names those that may be lost, or says that it is unknown. Damage often takes the fields that say a record was a member's or a removed conversation's, so the report never says that such a conversation is surely lost. Nobody has to look for a missing conversation or remove a file: only a folder Lervo cannot list asks something of the owner. _(Added 2026-12-23.)_
   - **A write keeps the records it does not know.** Another version of Lervo wrote them. While there is one, or while the notes of records that left for the bound do not read, nothing is closed.
7. **A close finds a worktree by its own path first.** Another worktree may have the branch checked out by then. The branch then stays, and the place still counts as closed.

## Consequences

- An agent keeps one place in each conversation it takes part in, not one in all.
- An agent's earlier session in a place that closed cannot be continued there until the restore command brings the worktree back.
- A branch whose commits no default branch holds stays, as in every close.
- A place that is left is in the owner's list with its reason, as a folder no agent works in, and is tried again at the next start. The list never calls its conversation finished.
- After a launch-record file did not read, the worktrees from before it that no record names any more take up disk until someone removes them. We preferred that to closing a conversation the owner has open.
- Two cases can still close the worktree of an open conversation after a launch-record file did not read. We accept both for now:
  - The Mac's clock stood far back when the new file began. Its date is then earlier than the open conversations, so they read as begun while the records were whole.
  - An older version of Lervo wrote the file afterwards. It drops the date, so a missing record counts as gone again.
- A worktree nothing names is not removed by Lervo. On the day above there was one.
