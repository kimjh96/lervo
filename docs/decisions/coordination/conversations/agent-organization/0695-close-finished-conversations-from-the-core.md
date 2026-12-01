# ADR-0695: Close finished conversations from the core

Status: `proposed`
Decision date: 2026-12-01
Amends: [ADR-0666](0666-let-a-conversation-hold-sub-conversations.md) (sub-conversations close when their work is done)
Applies: [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (cross-check, reversible effect, notice)

## Context

On 2026-12-01 the Mac held 102 worktrees under `~/.lervo/workspaces/lervo`, about 171 GB, and its disk was 85% full. Finished conversations were not being closed, for three reasons:

- ADR-0666 closes only a sub-conversation, and only after its lead runs `lervo workspace done`. Leads rarely ran it, and the owner's own conversations never close at all.
- The ADE decides the close (`apps/ade/src/features/workspaces/model/finished.ts`), so nothing closes while the ADE is closed.
- A close the core refused is not tried again while the interface runs.

A survey that day sorted the worktrees by their Git state:

| State                                                           | Worktrees | Size     |
| --------------------------------------------------------------- | --------- | -------- |
| Clean, `HEAD` in `origin/main`                                  | 68        | 101.6 GB |
| Clean, `HEAD` on a remote branch                                | 7         | 33.7 GB  |
| Clean, `HEAD` only in local commits                             | 24        | 41.4 GB  |
| With uncommitted changes or untracked files Git does not ignore | 3         | 2.4 GB   |

Four of them had an open pull request. Pull requests often come from a branch the agent created and pushed inside the worktree, such as `eren/show-start-failures`, and not from the worktree's own `lervo/…` branch. That `lervo/…` branch usually never gets a pull request.

The owner asked for three things. The core decides when a conversation is finished, without a declaration. Nothing that cannot be recovered is deleted; the owner gets a list of it instead. The owner is told afterwards what was removed and how much space was freed.

## Decision

- **The core decides, without a declaration.** A conversation is finished when all of the following hold:
  - **Its pull requests are done.** Its branches are its record's branch plus every branch checked out in its worktree, read from the worktree's own `HEAD` reflog. Every pull request of those branches is merged or closed.
    - A conversation with no pull request counts as done when `HEAD` and every one of its branches are in the default branch and nothing has happened in it for 24 hours.
    - Without `gh`, or when the lookup fails, this is a credential notice only. Pull requests are then judged by that same rule: everything is in the default branch, and 24 hours have passed.
    - A sweep reads pull requests with one `gh pr list --state all` per repository, never one call per worktree.
  - **Every session is idle.** No process has its working directory in the worktree, which is the existing retire check. The core's routing state for the conversation has no running turn, no waiting delivery, and no answer still owed. The last turn ended at least 1 hour ago.
    - The session host holds no session of the conversation, in any status. That covers a conversation the owner is reading, which only the ADE and the session host can see. The wrapper asks the session host for the sessions it holds. When no session host runs, none is held.
    - An answer still owed 24 hours after its question, such as one owed by an agent that is gone, would keep the conversation open forever without anyone knowing. Such a conversation goes on the keep list with the reason `answer_owed`.
    - A conversation whose lead ran `lervo workspace done` (`doneAt`) skips the hour.
    - A top-level conversation the owner started waits 7 days after its last turn instead of 1 hour. The owner may come back to read it.
  - **Its work is recoverable.** Every check below must pass. Each one covers something that leaves with the worktree's directory or its `.git/worktrees/<name>`:
    - The worktree has no change to a tracked file and no untracked file Git does not ignore.
    - `HEAD` and every branch of the conversation are in a remote-tracking ref, or in the default branch by the retire rule's patch check (`branchMerged`).
    - The worktree's own `HEAD` reflog reaches no commit that no branch or remote-tracking ref holds, such as work done on a detached `HEAD`.
    - No rebase, merge, cherry-pick, revert, or bisect is in progress.
    - The worktree has no ref under `refs/worktree/`.
    - The stash is shared by the whole repository and stays, so it is no risk and is not checked.
    - Every file Git ignores is judged file by file, never by its top-level directory. A file can be rebuilt when one of its path's directories is `node_modules`, `target`, `dist`, `build`, `coverage`, or `.turbo`, when it lies under `src-tauri/gen` or `src-tauri/binaries`, when it is a `*.tsbuildinfo`, or when it lies under Lervo's own `.lervo/data`, `.lervo/run`, or `.lervo/state`. `.claude/settings.local.json` counts only when its bytes equal the hook settings the core writes for that worktree's session, because the owner may have added their own permissions there (invariant 5). Any other ignored file, such as `.env` or a capture directory, can hold something nothing else holds.
  - **A worktree locked with `git worktree lock` is never swept** and is not listed: someone locked it on purpose.
- **What it removes.** A finished conversation is retired as `lervo workspace retire` retires it, without `discardChanges`, so it takes the same refusals. The `lervo/…` branch is deleted only when the default branch already holds it. Every other branch stays, and so does each repository's history.
  - **No race with a join.** A mention's `room.join` can prepare a launch in the worktree after the checks pass. The sweep takes the per-conversation lock that join and open use, repeats the idle check under it, and retires while it holds the lock. A conversation whose lock is taken is left for the next sweep.
  - **The worktree's workstream is kept.** `.lervo/state/workstreams/current.json` exists only in the worktree, and since the Hub is retired (ADR-0694) nothing else holds a copy. The sweep copies it into the cleanup record before it removes the worktree.
  - **Each removal can be undone.** For every conversation it removed, the cleanup record keeps the workspace ID, title, branch, `HEAD` commit, path, and the workstream copy for 30 days. `git worktree add <path> <HEAD>` brings the worktree back, then the copy goes back to its place. Entries leave by age only.
- **What it keeps and lists.** A conversation that meets the first two conditions but fails a recoverable check is never removed. It goes on the owner's list with its path, its title, its size, and the first check it failed: `uncommitted_changes`, `unpushed_commits`, `reflog_only_commits`, `operation_in_progress`, `worktree_refs`, `ignored_files`, or `answer_owed`.
- **Who runs it.** The sweep is one core function, `sweepFinishedConversations({ dryRun, limit, now })`. It answers `{ removed: [{ workspaceId, title, bytes }], kept: [{ workspaceId, path, reason }] }` and holds no lock and no state of its own.
  - A wrapper around the function owns the host lock, the report file, and attention. Every caller goes through the wrapper.
  - Two residents call the wrapper in process every 30 minutes: the resident core (`application_serve`) and the host resident (`lervo knowledge worker --watch --host`, the `com.lervo.knowledge.host` launchd agent on macOS and its systemd user service on Linux and WSL). The host resident calls it only while it holds the host resident lock as the active resident.
    - Neither resident starts `lervo workspace sweep` as a process. A launchd plist pins one installed version's path, and launchd's `PATH` may not find `lervo` at all.
  - The sweep has its own host lock: a file created exclusively (`wx`), with the holder's pid and presence, kept apart from the knowledge locks. The wrapper sweeps only when it takes the lock and the report's `lastRunAt` is at least 30 minutes old. So nothing has to know whether the ADE runs, which no process observes well.
  - Each host sweeps only its own worktrees. Worktrees live on one host, so the knowledge rule that prefers one host does not apply.
  - One sweep removes at most 20 conversations, so a large backlog clears over several sweeps.
  - `lervo workspace sweep [--dry-run]` calls the same wrapper by hand. With `--dry-run` it lists what a sweep would remove and keep, changes nothing, and leaves `lastRunAt` as it was.
  - The ADE no longer closes anything itself. `finished.ts` goes, and the ADE shows what the core reports.
- **Notice after the fact.** No sweep waits for the owner.
  - The wrapper keeps a host-local report, `conversation-cleanup.json`, beside `hosted-launches.json`. It holds `lastRunAt`, the removals of the last 30 days with what undoes each, and the current keep list, bounded to 256 entries. The workstream copies live beside it, one file per removal, and leave with their entries. Space freed is the size of each worktree measured just before it was removed.
  - `lervo application attention` shows `conversations_cleaned`, with the count, the bytes freed, and the titles, until the owner has seen it. It shows `conversations_unrecoverable` for each conversation on the keep list, with its path and reason. Both change the operating attention contract (`packages/application-contract`). Their titles and paths are host-local and never leave the host.
  - The ADE footer shows one line when it next opens, for example "Lervo removed 12 finished conversations · 18 GB freed". Expanding the line lists the conversations, and then the ones kept and why. The line stays until the owner expands or dismisses it, unlike a transient line, which shows for 3 seconds. It ranks just above transient lines, and the owner rule's order is otherwise unchanged.
  - The report holds titles, paths, branches, and sizes, never message text. No event carries it.

## Consequences

- The backlog shrinks with no step from the owner. The 68 worktrees whose `HEAD` is already in `origin/main` (101.6 GB) are removed once their conversations have been quiet long enough.
- The 24 worktrees that hold only local commits are kept and listed. Some of them may be squash-merged work that the patch check cannot match; the owner decides those.
- A conversation that is reopened after it was removed starts again as a restored one would: `lervo workspace restore` brings back a copy that a retire kept, and `git worktree add` brings back a branch.
- `lervo workspace done` still works and only shortens the wait.

## Verification

- Unit tests of the decision cover every condition and every check that keeps a conversation, including a pull request open from a branch the worktree checked out.
- An end-to-end test runs a sweep against a temporary repository with remote-tracking refs. It removes the finished worktree, copies its workstream, and restores it from the record. It keeps:
  - a dirty worktree;
  - one with local-only commits, and one with commits only its detached `HEAD` reflog reaches;
  - one in the middle of a rebase;
  - one with a `refs/worktree/` ref;
  - one with an ignored `.env`;
  - one whose `.claude/settings.local.json` differs from the core's.

  It leaves a locked worktree alone, and leaves one whose join holds the conversation lock to the next sweep.

- Before the first real sweep, `lervo workspace sweep --dry-run` runs on the owner's Mac, and its keep list, with reasons, is posted for review.
- With the ADE closed, a sweep runs from the active host resident and its report appears in `lervo application attention`. With both residents running, only one sweep runs in any 30 minutes.
