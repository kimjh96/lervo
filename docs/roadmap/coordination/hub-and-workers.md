# Hub and workers delivery

Status: `dropped`
As of: 2026-12-03

[ADR-0694](../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) superseded ADR-0688 and retired the Hub and workers, so none of this is delivered. The page is kept as history; a future Hub starts from a new decision and a new roadmap.

This roadmap delivers [ADR-0688](../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md): one Hub per organization, workers on any environment, automatic placement per agent, a checkpoint at every turn end, and devices paired by QR. [The hosts contract](../../specifications/coordination/hosts.md) governs every increment. Mira's mockup v7 is the UI reference.

## Rules for every increment

- Each increment is its own pull request. Orin reviews it, and an increment that changes the CLI or the ADE carries reviewed release intent.
- Each new event type is read by the Hub and Node readers in a release before any writer selects its schema version (ADR-0332).
- An increment that changes a provider adapter passes the common adapter contract tests for Claude and Codex.
- An increment that changes a screen matches its mockup case, and Mira checks it.
- A Mac-only setup shows exactly today's screens after every increment (mockup case 1).

## Increments

### H1 Host registry

- **Contents:** The host registry with IDs, owner-given names, environments, roles, and the worker switch; readers for every event in [states and events](../../specifications/coordination/hosts/events.md).
- **Done when:** A Mac-only host lists itself as Hub and worker under its owner-given name. Turning its worker off stops new placements there. Readers accept and reject the event fixtures in contract tests.

### H2 Pairing and keys

- **Contents:** Host keys, QR pairing for devices, code pairing for workers, readiness checks, and revocation.
- **Done when:** A second Mac pairs by QR, and the WSL host pairs by code. Each failure code is covered by a test. A revoked device's next frame is refused. No pairing secret appears in any event or log.

### H3 Network paths

- **Contents:** Path selection in order, the Noise channel over each path, and the Lervo relay.
- **Done when:** One host reaches the Hub over Tailscale, one over the direct path to a cloud Hub, and one over the relay. A capture at the relay shows no plaintext frame.

### H4 The Hub as original

- **Contents:** Conversations, rooms, agents, claims, leases, and the host registry live on the Hub, with replicas on workers. Knowledge follows ADR-0687's store.
- **Done when:** Two devices open the same conversation with no handoff step (mockup case 6). With the Hub stopped, a running turn completes, a sent message waits, and both arrive after reconnect (case 8).

### H5 Checkpoints

- **Contents:** A checkpoint at every turn end, built with plumbing in the `git stash` layout and restored with `git stash apply --index`; its report, upload, and bounds; and the adapter's `sessionTransfer` for Claude and Codex.
- **Done when:** Every turn in a day of the owner's use ends with `checkpoint.recorded`. The branch, index, worktree, and stash list are byte-identical before and after, and a restored checkpoint reproduces staged, unstaged, and untracked changes on a second worker. Each adapter's contract test resumes a session on a second home directory.

### H6 Placement

- **Contents:** The criteria, load bands, hysteresis, the placement record and its four modes, keeping and returning to automatic, waiting, and moves at turn boundaries.
- **Done when:** An agent moves from a `high` worker to a `light` one at a turn end and does not move back within 30 minutes. A failed move leaves one quiet line and no sidebar mark (case 14). A kept agent moves at its turn end, waits while its worker is off, and returns to automatic from its last checkpoint, each mode change recorded with `placement.mode.changed` (cases 10 and 15).

### H7 Sleep and drops

- **Contents:** The worker lease and effect refusal at every enforcement point, session epochs, the native power helper under launchd with the sleep budget, dark-wake handling, heartbeats, resumption with the remote-branch fetch and the effects already made, and the Hub-restart grace.
- **Done when:** Closing the Mac moves its agents and leaves one line per agent (case 5), and a dark wake takes no turn. With a worker's network cut mid-turn for 5 minutes, that worker's `git push` and `gh pr create` are refused after 90 seconds, the turn resumes elsewhere after 120 seconds, and the remote branch receives each push once (case 7). A session still on its old worker keeps its checkpoints accepted while another session of the same agent moves.

### H8 Moving the Hub

- **Contents:** The suggestion, the preview, the five steps, verification, and the handover record.
- **Done when:** The Hub moves from a Mac to a cloud host and back with matching manifest digests. A failure injected at each of steps 1 to 3 leaves the old Hub unchanged (cases 11 and 12).

### H9 Phone PWA

- **Contents:** Viewing, sending, answering cards, and Web Push notifications from Lervo's static app origin; home-screen installation and persistent storage; re-pairing a phone that lost its key; and the Hub's refusal of what a `phone` key may not do.
- **Done when:** On the owner's iPhone, the PWA streams a turn, sends a message, answers a card, and shows a notification whose push payload is encrypted, over each path with one key. A `phone` key's request to pair, pin, or move the Hub is refused with `key_kind_forbidden`. No origin or relay log holds a pairing secret.

### H10 Hosts sheet and marks

- **Contents:** The Hosts sheet, the agent's mark and popover, and every conversation line of the hosts contract.
- **Done when:** Mira confirms mockup cases 1 to 12, 14, and 15 and the common rule "Several agents" against the shipped screens in light and dark modes.

### H11 Hub recovery (follow-up)

- **Contents:** An organization recovery key created with the first Hub, which can sign a handover when the old Hub is lost, and an encrypted standby copy of the Hub's stores on a paired host.
- **Done when:** With the Hub's disk erased, a new Hub takes over from the standby copy through a recovery-key handover, every host reconnects without pairing again, and the manifest digest matches the standby copy's.

### H12 Session shims

- **Contents:** `lervo-session-shim` per session, as each provider process's parent, in its own systemd scope or process group; `lervo-session-broker` as a LaunchAgent and a `systemd --user` unit with `KillMode=process`; attaching with writer generations; [session replay](../../specifications/coordination/hosts/session-replay.md); the input journal and the input check before resuming; resuming in place; the `user_linger` and `provider_model` readiness checks; and the [session events](../../specifications/coordination/hosts/session-events.md).
- **Done when:**
  - Restarting and upgrading the session host, the resident core, and the broker while Claude Code and Codex agents are mid-turn on the Mac and on WSL stops no agent.
  - Each turn's output is recorded once, including when a session host dies between handing a frame to the decoder and writing its cursor, and when the core restarts.
  - Killing a provider process ends its tool processes and resumes the session in place with its session ID. An input written during the cut-off turn is not sent twice.
  - Killing a shim ends only its own session.
  - The session host protocol's update offer no longer says that working agents stop: its expanded text is "Working agents keep working."
  - Each item the provider table marks inferred, whether launchd leaves a shim alone on every job stop, which provider items carry their own IDs, whether the hosted Claude stream and its transcript share each item's `uuid`, whether a resumed session prints earlier items again, whether each provider's tool runner starts tools detached, and whether `cgroup.kill` is available on the Linux workers are run and recorded as confirmed or replaced.
  - A mention, answer, card, or notification is applied once by its receiver when its frame is received twice, the core restarts mid-turn, or the dispatcher crashes between sending and marking an entry sent, and a turn longer than 8 MiB survives a session host restart without a gap.

## Order

H12 needs no Hub and comes first, because it ends agent stops at every session host restart today. H1 follows. H2 and H3 come before any remote worker. H4 depends on ADR-0687's Hub writer. H5 comes before H6 and H7. H9 and H10 follow the core increments whose behavior they show.

H11 is a bounded follow-up that ADR-0688 needs before a cloud or WSL Hub holds the only copy of conversations. H4 does not make a Hub the only copy of conversations, rooms, or agents until H11 is done.

## Fleet checks

ADR-0688 is complete when every check passes on the owner's Mac, the always-on WSL host, and one cloud worker:

1. A day of daily use with agents on all three workers. Every move happens at a turn boundary, and no turn is lost.
2. The Mac sleeps with agents working. Each agent continues on another worker, and the Mac shows no working agent when it wakes.
3. A worker is cut off from the network mid-turn for 5 minutes. Its external effects are refused after 90 seconds, the turn resumes elsewhere from its last checkpoint, no push or comment happens twice, and the late result is superseded, never applied.
4. The Hub is stopped for 10 minutes. Running turns complete, messages and rules wait, and all of them arrive after reconnect.
5. The phone views, sends, answers a card, and receives a notification over each of the three paths.
6. The session host restarts and upgrades during a day of use, and no agent stops.
7. No event, log, or relay capture holds an owner-given name, an address, a branch name, a path, or file content.

## Out of scope

Members, a second person on the Hub, and the Members tab (mockup case 13) come later.
