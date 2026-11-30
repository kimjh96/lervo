# Hub and workers delivery

Status: `planned`
As of: 2026-11-30

This roadmap delivers [ADR-0688](../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md): one Hub per organization, workers on any environment, automatic placement per agent, a checkpoint at every turn end, and devices paired by QR. [The hosts contract](../../specifications/coordination/hosts.md) governs every increment. Mira's mockup v5 is the UI reference.

## Rules for every increment

- Each increment is its own pull request. Orin reviews it, and an increment that changes the CLI or the ADE carries reviewed release intent.
- Each new event type is read by the Hub and Node readers in a release before any writer selects its schema version (ADR-0332).
- An increment that changes a provider adapter passes the common adapter contract tests for Claude and Codex.
- An increment that changes a screen matches its mockup case, and Mira checks it.
- A Mac-only setup shows exactly today's screens after every increment (mockup case 1).

## Increments

| Increment                 | Contents                                                                                                                                                                                      | Done when                                                                                                                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| H1 Host registry          | The host registry with IDs, owner-given names, environments, roles, and the worker switch; readers for every event in [states and events](../../specifications/coordination/hosts/events.md). | A Mac-only host lists itself as Hub and worker under its owner-given name. Turning its worker off stops new placements there. Readers accept and reject the event fixtures in contract tests.                                  |
| H2 Pairing and keys       | Host keys, QR pairing for devices, code pairing for workers, readiness checks, and revocation.                                                                                                | A second Mac pairs by QR, and the WSL host pairs by code. Each failure code is covered by a test. A revoked device's next frame is refused. No pairing secret appears in any event or log.                                     |
| H3 Network paths          | Path selection in order, the Noise channel over each path, and the Lervo relay.                                                                                                               | One host reaches the Hub over Tailscale, one over the direct path to a cloud Hub, and one over the relay. A capture at the relay shows no plaintext frame.                                                                     |
| H4 The Hub as original    | Conversations, rooms, agents, claims, leases, and the host registry live on the Hub, with replicas on workers. Knowledge follows ADR-0687's store.                                            | Two devices open the same conversation with no handoff step (mockup case 6). With the Hub stopped, a running turn completes, a sent message waits, and both arrive after reconnect (case 8).                                   |
| H5 Checkpoints            | A checkpoint at every turn end, its upload and bounds, and the adapter's `sessionTransfer` for Claude and Codex.                                                                              | Every turn in a day of the owner's use ends with `checkpoint.recorded`. The branch, index, worktree, and stash are byte-identical before and after. Each adapter's contract test resumes a session on a second home directory. |
| H6 Placement              | The criteria, load bands, hysteresis, pins, waiting, and moves at turn boundaries.                                                                                                            | An agent moves from a `high` worker to a `light` one at a turn end and does not move back within 30 minutes. A failed move leaves one quiet line and no sidebar mark (case 14). A pinned agent waits (case 10).                |
| H7 Sleep and drops        | The sleep notice on macOS, cut-off checkpoints, heartbeats, resumption, and the placement epoch.                                                                                              | Closing the Mac moves its agents and leaves one line per agent (case 5). Unplugging a worker mid-turn resumes the turn elsewhere from its checkpoint (case 7). A worker that returns late gets a superseded result.            |
| H8 Moving the Hub         | The suggestion, the preview, the five steps, verification, and the handover record.                                                                                                           | The Hub moves from a Mac to a cloud host and back with matching manifest digests. A failure injected at each of steps 1 to 3 leaves the old Hub unchanged (cases 11 and 12).                                                   |
| H9 Phone PWA              | Viewing, sending, answering cards, and Web Push notifications.                                                                                                                                | On the owner's iPhone, the PWA streams a turn, sends a message, answers a card, and shows a notification whose push payload is encrypted.                                                                                      |
| H10 Hosts sheet and marks | The Hosts sheet, the agent's mark and popover, and every conversation line of the hosts contract.                                                                                             | Mira confirms mockup cases 1 to 12 and 14 against the shipped screens in light and dark modes.                                                                                                                                 |

H1 comes first. H2 and H3 come before any remote worker. H4 depends on ADR-0687's Hub writer. H5 comes before H6 and H7. H9 and H10 follow the core increments whose behavior they show.

## Fleet checks

ADR-0688 is complete when every check passes on the owner's Mac, the always-on WSL host, and one cloud worker:

1. A day of daily use with agents on all three workers. Every move happens at a turn boundary, and no turn is lost.
2. The Mac sleeps with agents working. Each agent continues on another worker, and the Mac shows no working agent when it wakes.
3. A worker is cut off from the network mid-turn. The turn resumes elsewhere from its last checkpoint, and the late result is superseded, never applied.
4. The Hub is stopped for 10 minutes. Running turns complete, messages and rules wait, and all of them arrive after reconnect.
5. The phone views, sends, answers a card, and receives a notification over each of the three paths.
6. No event, log, or relay capture holds an owner-given name, an address, a branch name, a path, or file content.

## Out of scope

Members, a second person on the Hub, and the Members tab (mockup case 13) come later.
