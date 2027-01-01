# Closing conversations, and where work goes

Status: `planned`
As of: 2026-12-30

Part of [work records](../work-records.md) ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md), [ADR-0703](../../../decisions/coordination/work-records/0703-let-nothing-of-lervos-keep-a-finished-worktree.md), [ADR-0868](../../../decisions/coordination/work-records/0868-carry-out-what-git-ignores-instead-of-sorting-it.md), [ADR-0867](../../../decisions/coordination/work-records/0867-look-at-a-worktree-its-owner-removes-as-at-a-finished-one.md), [ADR-0869](../../../decisions/coordination/work-records/0869-close-the-places-agents-left.md), [ADR-0879](../../../decisions/coordination/work-records/0879-carry-work-that-waits-for-the-owner-to-the-conversation-above.md)). It replaces the sweep of ADR-0695, which nothing called, and `lervo workspace done`.

## When a conversation is finished

Only a sub-conversation is closed by itself. The owner closes the others.

It is finished when it had work, and no open record names anyone in it as worker, requester, or whose move it is, except a record only the owner can move. A result that still waits for its requester is open. A record that waits for the owner, such as one rule 2 sent up, does not keep the conversation: on 2026-12-06 such records kept 38 finished sub-conversations idle for up to six days (pli_8a906bf8). When the conversation closes, that record moves as [where work goes](#where-work-goes) says and stays open in the owner's list. A record the owner stopped keeps it, since only the owner's word ends a stop. A question that waits for the owner's answer needs an agent the answer can reach, and so does work that waits only for such records. They do not keep the conversation when an open conversation is above it and the same agent is not gone there: they go on with that agent there ([ADR-0879](../../../decisions/coordination/work-records/0879-carry-work-that-waits-for-the-owner-to-the-conversation-above.md)). Otherwise they keep it, since no answer would reach the agent (`work_worker_gone`). Work that also waits for an agent, whose call is still to come, or whose worker handed Lervo a wait keeps it too. One that never had a record is not finished, so conversations from before the records stay.

Each command that changes a record notes it in the conversation's profile, and takes it back when work comes in. A note looks at every sub-conversation of the project, so a missed one is made up by the next. No timer runs.

## What happens to it

Closing a conversation and removing its worktree are two things. A close removes only a worktree at a path Lervo makes for the branch, never a folder that only has the branch checked out.

| State                                                               | Conversation            | Worktree             |
| ------------------------------------------------------------------- | ----------------------- | -------------------- |
| Work is open, or a worktree holds changes or could not be looked at | Stays open, with reason | Stays                |
| Finished, and a worktree holds what the close cannot keep           | Closes                  | Is left, with reason |
| Finished, and everything is certain or carried out                  | Closes                  | Goes                 |

Only two things are certain: what Git on this host holds, and a directory the tool that made it marked as its own. Such a directory is a `node_modules` with a tracked `package.json` beside it and its installer's mark in it, or one with a valid `CACHEDIR.TAG`, with no other repository inside. In a pnpm workspace, a package's `node_modules` counts as marked when the root's `node_modules` carries pnpm's mark and the lockfile pnpm keeps there, `node_modules/.pnpm/lock.yaml`, names the package as an importer. A name such as `build` or `dist` says nothing. Each package's build in this repository ends by tagging its ignored `dist/` with `CACHEDIR.TAG`, so its output is marked, also after Vite empties it. No remote is asked.

Everything else Git ignores is carried out, whatever it is and whatever made it ([ADR-0868](../../../decisions/coordination/work-records/0868-carry-out-what-git-ignores-instead-of-sorting-it.md)). Right before the worktree goes, and after what brings it back is recorded, it moves to a directory of this close alone, `closed-worktrees/<workspace>/<worktree>-<close>/` beside the report, at the same paths. The restore command copies it back. When the worktree is not removed, the files go back first, and it is left (`not_removed`). A file the worktree has again by then is not written over. What did not go back stays where it was carried, and so does what an earlier close that died left. The record of the removal is taken back, and `leftFiles` in the report names those directories until the next close of the worktree takes them over as `earlierFiles`. A removed worktree's files are deleted with its record, after 30 days, and only from under `closed-worktrees/`; what among them a tool can make again may go earlier ([Output in resting places](#output-in-resting-places)). When the worktree still stands then, because its close died, its files move to `leftFiles` instead.

An ignored directory with another repository inside is not carried, since a move breaks the links of its worktrees. It keeps the worktree (`ignored_files`).

- **Stays open:** `uncommitted_changes`, `operation_in_progress` (a rebase, merge, cherry-pick, revert, or bisect), `in_use` (a program runs in it), `waits_for_integration`, or `not_checked` when Git cannot be read.
- **Is left:** `hidden_changes` (a file that differs although a flag of the index hides it), `reflog_only_commits` (more than 64 commits that no branch holds), `worktree_refs`, `ignored_files`, `not_checked` (submodules, or a check that did not finish), or `not_removed` when Git refuses.

A left worktree keeps its files, its branch, and its coordination records until it is gone, but it holds nobody up:

- **Its files.** Closing empties its file claims when nothing in it is uncommitted. They stay for `hidden_changes`, `not_checked`, and `not_removed`, where an uncommitted change could not be ruled out.
- **Its branch.** A closed conversation holds no branch, whatever the reason its worktree was left. Git opens a branch in one worktree at a time, so whoever takes it up starts with `git switch --detach <branch>` and pushes with `git push origin HEAD:<branch>`. The left worktree does not change.
- **Opened again.** Its session claims a file again before it writes it, and is told who holds it meanwhile. It holds its branch again too.

A conversation that claims a file while it is being closed stays open, its claims untouched. When the claims cannot be emptied, it stays open. A close that died before the end is tried again.

A `lervo/…` branch of a removed one is deleted only when the default branch holds it.

## How it closes

The core closes a conversation only for `workspace.retire` with `finished: true`, which the ADE sends and the owner's own removal does not.

1. It is a sub-conversation, and its records say it is finished. Otherwise `conversation_not_finished`.
2. Every worktree of it, its members' included, is looked at before anything is removed. One that stays open stops it with `conversation_kept`.
3. Right before each worktree goes, the records and the worktree are both looked at once more.
4. Before it is removed, the report ([conversation cleanup](../../execution/operating-attention/report-contract.md#conversation-cleanup)) gets the command that brings it back, and a ref under `refs/lervo/closed/` holds its commit for as long, 30 days. A ref beside it, `…-reflog-<n>`, holds each commit that only the worktree's reflog reaches and no branch or remote holds. What Git ignores without a tool's mark is carried out after that. A close that stops or is killed in between leaves what brings back every worktree that went. When it was killed while Git removed the worktree, Git can still list one whose folder is gone. The command drops that listing first, and it never touches a worktree that stands. A folder that was half deleted at the kill still stands, so the command refuses it: move that folder away first, then run the command. When that cannot be recorded, nothing is removed (`conversation_not_recorded`).

Steps 3 and 4 run for one worktree at a time on this host, whoever closes it ([ADR-0964](../../../decisions/coordination/work-records/workspace-folders/0964-close-the-worktrees-agents-made-inside-their-places.md)). A close that waits for another one of the same path for 60 seconds refuses with `worktree_closing` (`reason: "in_use"`) and changes nothing. The refs are `refs/lervo/closed/<workspace>/<worktree>-<close>`, so no two closes share one, also when a worktree is made again at a path that closed. Each then has an entry of its own. The restore commands of both name the same path, so only one can come back there at a time.

When Git does not remove the worktree, this close's own record and refs are taken back. When Git has let go of it and left some of its files, the record stays, because nothing else brings it back. A folder that is no worktree any more is left alone (`worktree_unregistered`).

The owner's own removal does not ask whether the records say the conversation is finished. It looks at every worktree before the first goes and at each again right before it goes, in the same way, and keeps the same things for the same 30 days ([ADR-0884](../../../decisions/coordination/work-records/workspace-folders/0884-look-at-every-folder-before-an-owners-removal-takes-the-first.md)). What the close would leave refuses the removal instead, and one that stops after a folder went fails with `workspace_partly_removed` ([retiring a workspace](../../execution/product-surfaces/ade-sessions.md), ADR-0867).

Whatever keeps a conversation open, or a worktree, is in the owner's list with its reason. It leaves the list when the conversation closes or has work again, or when the left worktree is gone. A conversation that was kept open is noted anew, and tried again, when a record of the project changes and what kept it is gone. A conversation that closed while worktrees of it were left is closed again once each time the resident core (`lervo application serve`) starts, when every worktree it left would go now, by the same rules; one that would still stay keeps it as it is. A close again that is refused, such as while a program runs in the folder, changes nothing of the list, so the conversation stays listed as closed and is tried again at the next start. Nothing looks by the clock.

## Places agents left

An agent works in one place of a conversation. Before the left worktrees are tried again, each start of the resident core closes the places nobody works in any more ([ADR-0869](../../../decisions/coordination/work-records/0869-close-the-places-agents-left.md)), at most 32 per start:

- **A member's older place**, when it stands at the path Lervo derives for its branch, the agent's newest launch record in that conversation names another worktree that stands, and the conversation is open. A folder someone else made for that branch, or the main checkout with it, is never closed.
- **A worktree no launch record names**, when it stands at the path Lervo derives for its branch, its coordination record names one conversation, and no launch record, eviction note, or open work names that conversation. A member's coordination record names its own workspace and not the conversation it took part in, so open work of that conversation does not hold the place: without a launch record its agent cannot come back to it, and the next call prepares another.

Either stays for 24 hours after it was prepared, or after its coordination record last changed. It closes by the steps above, with "is still unused" in place of "is finished", also right before it goes. What keeps it is listed with its reason, as for a left worktree, but as a folder no agent works in, never as a finished conversation (`agentLeft` in the report). Its branch stays while another worktree has it checked out. The conversation it belongs to and its work do not change.

A worktree of Lervo's that nothing says whose it was stays, and so does one no launch record names whose conversation began before the launch records did (`since` in the [record file](../../execution/product-surfaces/ade-sessions.md)): its record may have been lost with a file that did not read. The core's log line `unused_agent_places` counts both as `unowned`, beside `closed`, `kept`, `used` (taken up again meanwhile), `waiting` (past the 32), and `unread` (projects whose records could not be read, of which nothing is closed: the launch-record file or the eviction notes do not read, or a launch record has a shape this version does not know).

## Worktrees agents made inside their places

An agent makes a worktree for each task inside its own place and goes on there, so no close of a conversation reaches them. The pass over resting places closes the finished ones ([ADR-0964](../../../decisions/coordination/work-records/workspace-folders/0964-close-the-worktrees-agents-made-inside-their-places.md)). It looks only at registered worktrees strictly inside a place Lervo made, the deepest first. One closes when all of this holds:

- **Its work landed:** the default branch holds its `HEAD`, or a copy of each of its changes.
- **It rested:** nothing used the worktree itself for 24 hours, and no process works in it. That its agent still works in the place around it does not matter.
- **Nothing in it keeps it:** nobody locked it, and it checks as one that goes, as in [How it closes](#how-it-closes).

It goes by the steps above: first the record, the ref, and the files Git ignores, then `git worktree remove` without `--force`. The report lists it with `insidePlace`, in an entry of its own beside those of conversations, for 30 days. The owner reads how many went, and never that a conversation closed. The place, its conversation, and every branch stay. An agent that wants one back uses the command in the report. The commands of an entry run in the order they are listed, a worktree before those inside it.

A pass starts no further one after 15 minutes; the rest wait for the next pass. The core's log line has the outcome under `worktrees`: `removed`, and why others stay, as `unlanded`, `inUse`, `recent`, `kept` by reason (`gone` when another process closed it first), `unowned` (nothing says whose the place is), `unread`, and `waiting`; or `failed` with a code when none was looked at. The output of resting places is bounded in either case. `apps/cli/src/inner-worktrees.ts` owns the decision.

## Output in resting places

What tools can make again is bounded while conversations go on ([ADR-0888](../../../decisions/coordination/work-records/workspace-folders/0888-bound-what-tools-can-make-again-in-resting-places.md)). In all resting places of the host together, directories a tool marked as its own take at most 10 GiB. The mark is the one a closing looks for: a valid cache directory tag, or a `node_modules` its installer marked, with no other repository inside. A directory without a tag counts too when tagged directories at the same path in two other worktrees of the repository held every entry right inside it ([ADR-0926](../../../decisions/coordination/work-records/workspace-folders/0926-know-output-its-tool-could-not-mark.md), `apps/cli/src/output-mark-memory.ts`). Everything else Git ignores stays.

Each directory counts once it rested: no process uses it and nothing used it for 6 hours ([ADR-1153](../../../decisions/coordination/work-records/workspace-folders/1153-judge-output-by-the-use-of-each-directory.md)). What was built is used when anything inside it changes. What was installed, a `node_modules` or a Python environment, is only read by who works with it, so the use of its worktree is its use: its Git index, a move of its `HEAD`, a session prepared there, or a write in its output. So is the use of every registered worktree of the host's repositories that reaches it through a link Git does not track. A process uses a directory when it works inside, has a file in it open, or was started with a path in it, in its arguments or its environment; for what was installed, anywhere in such a worktree. Lervo keeps those texts in memory only. While a worktree of a repository does not read, nothing installed in that repository goes. A worktree that was removed after the pass listed it has no links, so it holds nothing back.

When a session ends, and when a directory that was used too recently at the last pass can have rested, the resident core starts one pass as a low-priority process, at most once an hour. It looks at every worktree Lervo made and the registered worktrees inside them. Past the bound, it clears output of worktrees at rest first, the longest at rest first; then built output of worktrees in use, the largest first. It asks again right before whether the directory is in use. Nothing in the owner's own checkouts goes; only their links are read. Nothing in a temporary folder goes either, whoever made it: the system clears those ([ADR-1204](../../../decisions/coordination/work-records/workspace-folders/1204-leave-temporary-folders-to-the-system-that-clears-them.md)). Built output that is only read for 6 hours can go and has to be built again.

The files a close carried out of a worktree share the bound ([ADR-1122](../../../decisions/coordination/work-records/workspace-folders/1122-bound-what-tools-can-make-again-in-the-files-of-closed-worktrees.md), `apps/cli/src/closed-worktree-places.ts`). Each directory a close carried to is a place of its own, at rest since the close. There, a directory counts only when the close carried it whole, no link is on the way to it, and the repository's memory of tagged output covers it (ADR-0926); everything else stays for its 30 days. A worktree that still stands at the time, because its close goes on or died, keeps its carried files, and so does what `leftFiles` names. A cleared directory first moves to `closed-worktrees/cleared-output/`. A worktree brought back later may lack its build output.

The core's log line `resting_output` holds the outcome: `before` and `after` in bytes, `cleared`, `failed`, `inUse`, and `recent` directories, `unread` for each worktree, project, directory, or report of closed worktrees that did not read, `unreadWorktrees` with the path and the reason of the first three worktrees among them, and `restsAt`, the time the first `recent` directory, or `recent` worktree inside a place, can have rested. `resting_output_failed` says a pass did not finish; the next starts an hour after that one began. `apps/cli/src/resting-output-passes.ts` owns when a pass starts, and `apps/cli/src/resting-output.ts` what it clears.

## Where work goes

When a conversation is removed, or an agent is retired, its records move in one write by the rules: to whoever asked, or to the owner when that one is gone too. Whoever is gone is given nothing until the owner writes to it.

A finished conversation that closes hands its open records to the same agents in the nearest open conversation above it, in one write by Lervo with the cause `gone`. The requester, the worker, whose move it is, and who was asked or handed it over name the agent there. What a record waits for does not change. A record the owner holds is a new revision, so the owner's delegate is called on it once more (ADR-0768). An agent that is gone in the conversation above hands its records on by the rules, as when the owner removes the conversation.

**What was said goes with them.** After the first look and before any worktree goes, the close keeps with each of those records the words of the turn that changed it last (`apps/cli/src/work-closed-words.ts`), because a session's transcript cannot be read once its worktree is gone. When that change had [its own message](commands.md#the-words-of-a-change), it keeps the message instead. They are kept in this host's work words (`work-words/<item-id>.json`) at the record's revision, by the agent that wrote them, with `closed`: the closed conversation's title and the branch its agent worked on. Two readers use them, also after the core starts again:

- A call made by the move carries them as the asking agent's words, and names the closed conversation in its last line. It carries them only while every change after them is a move with the cause `gone`, so they hold when the conversation above closes too, and not once the work went on (`actedRevision` in the fold).
- A call made by the end of a question that was asked in a closed conversation shows who asked it, its title and words, and the closed conversation with its branch. The answer an agent reads on its record during a turn shows the same. Only the first call after the question ended shows it ([Reach](reach.md)).

Privacy: the words are the agent's own, kept on this host only, up to 8,000 characters for each record, and removed with the record's words file when the core first starts after 30 days without a change. Failure meaning: when no transcript could be read, the kept text says that Lervo could not read what was said. When the words cannot be written, the close fails with `conversation_not_recorded`, removes nothing, and lists the conversation as `not_removed`. A close that is tried again leaves words it kept before as they are.

The worktree or the agent goes first. If the records then cannot be written, twice in a row, the command fails with `work_not_handed_on`, and the work waits in the owner's list. Running the command again retries: an agent that is retired already only has its work handed on. A repository whose records are not on has none to move.
