# Checkpoints and continuity

Status: `proposed`
As of: 2026-11-30

This page belongs to [the hosts contract](../hosts.md) for [ADR-0688](../../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md). It defines what a checkpoint holds, how a worker that loses the Hub is fenced, and how a turn continues after sleep or a drop.

## Checkpoints

### Contents

A checkpoint has:

- The branch name and its `HEAD` commit.
- The uncommitted work, as three commits under `refs/lervo/checkpoints/<agentId>/<sessionId>`, in the layout `git stash` uses:
  - `i`: the index.
  - `u`: the untracked files that `git ls-files --others --exclude-standard` lists.
  - `w`: the tracked worktree, with parents `HEAD`, `i`, and `u`.
- The provider session record, exported by the provider adapter.
- The lease generation and revision at the turn's end.

Lervo builds the three commits with plumbing, never with `git stash create`, which cannot include untracked files. Each tree comes from `git write-tree` with `GIT_INDEX_FILE` set to a temporary index under `$GIT_DIR`, never in the worktree, where Git would list it as untracked:

- `i`: a copy of the real index.
- `u`: an empty index, after `git add` of the untracked paths.
- `w`: a copy of the real index, after `git add -u`.

Each commit comes from `git commit-tree`. The real index, the worktree, the branch, and the stash list never change.

The receiving worker checks out the branch at `HEAD` and runs `git stash apply --index <w>`. That command accepts any commit in this layout and adds nothing to the stash list.

The Hub stores a checkpoint as a Git bundle from the merge base with the default branch, plus the session record, in its content-addressed store, owner-only.

### Provider session records

Each adapter declares `sessionTransfer`:

- `native`: the adapter can export the provider's session record and import it on another host under the same workspace path.
- `none`: the agent resumes in a new provider session that receives the conversation from the Hub.

Core never reads a provider's session format. The common adapter contract tests export, import, and resume on a second home directory.

### Bounds

- A checkpoint is created within 30 seconds of the turn's end.
- Its bundle and session record together are at most 256 MiB. A larger checkpoint records `checkpoint_too_large`; the session stays and cannot move until a later checkpoint fits.
- The worker reports the checkpoint to the Hub as soon as it is recorded, then uploads it. Upload does not delay the next turn on the same worker.
- A session can move only after its latest checkpoint is on the Hub.
- The Hub keeps the latest two checkpoints of each session, and keeps cut-off and superseded checkpoints for 14 days. It deletes a session's checkpoints 14 days after the session ends.

### Privacy

A checkpoint can hold anything the agent left uncommitted, including a secret in a file Git does not ignore. It is encrypted at rest on the Hub and readable only by the organization's hosts. It is sent only over the encrypted channel and is never written into an event, a log, or the repository.

## The worker lease

The worker lease fences a worker that loses the Hub, so an external effect happens on at most one worker.

- **Renewal.** The worker's node runtime, a user service separate from the resident core and the session host, renews the lease with each heartbeat, every 10 seconds. Each grant lasts 90 seconds. A restart of the node runtime must finish within 60 seconds, so it never outlasts a grant; restarting the resident core or the session host does not touch the lease.
- **Reading the lease.** The node runtime writes each grant's expiry, on the clock below, to an owner-only lease file by writing a temporary file and renaming it. The effect hooks read that file directly, without the resident core. A missing, unreadable, or expired lease refuses the effect. The file belongs to the same user as the agent, so an agent could rewrite it: the lease prevents mistakes, and it is not a security boundary against the agent.
- **Measuring time.** The worker measures the lease from the moment it sent the request that was granted. It uses a clock that keeps counting while the host sleeps: `CLOCK_BOOTTIME` on Linux and `mach_continuous_time` on macOS. After a suspend, a WSL virtual machine pause, or a clock jump, the worker treats its lease as expired until the next grant.
- **When the lease expires:**
  - Lervo's hooks refuse every external effect at its enforcement point: `git push`; creating, editing, merging, or commenting on a pull request; tags and releases; issue and review comments; and messages that leave the worker. The refusal says that the worker cannot reach the Hub and that the effect can run after reconnect.
  - The running turn keeps going and completes on the worker, as ADR-0688 and ADR-0687 decide. Local commits are allowed. Its checkpoint stays on the worker.
  - No new turn starts, because placed turns reach a worker only through the Hub.
- **Resuming elsewhere.** The Hub resumes a session on another worker only after 120 seconds past its last grant: the 90-second lease plus 30 seconds for clock-rate difference and requests in flight. The worker becomes `dropped` at the same moment.
- **Hub restarts.** After a Hub restart, every worker has 120 seconds to reconnect before the Hub declares any drop. A Hub outage alone never moves work.

A turn can therefore run twice only as local computation. ADR-0687's knowledge gate allows an action when the Hub is unreachable, while the worker lease refuses external effects; both run, and the refusal wins. The lease is a fence, not an admission gate: it refuses and never holds, nothing waits on the owner, and it clears on reconnect. Effects through paths without an enforcement point are listed under ADR-0688's Limits. Binding Lervo's Git credential helper and `GH_TOKEN` to the lease, which would also fence Codex, is a follow-up.

## Session epochs

Each pair of `agentId` and `sessionId` has a `sessionEpoch`, an integer that increases when that session moves or resumes on another worker. An agent's `placementRevision` changes when Lervo decides a new placement, and it leaves every session's epoch unchanged. The Hub accepts a checkpoint, a lease change, or a message for a session only with that session's current epoch.

## Sleep

### A Mac worker when the Hub is elsewhere

- While an agent on the Mac is in a turn, Lervo holds idle sleep with a power assertion.
- A native power helper receives the sleep notice. The worker daemon runs it under launchd, so it works when the ADE is closed.
- At the notice, the Mac becomes `asleep` for placement. Each session between turns is placed elsewhere at once.
- macOS waits about 30 seconds for the acknowledgment. A running turn uses that time in this order:

| From | To   | What Lervo does                                                                                   |
| ---- | ---- | ------------------------------------------------------------------------------------------------- |
| 0 s  | 15 s | The turn may end; its turn-end checkpoint is saved and reported.                                  |
| 15 s | 18 s | Lervo stops the provider process: SIGTERM, then SIGKILL at 18 seconds.                            |
| 18 s | 23 s | Lervo saves a `sleep_cutoff` checkpoint locally. One that is not done by 23 seconds is abandoned. |
| 23 s | 27 s | Lervo uploads what fits.                                                                          |
| 27 s |      | Lervo acknowledges with `IOAllowPowerChange`, and the Mac sleeps.                                 |

A cut-off checkpoint that did not reach the Hub stays on the Mac, and the turn resumes elsewhere from the last checkpoint the Hub has. When the Mac wakes, the unsent checkpoint uploads as superseded.

Only a full wake, with the display capability, returns the Mac to `connected`. During a dark wake, such as Power Nap or a wake for network access, the heartbeat carries `darkWake: true`. The Mac stays `asleep` and takes no turn.

### A Mac that is the Hub

- The Mac holds idle sleep while any worker of the organization runs a turn, not only its own.
- On a lid close or a chosen Sleep, no agent moves, because no other worker can reach the Hub. Turns on the Mac pause with it.
- Remote workers' leases expire. Their turns complete locally with external effects refused.
- When the Mac wakes, the Hub-restart grace applies. Workers reconnect, checkpoints upload, and refused effects run in later turns.
- Nobody watches the screen while the lid closes. Lervo therefore writes one line, when the Mac goes to sleep, into each conversation whose agent works remotely, and the owner reads it on opening the Mac: what happened while it slept, such as "노트북 Mac slept from 23:10 to 07:42", and the way to move the Hub.

## Drops and resumption

A worker without a heartbeat for 30 seconds is `unreachable`. It is `dropped` 120 seconds after its last grant.

For each session that was in a turn on a dropped worker, the turn is marked `cut_off`. A ready worker resumes it from the last checkpoint on the Hub, in three steps:

1. **Remote commits.** The worker fetches the remote branch. Commits after the checkpoint's `HEAD` came from the cut-off part of the turn. Lervo does not merge them. It records their count in `placement.turn.resumed` and tells the agent they exist.
2. **Effects already made.** The Hub has the cut-off turn's streamed tool calls since the checkpoint. It gives the resumed turn the external effects among them as already done, with their observation level.
3. **The line.** The conversation says that what the agent did after the checkpoint runs again.

A session that was between turns moves at once when the Hub has its latest checkpoint. When the worker reported a turn-end checkpoint that never uploaded, the session waits with `checkpoint_on_unreachable_worker` for up to 30 minutes. Then it continues from the earlier checkpoint on the Hub. The agent is told which turn's work is missing, and the conversation gets one quiet line. When the late checkpoint arrives, it is kept as superseded and offered to the agent.

A worker that returns with a stale epoch handles each such session the same way:

1. It stops the session's provider process.
2. It uploads the session's result as a superseded checkpoint, which is never applied.
3. It keeps the worktree under `refs/lervo/backup/<agentId>/<sessionId>/<epoch>`.

When the superseded turn made an observed external effect, the conversation gets one quiet line that names it.

## Observing effects

Every record of a turn's external effects carries `effectsObservation`:

- `complete`: every tool call of the turn passed Lervo's hooks, and each was classified.
- `partial`: a tool call could not be classified, such as a shell command with network access or an MCP tool Lervo does not know, or a hook observation is missing.
- `unmanaged`: the session has no hook observation (AGENTS.md invariant 6).

An empty effect list means that no effect was observed at that level. It never means that no effect happened.

## The unreachable Hub

A host treats the Hub as unreachable when its last Hub heartbeat is older than 30 seconds, as ADR-0687 counts it. These rules apply only to turns that reach a worker through the Hub. A session the owner opens directly on that host runs as it does today (invariant 1). So does every project whose Hub is that host.

- A running turn completes, under the worker lease's rules for external effects. Its checkpoint stays on the worker and uploads after reconnect with its epoch.
- No new placed turn starts on that worker.
- Knowledge is read-only. A new owner rule becomes a provisional version on that host (ADR-0687). It is recorded at the Hub, and delivered to every other worker, after reconnect.
- A device keeps the messages the owner sends and delivers them in order after reconnect.
- The window shows what it last saw, without a working indicator, and the sidebar shows one note. After reconnect, the conversation gets one line, and the note clears. Worker states in the Hosts sheet are as of their last-seen time.
