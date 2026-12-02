# ADR-0695: Close finished conversations from the core

Status: `proposed`
Decision date: 2026-12-01
Amends: [ADR-0666](0666-let-a-conversation-hold-sub-conversations.md) (sub-conversations close when their work is done)
Applies: [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (cross-check, reversible effect, notice)

## Context

On 2026-12-01 the Mac held 102 worktrees under `~/.lervo/workspaces/lervo`, about 171 GB, and its disk was 85% full. Finished conversations were not being closed, for three reasons:

- ADR-0666 closes only a sub-conversation, and only after its lead runs `lervo workspace done`. Leads rarely ran it, and the owner's own conversations never close.
- The ADE decides the close (`apps/ade/src/features/workspaces/model/finished.ts`), so nothing closes while the ADE is closed.
- A close the core refused is not tried again while the interface runs.

A survey that day sorted them by Git state:

| State                                                           | Worktrees | Size     |
| --------------------------------------------------------------- | --------- | -------- |
| Clean, `HEAD` in `origin/main`                                  | 68        | 101.6 GB |
| Clean, `HEAD` on a remote branch                                | 7         | 33.7 GB  |
| Clean, `HEAD` only in local commits                             | 24        | 41.4 GB  |
| With uncommitted changes or untracked files Git does not ignore | 3         | 2.4 GB   |

Four had an open pull request, often from a branch like `eren/show-start-failures`, not the worktree's `lervo/…` branch.

The owner asked that the core decide when a conversation is finished, without a declaration; that nothing unrecoverable be deleted, but listed for the owner; and that the owner be told afterwards what was removed and how much space was freed.

## Decision

- **The core decides, without a declaration.** A conversation is finished when all of the following hold:
  - **Its pull requests are done.** Its branches are its record's branch plus every branch checked out in its worktree, read from the worktree's own `HEAD` reflog. Every pull request of those branches is merged or closed.
    - A conversation with no pull request counts as done when `HEAD` and all its branches are in the default branch and it has been quiet for 24 hours.
    - Without `gh`, or when the lookup fails, one notice is raised and every conversation is judged by that same rule.
    - A sweep reads pull requests with one `gh pr list --state all` per repository. It finds `gh` by absolute path, since a resident's `PATH` may lack it. Each sweep records how it judged, `judgedBy: pull_requests` or `main_only`, and a missing or failing `gh` raises one notice per cause, not one per sweep.
  - **Every session is idle.** No process has its working directory in the worktree (the existing retire check). The core's routing state for the conversation has no running turn, no waiting delivery, and no answer still owed. The last turn ended 1 hour ago or more, read from `terminal.turn.observed` of the last 8 days; none means quieter than that.
    - No session of the conversation runs. The core counts a launch whose end is not recorded as running only while a live `application_serve` resident record exists, by process identity.
    - The owner is not reading the conversation. The session host sends the resident core the whole shown list in `conversations.shown` on each core link and each change: the conversations the ADE reports open, and those of a session with a viewer attached. It is empty 5 minutes after the session host starts or its last ADE disconnects, with none connected since. So the host resident leaves the sweep to a live `application_serve` and sweeps only while none runs. A resident core does not sweep before its first list, and the newest list replaces the last.
    - An answer still owed 7 days after its question, as by an agent that is gone, puts the conversation on the keep list as `answer_owed`.
    - A conversation whose lead ran `lervo workspace done` (`doneAt`) skips the hour.
    - A top-level conversation the owner started waits 7 days after its last turn instead of 1 hour.
  - **Its work is recoverable.** Every check below must pass. Each one covers something that leaves with the worktree's directory or its `.git/worktrees/<name>`:
    - The worktree has no change to a tracked file and no untracked file Git does not ignore.
    - `HEAD` and every branch of the conversation are in a remote-tracking ref, or in the default branch by the retire rule's patch check (`branchMerged`).
    - The worktree's own `HEAD` reflog reaches no commit that no branch or remote-tracking ref holds, such as work done on a detached `HEAD`.
    - No rebase, merge, cherry-pick, revert, or bisect is in progress.
    - The worktree has no ref under `refs/worktree/`.
    - The shared stash stays and is not checked.
    - Every file Git ignores is judged file by file, never by its top-level directory. A file can be rebuilt when one of its path's directories is `node_modules`, `target`, `dist`, `build`, `coverage`, or `.turbo`, when it lies under `src-tauri/gen` or `src-tauri/binaries`, when it is a `*.tsbuildinfo`, or when it lies under Lervo's own `.lervo/data`, `.lervo/run`, or `.lervo/state`, except the workstream below. `.claude/settings.local.json` counts only when its bytes equal the hook settings the core writes for that worktree's session, because the owner may have added their own permissions there (invariant 5). Any other ignored file, such as `.env` or a capture directory, can hold something nothing else holds.
  - **A worktree locked with `git worktree lock` is never swept** and is not listed: someone locked it on purpose.
- **What it removes.** A finished conversation is retired as `lervo workspace retire` retires it, without `discardChanges`, so it takes the same refusals. The `lervo/…` branch is deleted only when the default branch already holds it. Every other branch stays, and so does each repository's history.
  - **No race with a join.** Join and open serialize only on the launch records lock (`withPrivateFileLock`); no lock covers a conversation. Right before each removal, the sweep takes that lock, checks again that the conversation is idle and that no launch of it was prepared since its check began, and marks it `retiring` with what a restore needs: path, branch, `HEAD`, and the workstream copy's location. It then releases the lock, so a removal blocks no launch, and marks it `retired` once the worktree is gone. Both marks are the sweep's own, apart from the owner's `retiredAt`, so a mention never brings back what the owner removed, and a join or open finds them from the workspace ID alone. A failed check skips the conversation. The next sweep settles a `retiring` mark a dead sweep left: a worktree that is gone or half removed is removed fully and marked `retired`; a whole one loses the mark and is judged again.
    - A join or open that finds the conversation `retiring` waits, for at most 30 seconds, until the removal ends, so a restore never meets `git worktree remove` at the same path. A join or open whose wait runs out fails with `workspace_retiring` and goes no further; the next sweep settles the mark, and the turn can be sent again. One that finds it `retired` restores it from the mark first, then goes on. The restore checks out the recorded branch when it still exists, and otherwise the recorded `HEAD`, as after a merge deleted the `lervo/…` branch.
  - **The worktree's workstream survives.** Linked worktrees record into the project's store (today the registered checkout's `.lervo/data`, shared by its linked worktrees), which outlives the worktree. When it holds an artifact whose bytes hash to `.lervo/state/workstreams/current.json`'s hash, nothing is lost; otherwise the sweep copies the file into the cleanup record first.
  - **Each removal can be undone.** For every conversation it removed, the cleanup record keeps the workspace ID, title, branch, `HEAD` commit, path, and the workstream copy if it made one, for 30 days. `git worktree add <path> <branch>`, or `--detach <path> <HEAD>` when the branch is gone, brings the worktree back, and the copy goes back to its place. Entries leave by age only.
- **What it keeps and lists.** A conversation that meets the first two conditions but fails a recoverable check is never removed. It goes on the owner's list with its path, its title, its size, and the first check it failed: `uncommitted_changes`, `unpushed_commits`, `reflog_only_commits`, `operation_in_progress`, `worktree_refs`, `ignored_files`, or `answer_owed`.
- **Who runs it.** The sweep is one core function, `sweepFinishedConversations({ dryRun, limit, deadline, now, isShown, gh, workstreamCopies, onRemoved })`. It answers `{ removed: [{ workspaceId, title, bytes, path, branch, head, workstreamCopy }], kept: [{ workspaceId, path, reason }] }`. It holds no host lock and no state of its own. It takes the launch records lock itself, around each removal, as above.
  - A wrapper around the function owns the host lock, the report file, and attention. Every caller goes through the wrapper.
  - Two residents call the wrapper in process: the resident core (`application_serve`) and the host resident (`lervo knowledge worker --watch --host`, the `com.lervo.knowledge.host` launchd agent on macOS). The host resident calls it only as the active resident and only while no live `application_serve` runs; on Linux and WSL it rides the existing knowledge host unit (ADR-0694).
  - **When they call it.** No resident runs a periodic timer (ADR-0602). Each sweep answers `nextCheckAt`, the earliest time a waiting conversation finishes by time alone. When any conversation waits on pull-request state, `nextCheckAt` is at most the sweep's start plus 6 hours: a known deadline for outside state, not an idle timer. A resident sets one timer, for the later of `nextCheckAt` and its last sweep plus 30 minutes, so 30 minutes is a floor, not a period. A change to the launch records or a fetch wakes the resident whatever the timer says.
  - The residents can run different CLI versions, since a plist pins one, so the report records the `rulesVersion` of the sweep that wrote it, and a wrapper whose rules are older skips the sweep and records only that it skipped.
    - Neither resident starts `lervo workspace sweep` as a process: a plist pins one version's path, and launchd's `PATH` may lack `lervo`.
  - The sweep has its own kernel-held host lock, apart from the knowledge locks, which keeps sweeps apart; the launch records lock keeps a sweep apart from a join. The wrapper sweeps only when it takes the lock and the report's `lastRunAt` is at least 30 minutes old. It records `startedAt` when a sweep begins and `lastRunAt` when it ends, so a sweep that died midway shows.
  - Each host sweeps only its own worktrees.
  - One sweep removes at most 20 conversations and stops at a 5-minute deadline, so a backlog clears over several sweeps.
  - `lervo workspace sweep [--dry-run]` calls the same wrapper by hand. With `--dry-run` it lists what a sweep would remove and keep, changes nothing, and leaves `lastRunAt` as it was.
  - **Stopping a resting session.** The session host keeps an idle provider running after its turn, and only it may stop one. A conversation that would be removed but for a running session is `stoppable` (finished, recoverable, and quiet). The resident core sends the list to the session host, which outlives the ADE, as a `conversations.stoppable` message, as with `core.changed`. Before stopping each session, it checks again that no viewer is attached and that it is not working, starting, or needs-user, and records `session.stopped_for_sweep` (session and workspace IDs) in its diagnostics. It only stops; the recorded end wakes the resident, and a later sweep removes it. `finished.ts` goes.
- **Notice after the fact.** No sweep waits for the owner.
  - Each removal is reported as it happens: the sweep hands it to the wrapper (`onRemoved`), which records it under the report's lock before the next removal starts. A sweep that dies after a removal but before that record is still reported, because the next sweep, settling the `retiring` mark it left, reports that conversation as removed.
  - The wrapper keeps a host-local report, `conversation-cleanup.json`, beside `hosted-launches.json`. It holds `lastRunAt`, the removals of the last 30 days with what undoes each, and the current keep list, bounded to 256 entries. The workstream copies live beside it, one file per removal, and leave with their entries. Space freed is the size of each worktree measured just before it was removed.
  - `lervo application attention` shows `conversations_cleaned`, with the count, the bytes freed, and the titles, until the owner has seen it. It shows `conversations_unrecoverable` for each conversation on the keep list, with its path and reason. Both change the operating attention contract (`packages/application-contract`). Their titles and paths are host-local and never leave the host.
  - The ADE footer shows the removal as a transient line, "Lervo removed 12 finished conversations · 18 GB freed", by the owner rule's shape and order (`rule_53ad90c7`). The attention entry stays until the owner acknowledges it, as the attention contract defines, so a 3-second line is never the only notice. A footer line that stays would change the owner rule, which only the owner can.
  - The report holds titles, paths, branches, and sizes, never message text. No event carries it.

## Consequences

- The 68 worktrees whose `HEAD` is in `origin/main` (101.6 GB) go once their conversations are quiet, with no step from the owner.
- The 24 worktrees that hold only local commits are kept and listed. Some may be squash-merged; the owner decides.
- A removed conversation comes back from its cleanup record, not `lervo workspace restore`: a retire without `discardChanges` keeps no copy, and the sweep removes only worktrees with no changes.
- `lervo workspace done` cuts the wait.

## Verification

- Unit tests of the decision cover every condition and every check that keeps a conversation, including a pull request open from a branch the worktree checked out.
- An end-to-end test against a temporary repository with remote-tracking refs removes a finished worktree, copies its workstream only when the store lacks the artifact, and restores it from the record. It keeps a dirty worktree, local-only commits, commits only a detached `HEAD` reflog reaches, a rebase in progress, a `refs/worktree/` ref, an ignored `.env`, and `.claude/settings.local.json` that differs from the core's. It leaves a locked worktree alone.

- A join that prepares a launch during a sweep's check keeps the conversation. A join that meets `retiring` waits; one that meets `retired` brings the worktree back, from `HEAD` when the branch is gone. A resident core sweeps nothing before its first `conversations.shown` list. An ADE that reconnects within 5 minutes causes no empty list.
- A join between the `retiring` mark and the wrapper's report restores from the mark alone. A join whose wait runs out fails with `workspace_retiring`. The next sweep settles a stale `retiring` mark: `retired`, and reported as removed, when the worktree is gone or half removed (it finishes the removal), and cleared when the worktree is whole. A sweep that dies after one removal still has that removal reported.
- A wrapper whose `rulesVersion` is older than the report's skips the sweep. Without `gh` on the resident's path, the sweep records `judgedBy: main_only` and raises one notice.
- A finished conversation whose session rests is listed `stoppable`; the session host stops it, never while a viewer is attached, and records `session.stopped_for_sweep`.
- Before the first real sweep, the keep list of `lervo workspace sweep --dry-run` on the owner's Mac is posted for review.
- With the ADE closed 5 minutes, a sweep runs from the resident core, or the host resident when no `application_serve` runs, and shows in `lervo application attention`. With both residents running, one sweep runs in any 30 minutes, no resident wakes on a fixed period, and a conversation waiting on a pull request is judged again within 6 hours.
