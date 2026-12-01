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
  - **Every session is idle.** No process has its working directory in the worktree, which is the existing retire check. The core's routing state for the conversation has no running turn, no waiting delivery, and no answer still owed. The last turn ended at least 1 hour ago.
    - A conversation whose lead ran `lervo workspace done` (`doneAt`) skips the hour.
    - A top-level conversation the owner started waits 7 days after its last turn instead of 1 hour. The owner may come back to read it.
  - **Its work is recoverable.** Every check below must pass:
    - The worktree has no change to a tracked file and no untracked file Git does not ignore.
    - `HEAD` and every branch of the conversation are in a remote-tracking ref, or in the default branch by the retire rule's patch check (`branchMerged`).
    - No stash entry names one of its branches, or has its `HEAD` as its base. The stash is shared by every worktree, so the check reads all of it.
    - Every file Git ignores lies under a path that can be rebuilt: `node_modules`, `target`, `dist`, `build`, `coverage`, `.turbo`, `*.tsbuildinfo`, and Lervo's own `.lervo/data` and `.lervo/run`. Any other ignored file, such as `.env`, can hold something nothing else holds.
    - `.lervo/state` counts as rebuildable except for the worktree's workstream. Its `.lervo/state/workstreams/current.json` holds the whole workstream snapshot. The event `workstream.snapshot.recorded` carries only the snapshot's hash and artifact ID, and the bytes live in content-addressed storage. So the check needs two things: the registered repository holds that event for the file's hash, and the artifact it names can be read from the project's store with bytes that hash to the same value. Until both hold, the reason is `workstream_unrecorded`.
- **What it removes.** A finished conversation is retired as `lervo workspace retire` retires it, without `discardChanges`, so it takes the same refusals. The `lervo/…` branch is deleted only when the default branch already holds it. Every other branch stays, and so does each repository's history. The worktree comes back with `git worktree add`.
- **What it keeps and lists.** A conversation that meets the first two conditions but fails a recoverable check is never removed. It goes on the owner's list with its path, its title, its size, and the first check it failed: `uncommitted_changes`, `unpushed_commits`, `stash`, `ignored_files`, or `workstream_unrecorded`.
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
  - The wrapper keeps a host-local report, `conversation-cleanup.json`, beside `hosted-launches.json`. It holds `lastRunAt`, the last sweep that removed something, and the current keep list, bounded to 256 entries. Space freed is the size of each worktree measured just before it was removed.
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
- A test pins the workstream check against a real recording: a worktree whose snapshot artifact is readable from the project's store passes, and one whose event exists but whose artifact is missing or differs is kept as `workstream_unrecorded`.
- An end-to-end test runs a sweep against a temporary repository with remote-tracking refs. It removes the finished worktree and keeps a dirty one, one with local-only commits, one with a stash entry, and one with an ignored `.env`.
- `lervo workspace sweep --dry-run` on the owner's Mac lists the conversations it would remove and keep, and matches the survey above, before the first real sweep runs.
- With the ADE closed, a sweep runs from the active host resident and its report appears in `lervo application attention`. With both residents running, only one sweep runs in any 30 minutes.
