# Hosts: Hub, workers, and placement

Status: `proposed`
As of: 2026-11-30

This contract carries out [ADR-0688](../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md). Nothing in it is built yet.

- This page: roles, the host registry, readiness, placement, moving the Hub, and what the owner sees.
- [Checkpoints and continuity](hosts/checkpoints-and-continuity.md): checkpoints, the worker lease, session epochs, sleep, drops, resumption, and the unreachable Hub.
- [Devices and network paths](hosts/devices-and-paths.md): pairing, keys, the path order, the relay, and the phone PWA.
- [States and events](hosts/events.md): every new state and event with its fields, privacy, and failure meaning.

## Roles and the host registry

A host holds one or more roles: `hub`, `worker`, and `device`. An organization has exactly one `hub`.

The Hub keeps the host registry, owner-only. Each entry has:

- `hostId`: a random ID created at pairing. It never derives from a hostname or address.
- `name`: the name the owner gave the host. It is shown everywhere and never enters an event.
- `environment`: `macos`, `linux`, `wsl`, `cloud`, `windows`, `ios`, or `android`. The interface shows it as an info line: `macOS`, `Linux`, `Linux (WSL)`, `Cloud`, and so on.
- `roles`, and for a worker `workerEnabled`. The owner turns a host's own worker off and on in the Hosts sheet.
- `keyFingerprint`: the SHA-256 fingerprint of the host's public key.
- Address hints for the network paths. They stay in the registry and never enter an event.

A host with no remote Hub holds the `hub` role itself, in its local store. Nothing on that host's local path needs a network service, a credential, or another host.

## Readiness

A worker is ready for a project when each requirement is `ready` there:

| Requirement      | Checked by                                                                      |
| ---------------- | ------------------------------------------------------------------------------- |
| `checkout`       | The project's repository is checked out and its identity hash matches.          |
| `provider_login` | Each provider the project's agents use reports a signed-in CLI on that worker.  |
| `git_push`       | A dry-run push to the project's remote succeeds without prompting.              |
| `tool:<name>`    | Role requirements, such as `tool:screen` for captures. Only roles that need it. |

Lervo checks each requirement on the worker, at attach, at each placement evaluation older than 10 minutes, and after a failed move. It never copies a login, a key, or a token from another host. A missing requirement is a credentials notice (AGENTS.md invariant 10): the Hosts sheet names it on the worker's row, and every stage that does not need it continues.

Readiness does not cover files Git ignores, such as `.env.local`, caches, build output, or local databases. Checkpoints do not carry them, so each worker uses its own, and a turn can behave differently after a move.

## Placement

### When Lervo evaluates

Lervo evaluates an agent's placement at each turn end of any of its sessions, and when a worker changes state: it connects, sleeps, wakes, drops, loses or gains a requirement, or the owner turns it off or on. An evaluation may decide a move. The move happens only at a turn boundary, after the checkpoint reaches the Hub ([checkpoints and continuity](hosts/checkpoints-and-continuity.md)).

### Criteria, in order

1. **The worker can work.** It is `connected`, awake, enabled, and ready for the agent's project.
2. **The role's requirements.** Every `tool:<name>` the agent's role needs.
3. **Stay where it is.** The agent's worktree and session are on its current worker.
4. **Load.** The worker's load band, `light`, `moderate`, or `high`.
5. **Cost.** The owner's own hosts before cloud workers. A worker that would pass the organization's budget is still chosen when it is the only one that passes 1 and 2; the overrun is reported, never blocked.

Load bands come from the worker's heartbeat. A worker is `high` when its 5-minute load average is at least 0.9 times its logical cores, its available memory is under 10%, or its running turns reach its turn limit (default 4). It is `moderate` at a load average of at least 0.6 times its cores or available memory under 25%. Otherwise it is `light`.

### Hysteresis

- A failed criterion 1 or 2 moves the agent at its next turn boundary.
- A move for load needs the current worker `high` at two evaluations at least 5 minutes apart, and a candidate that is `light` at the moment of the move.
- A move for cost, back from a cloud worker to the owner's own host, needs that host ready and `light` at two evaluations at least 10 minutes apart.
- After a move for load or cost, the agent makes no other move for load or cost for 30 minutes.
- After a failed move, Lervo does not try the same agent and target again for 30 minutes.

### Pins

The owner pins an agent with "Keep <agent> on a device" in the agent's popover and removes the pin with "Let Lervo place <agent>". A pinned agent never moves. When its worker is not connected, the agent waits with `pinned_worker_offline`, and the conversation says so once.

### Waiting

An agent waits when no worker passes criteria 1 and 2. The conversation gets one line that names what is missing and says Lervo starts the agent when a worker is ready. The conversation row gets the existing needs-you dot. Lervo evaluates again on every worker change and starts the agent as soon as one passes.

### Sessions

Placement is decided for the agent and has a `placementRevision`. Each of the agent's sessions follows it at its own next turn boundary, and only then does that session's epoch increase ([session epochs](hosts/checkpoints-and-continuity.md#session-epochs)). A session that has not moved yet keeps its epoch, so its checkpoints stay current. The agent's mark in a conversation shows where the session of that conversation works.

## Moving the Hub

The owner starts a move from the suggestion or from the Hub row. The preview lists what changes and changes nothing until the owner presses "Move the Hub".

| Step | What happens                                                                                                                                                                                                                                                        |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | The old Hub pauses new changes and keeps renewing worker leases. Hosts hold their writes as while the Hub is unreachable. The move waits up to 20 minutes for every running turn to end and its checkpoint to arrive; after that it fails with `turn_wait_timeout`. |
| 2    | The old Hub copies conversations, rooms, agents, knowledge, rules, claims, leases, checkpoints, and the host registry to the new Hub.                                                                                                                               |
| 3    | Both compute a manifest digest of every store. The step passes only when the digests match.                                                                                                                                                                         |
| 4    | The old Hub signs a handover record that names the new Hub's key. The new Hub becomes the Hub, and the old Hub becomes a worker and a view.                                                                                                                         |
| 5    | Workers and devices accept the new Hub only with the signed handover record and reconnect by themselves. Held writes go to the new Hub.                                                                                                                             |

The old Hub stays the Hub until step 4. A failure or a cancel before step 4 discards the copy, and nothing changes. A host that misses step 5 gets the handover record from either Hub when it next connects. The old Hub keeps its copy, read-only, for 7 days, so a move back is a second move with nothing lost. When the move ends, each conversation gets one quiet line.

## What the owner sees, by mockup case

| Case                              | Conversation                                           | Sidebar              | Hosts sheet                                 |
| --------------------------------- | ------------------------------------------------------ | -------------------- | ------------------------------------------- |
| 1 Mac only                        | Nothing new                                            | Nothing new          | The Mac as Hub and worker                   |
| 2, 4, 6 Agents on several workers | A mark beside a remote agent's name; popover says why  | Nothing              | Each worker's agents and load               |
| 3 Mac Hub about to sleep          | One warning line with the way to move the Hub          | Nothing              | The same warning and suggestion             |
| 5 Mac closed                      | One line per moved agent                               | Nothing              | No agent on the Mac                         |
| 7 Worker dropped                  | Attention line for the cut-off turn; quiet resume line | Nothing              | The worker in attention color               |
| 8 Hub unreachable                 | Last-seen state; one line after reconnect              | One note, until back | Hub in attention color; last-seen states    |
| 9 No worker can take an agent     | One line naming what is missing                        | Needs-you dot        | The missing requirement on the worker's row |
| 10 Pinned to an offline worker    | Lock mark, one line, popover reason                    | Nothing              | The agent waits there, kept by the owner    |
| 11 First remote worker            | Nothing new                                            | Nothing              | Attach form, then the Hub move suggestion   |
| 12 Hub move                       | One quiet line after                                   | Nothing              | Preview, progress, verification             |
| 14 Move and failed move           | One quiet line each                                    | Nothing              | A failed move's fix on the worker's row     |

Case 13, Members, is a placeholder and is not built.
