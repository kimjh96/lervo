# ADR-0688: Run one Hub per organization and place each agent on a worker

Status: `superseded`
Decision date: 2026-11-30

Superseded by [ADR-0694](0694-retire-the-hub-and-work-on-one-mac.md). The Hub and workers are retired; a future Hub starts from a new decision.

Amends: [ADR-0638](../../foundation/0638-keep-lervo-local-first-and-open-to-the-cloud.md) (what a Hub holds; the node role becomes the worker role), [the session-host protocol](../../../specifications/execution/product-surfaces/ade-session-host-protocol.md) (replacing a session host no longer ends its sessions)
Applies: [ADR-0687](https://github.com/kimjh96/lervo/pull/808) (proposed; the Lervo store, its single writer, and behavior while the Hub is unreachable), [ADR-0679](../../execution/orchestration/0679-hold-only-uncommitted-changes-and-narrow-the-lease-at-a-turns-end.md) (leases at a turn's end), [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (cross-check, reversible effect, notice)
UI reference: Mira's hosts mockup v7 (15 cases and the common rules; v6 holds the same content), kept outside the repository at `~/.lervo/mockups/ade-hosts/`, with v5 under `v5/`

## Context

At decision time, every machine the owner uses is a node, and the always-on WSL host also runs the Hub (ADR-0638). A conversation's agents work where it started, and earlier mockups drew moving work as a per-conversation host choice. Restarting or upgrading the session host also ends every agent under it.

The owner wants the opposite: work goes to wherever it can run, and the owner does not choose. On 2026-11-30 the owner approved one Hub per organization, workers on any environment, and automatic placement per agent. The owner delegated the remaining details to Yuna, the product owner, who decided them the same day. This ADR records those decisions and fills in the contracts.

Terms:

- **Hub:** the one place that holds an organization's canonical conversations, rooms, agents, knowledge, rules, claims, leases, and checkpoints.
- **Worker:** a host where agents work. It runs provider sessions, hooks, the context server, and tests.
- **Device:** a window onto the Hub's conversations: the ADE on a Mac or PC, or a phone.

## Decision

### One Hub per organization

1. An organization has exactly one Hub, on a host that is always on.
2. A Mac-only setup keeps the Mac as the Hub. The Hub role there is the host's local store and needs no network service, credential, or other host, so invariant 1 holds: a host without a remote Hub is its own Hub.
3. The ADE suggests moving the Hub when the first remote worker or the first other device is added while a host that sleeps is the Hub. The suggestion sits in the Hosts sheet with "Preview the move" and "Not now". It never appears in the sidebar.
4. Moving the Hub is rare and goes through a preview. The old Hub stays the Hub until the step that makes the new host the Hub, and a failure before that step changes nothing. [The hosts contract](../../../specifications/coordination/hosts.md#moving-the-hub) defines the steps.
5. The owner's fleet keeps its Hub on the always-on WSL host (`tgt_always_on_lervo_host`). This ADR changes what the Hub holds, not where it runs.

The Hub role never runs agents, though one host may hold both roles, as a Mac-only setup does.

### Workers

1. An organization has zero or more workers. A worker runs on this Mac, another Mac, Linux, WSL, or a cloud machine.
2. Any combination is valid. A Mac that is the Hub may attach only a cloud worker, or only a WSL worker, and may turn off its own worker.
3. A worker can take an agent only when it is ready for that agent's project: the repository checkout, the provider login, Git push access, and the tools the agent's role needs. Lervo checks each on the worker and never copies a login from another host.
4. "Worker" names the host role. The repository node runtime and its commands keep their names.

### Names

Every host and device goes by the name the owner gives it, everywhere: the Hosts sheet, the agent's mark, popovers, conversation lines, notifications, and the CLI. No label replaces or follows the name to mark the host the owner is using. The environment (`macOS`, `Linux`, `Linux (WSL)`, `Cloud`, `iPhone`, and so on) shows only as an info line under the name.

### Placement is per agent and automatic

1. Lervo chooses a worker for each agent. The conversation has no host, and nothing offers a list of workers to pick from. Conversation-level host switching is removed from the design.
2. Placement is re-evaluated at each turn boundary of the agent, and when a worker's state changes. An agent moves only between turns, after its checkpoint is saved. A move never interrupts a running turn.
3. The criteria apply in this order: the worker can work; it has what the agent's role needs; the agent stays where it is; load; cost (the owner's own hosts before cloud). Going over budget is reported, never blocked.
4. Moves for load or cost use hysteresis, so an agent does not move back and forth. A failed criterion 1 or 2 moves the agent at its next turn boundary. [The hosts contract](../../../specifications/coordination/hosts.md#placement) gives the thresholds.
5. A manual pin is the exception. "Keep <agent> on a device" in the agent's detail pins the agent to one worker, and Lervo never moves a pinned agent elsewhere. The move to that worker happens at the next turn boundary. When that worker is off, the agent waits and says why. "Return to automatic" removes the pin.
6. Every placement decision leaves a placement record: the host, the reason, and whether it is automatic or pinned. Its modes are `automatic`, `pinned`, `pinned_waiting` (the pinned host is off), and `returning_to_automatic`, defined in [the hosts contract](../../../specifications/coordination/hosts.md#the-placement-record-and-its-modes) and recorded by `placement.mode.changed`.
7. An agent's placement applies to each of its sessions at that session's next turn boundary, so an agent in several conversations can briefly work on two workers. Each session has its own epoch, which increases only when that session moves.

### Checkpoints

1. Every turn ends with a checkpoint: the agent's branch with its uncommitted work, plus the provider session record. Any ready worker can continue the agent from it.
2. Creating a checkpoint never changes the agent's branch, index, worktree, or the Git stash list. Uncommitted work is stored under a Lervo-owned ref as three commits in the layout `git stash` uses (index, untracked files, worktree). Lervo builds them with plumbing from temporary index files.
3. Claims and leases belong to the agent, not to the host. A move keeps the lease that ADR-0679 narrowed at the turn's end and updates its host.
4. Before a Mac sleeps, Lervo moves its agents elsewhere. It holds idle sleep while a turn runs. At a lid close, a running turn gets 15 seconds; then Lervo saves a cut-off checkpoint, and another worker resumes the turn. A dark wake never takes a turn.
5. A turn cut off by a sudden drop resumes on another worker from the last checkpoint. The conversation says that what the agent did after that checkpoint runs again.
6. A worker lease fences a worker that loses the Hub. The lease lasts 90 seconds from the last renewal. After it expires, Lervo's hooks refuse that worker's external effects: pushes, pull request changes and merges, tags, releases, comments, and messages. The Hub resumes the turn elsewhere only 120 seconds after the last renewal. A turn can therefore run twice only as local computation.
7. The resumed turn starts from the remote branch as it is. Lervo tells the agent about commits pushed after the checkpoint and does not merge them, and it passes on the external effects the Hub observed since the checkpoint as already done.
8. A returning worker's late result is kept as a superseded checkpoint, never applied.

[Checkpoints and continuity](../../../specifications/coordination/hosts/checkpoints-and-continuity.md) defines checkpoints, the worker lease, session epochs, sleep, drops, and resumption.

### Agent processes outlive the session host

1. Each session's provider process runs under its own small shim, which is its parent and holds its pipes or terminal, outside any service's control group. A per-worker broker only starts and lists shims. Restarting or upgrading the session host, the ADE, the resident core, or the broker leaves agents running.
2. A new session host resumes after the last frame the core committed, whose number and decoder state the core stores with its records; only a core more than the buffer behind loses frames. Effects leave through an outbox written with each new record, and the shim writes each input once ([session replay](../../../specifications/coordination/hosts/session-replay.md)).
3. Only a process that really ended starts again, with the provider's resume option: in place, or on another worker from its checkpoint. Resume by ID is confirmed for Claude Code and `codex exec`.
4. A new writer needs a higher core-issued generation, and every input the ended incarnation may have received is checked against the session record before resuming.

[Session processes](../../../specifications/coordination/hosts/session-processes.md) defines the shim and broker, inputs, provider support, and failures.

### Devices

1. Each device registers by scanning a QR code in the Hosts sheet. The device creates its own key, and its private key never leaves it. No password exists. The code works once and expires in 5 minutes, and its secret travels in the URL fragment, which no server receives. A worker pairs the same way, with the code typed from `lervo worker pair`.
2. Disconnecting a device revokes only that device's key, at once.
3. Network paths are tried in this order: Tailscale, when both ends are on one tailnet; otherwise a direct TLS connection when the Hub is in the cloud; otherwise the Lervo relay. Every path carries the same end-to-end encrypted channel between the device key and the Hub key, so the relay sees only ciphertext.
4. The phone is a PWA for viewing conversations, sending messages, answering cards, and notifications. Its code always loads from Lervo's static app origin, and the path is chosen only at the transport, so one origin holds the phone's key on every path. The PWA must be installed on the home screen.
5. Every device opens the same conversations from the Hub. Changing devices needs no handoff step.
6. The Hub enforces what each kind of key may do. A `phone` key cannot change hosts, pair, pin, move the Hub, or open a terminal, whatever its code asks.

[Devices and network paths](../../../specifications/coordination/hosts/devices-and-paths.md) defines pairing, keys, paths, and the PWA.

### What the owner sees

- An agent that works somewhere other than the host the owner is using shows a small mark beside its name on the speaker line, which opens a popover that says where and why. The agent's detail shows its worker and the reason line (mockup case 15).
- A move leaves one quiet line. **A failed move** leaves one quiet line and nothing in the sidebar, with no needs-you mark; the agent continues where it was, and the fix shows only on the worker's row in the Hosts sheet.
- An agent that no worker can take waits. One line names what is missing, and the conversation row gets the existing needs-you dot.
- A cut-off turn shows as one line in the attention color, and its resumption as one quiet line.

[What the owner sees](../../../specifications/coordination/hosts/what-the-owner-sees.md) maps every mockup case and restates the rule for several agents.

### Hub unreachable

This follows ADR-0687 and applies to turns that reach a worker through the Hub. A session the owner opens directly on a host runs as before this decision (invariant 1).

1. A turn already running completes on its worker. After its worker lease expires, its external effects are refused and can run after reconnect. Its checkpoint is kept on the worker and uploaded after reconnect.
2. No new turn starts on that worker, because new messages reach it only through the Hub.
3. Knowledge on that host is read-only. A rule the owner states there is held as a provisional version on that host. It is recorded at the Hub, and delivered to every other worker, after reconnect.
4. Messages the owner sends from a device are kept on the device and delivered after reconnect.
5. The window shows what it last saw, without a working indicator, and the sidebar shows its only note. After reconnect, the conversation gets one line, and the note clears.

### Members

A second person and the Members tab come later and are out of scope. Mockup case 13 only reserves their place.

### States and events

[The hosts events contract](../../../specifications/coordination/hosts/events.md) and [session events](../../../specifications/coordination/hosts/session-events.md) define each new state and event with its name, required fields, privacy handling, and failure meaning. Events carry IDs, hashes, counts, enumerated values, and times, never names, addresses, paths, or content. They take the next event schema version after ADR-0687's, with readers first (ADR-0332).

## Limits

- macOS lets an app hold idle sleep, but a lid close or a chosen Sleep waits only about 30 seconds for an acknowledgment. A long turn running at that moment is cut off and resumes elsewhere. It does not finish on the Mac.
- The worker lease keeps external effects to one worker only where Lervo has an enforcement point. A Codex `gh pr merge`, `git push --no-verify`, a checkout whose `core.hooksPath` Lervo does not own, and an unclassified shell command or MCP tool can still act twice. Effect records carry `effectsObservation`. The lease is the agent user's own file: it prevents mistakes, not a hostile agent.
- An external effect made between the last checkpoint and a drop, and not observed by the Hub, can run again in the resumed turn.
- Files Git ignores, such as `.env.local`, do not travel with a checkpoint. After a move, a turn uses the new worker's own copies and can behave differently.
- When the Hub's disk is lost, nothing restores it. Every host pairs again with a new Hub, and what lived only on the Hub is lost; worker replicas, event chains, and repositories remain. Hub recovery is the bounded follow-up H11.
- A Mac that is the Hub stops every remote worker while it sleeps, and the Hosts sheet says so.
- A provider without a portable session record resumes in a new session with the conversation from the Hub, without its own earlier context.
- A browser cannot check the code it runs. Whoever controls the code Lervo's static app origin serves can silently act as every paired phone, because a non-extractable key stops copying, not use. A paired phone trusts Lervo as a hosted service on every path ([the phone's trust limit](../../../specifications/coordination/hosts/devices-and-paths.md#the-phones-trust-limit)).
- A shim crash ends its one session, which resumes in place from its last checkpoint. Resuming the terminal modes of both providers is inferred, not yet run.

## Consequences

- A conversation no longer belongs to a machine. Devices are views, and agents spread across workers by themselves.
- Every turn end does more work: a checkpoint and its upload. [Checkpoints and continuity](../../../specifications/coordination/hosts/checkpoints-and-continuity.md#bounds) bounds its size and time.
- The Hub becomes the original for conversations, rooms, agents, claims, leases, and checkpoints. This amends ADR-0638's rule that a Hub never becomes the only original of what a node writes. Each worker keeps a replica of what it needs and its own event chain.
- A Mac-only owner sees nothing new: mockup case 1 is the screen that existed at decision time.
- When the Lervo relay is unavailable, a device off the tailnet cannot reach a Hub outside the cloud, and the ADE shows a notice.

## Verification

[The Hub and worker roadmap](../../../roadmap/coordination/hub-and-workers.md) holds the increments and their completion criteria. The decision is complete when its fleet checks pass on the owner's Mac, the WSL host, and one cloud worker, and Mira confirms that mockup cases 1 to 12, 14, and 15 and the common rule "Several agents" match the shipped screens.
