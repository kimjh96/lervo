# ADR-0688: Run one Hub per organization and place each agent on a worker

Status: `proposed`
Decision date: 2026-11-30
Amends: [ADR-0638](../../foundation/0638-keep-lervo-local-first-and-open-to-the-cloud.md) (what a Hub holds, and the node role, which becomes the worker role)
Applies: [ADR-0687](https://github.com/kimjh96/lervo/pull/808) (proposed; the Lervo store, its single writer, and behavior while the Hub is unreachable), [ADR-0679](../../execution/orchestration/0679-hold-only-uncommitted-changes-and-narrow-the-lease-at-a-turns-end.md) (leases at a turn's end), [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (cross-check, reversible effect, notice)
UI reference: Mira's hosts mockup v5 (14 cases), kept outside the repository at `~/.lervo/mockups/ade-hosts/`

## Context

Today every machine the owner uses is a node, and the always-on WSL host also runs the Hub (ADR-0638). A conversation and its agents work on the machine where the conversation started. Moving work to another machine means moving the conversation, and earlier mockups (v1 to v4) drew that as a per-conversation host choice.

The owner wants the opposite: work goes to wherever it can run, and the owner does not choose. On 2026-11-30 the owner approved one Hub per organization, workers on any environment, and automatic placement per agent. The owner delegated the remaining details to Yuna, the product owner, who decided them the same day. This ADR records those decisions and fills in the contracts.

Three terms are used throughout:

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

The Hub role never runs agents. A host may hold the Hub role and a worker role at once, as a Mac-only setup does.

### Workers

1. An organization has zero or more workers. A worker runs on this Mac, another Mac, Linux, WSL, or a cloud machine.
2. Any combination is valid. A Mac that is the Hub may attach only a cloud worker, or only a WSL worker, and may turn off its own worker.
3. A worker can take an agent only when it is ready for that agent's project: the repository checkout, the provider login, Git push access, and the tools the agent's role needs. Lervo checks each on the worker and never copies a login from another host.
4. The repository node runtime keeps running on each worker. "Worker" is the product term for the host role; the runtime and its commands keep their names.

### Names

Every host and device goes by the name the owner gives it, everywhere: the Hosts sheet, the agent's mark, popovers, conversation lines, notifications, and the CLI. No label replaces or follows the name to mark the host the owner is using. The environment (`macOS`, `Linux`, `Linux (WSL)`, `Cloud`, `iPhone`, and so on) shows only as an info line under the name.

### Placement is per agent and automatic

1. Lervo chooses a worker for each agent. The conversation has no host, and nothing offers a list of workers to pick from. Conversation-level host switching is removed from the design.
2. Placement is re-evaluated at each turn boundary of the agent, and when a worker's state changes. An agent moves only between turns, after its checkpoint is saved. A move never interrupts a running turn.
3. The criteria apply in this order: the worker can work; it has what the agent's role needs; the agent stays where it is; load; cost (the owner's own hosts before cloud). Going over budget is reported, never blocked.
4. Moves for load or cost use hysteresis, so an agent does not move back and forth. A failed criterion 1 or 2 moves the agent at its next turn boundary. [The hosts contract](../../../specifications/coordination/hosts.md#placement) gives the thresholds.
5. A manual pin is the exception. "Keep <agent> on a device" pins the agent to one worker, and Lervo never moves a pinned agent. When that worker is offline, the agent waits and says so. "Let Lervo place <agent>" removes the pin.
6. An agent's placement applies to each of its sessions at that session's next turn boundary, so an agent in several conversations can briefly work on two workers.

### Checkpoints

1. Every turn ends with a checkpoint. A checkpoint is the agent's branch with its uncommitted work, plus the provider session record. Any ready worker can continue the agent from it.
2. Creating a checkpoint never changes the agent's branch, index, worktree, or the Git stash. Uncommitted work is stored as commits under a Lervo-owned ref, as `git stash create` builds them.
3. Claims and leases belong to the agent, not to the host. A move keeps the lease that ADR-0679 narrowed at the turn's end and updates its host.
4. Before a Mac sleeps, Lervo moves its agents elsewhere. When a turn is running, Lervo holds sleep for as long as macOS allows. If the turn cannot finish in that time, Lervo saves a cut-off checkpoint, and another worker resumes the turn from it.
5. A turn cut off by a sudden drop resumes on another worker from the last checkpoint. The conversation says that what the agent did after that checkpoint runs again.
6. A placement epoch fences a dropped worker that comes back. Its late result is kept as a superseded checkpoint, never applied. Lervo never force-pushes, so a second push of the same branch fails instead of overwriting.

### Devices

1. Each device registers by scanning a QR code in the Hosts sheet. The device creates its own key, and its private key never leaves it. No password exists. The code works once and expires in 5 minutes. A worker pairs the same way, with the code typed from `lervo worker pair`.
2. Disconnecting a device revokes only that device's key, at once.
3. Network paths are tried in this order: Tailscale, when both ends are on one tailnet; otherwise a direct TLS connection when the Hub is in the cloud; otherwise the Lervo relay. Every path carries the same end-to-end encrypted channel between the device key and the Hub key, so the relay sees only ciphertext.
4. The phone is a PWA for viewing conversations, sending messages, answering cards, and notifications.
5. Every device opens the same conversations from the Hub. Changing devices needs no handoff step.

[Devices and network paths](../../../specifications/coordination/hosts/devices-and-paths.md) defines pairing, keys, paths, and the PWA.

### What the owner sees

- An agent that works somewhere other than the host the owner is using shows a small mark beside its name on the speaker line: the environment icon and the worker's name. The mark opens a popover that says where and why. An agent on the owner's own host shows nothing.
- A move leaves one quiet line in the conversation.
- **A failed move** leaves one quiet line in the conversation and nothing in the sidebar, with no needs-you mark. The agent stays where it was and continues from its checkpoint. What to fix shows only on that worker's row in the Hosts sheet.
- An agent that no worker can take waits. The conversation gets one line that names what is missing and says Lervo starts the agent when a worker is ready. The conversation row gets the existing needs-you dot, because only the owner can fix it. Other agents keep working.
- A cut-off turn shows as one line in the attention color, and its resumption as one quiet line.

### Hub unreachable

This follows ADR-0687. When a host cannot reach the Hub:

1. A turn already running completes on its worker. Its checkpoint is kept on the worker and uploaded after reconnect.
2. No new turn starts on that worker, because new messages reach it only through the Hub.
3. Knowledge on that host is read-only. A rule the owner states there is held as a provisional version on that host. It is recorded at the Hub, and delivered to every other worker, after reconnect.
4. Messages the owner sends from a device are kept on the device and delivered after reconnect.
5. The window shows what it last saw, without a working indicator. A note at the bottom of the sidebar says the Hub is unreachable. This is the only case that puts a note in the sidebar. After reconnect, the conversation gets one line, and the note clears.

### Members

A second person and the Members tab come later and are out of scope. Mockup case 13 only reserves their place.

### States and events

[The hosts events contract](../../../specifications/coordination/hosts/events.md) defines each new state and event with its name, required fields, privacy handling, and failure meaning. Events carry IDs, hashes, counts, enumerated reasons, and times. Owner-given names, addresses, branch names, paths, file contents, and session record contents never enter an event. The new event types take the next event schema version after ADR-0687's events, and readers ship before writers select it, as ADR-0332 requires.

## Limits

- macOS lets an app hold idle sleep, but a lid close or a chosen Sleep waits only for a short acknowledgment window. A long turn running at that moment is cut off and resumes elsewhere. It does not finish on the Mac.
- When a worker loses the Hub and the Hub declares it dropped, the agent can run the same turn twice: once to completion on the old worker, once resumed elsewhere. The epoch fence keeps only one result, but an effect the old worker already made, such as a pushed commit or a sent message, stays made. The superseded line names it.
- A Mac that is the Hub stops every remote worker while it sleeps. The ADE says so in the Hosts sheet, and in a conversation whose agent works remotely when the Mac is about to sleep.
- A provider without a portable session record resumes in a new provider session that receives the conversation from the Hub. The agent loses the provider's own context of that session.
- A browser cannot check the code it runs before it runs it. Over the relay, the PWA loads from Lervo's static origin and is only as trustworthy as that origin. The pairing QR pins the Hub key, so neither the relay nor that origin can read traffic without serving altered code.

## Consequences

- A conversation no longer belongs to a machine. Devices are views, and agents spread across workers by themselves.
- Every turn end does more work: a checkpoint and its upload. [The hosts contract](../../../specifications/coordination/hosts.md#checkpoints) bounds its size and time.
- The Hub becomes the original for conversations, rooms, agents, claims, leases, and checkpoints. This amends ADR-0638's rule that a Hub never becomes the only original of what a node writes. Each worker keeps a replica of what it needs and its own event chain.
- A Mac-only owner sees nothing new: mockup case 1 is today's screen.
- A Lervo relay is a service Lervo runs. When it is unavailable, a device off the tailnet cannot reach a Hub that is not in the cloud. The ADE reports it as a notice.

## Verification

[The Hub and worker roadmap](../../../roadmap/coordination/hub-and-workers.md) holds the increments and their completion criteria. The decision is complete when its fleet checks pass on the owner's Mac, the WSL host, and one cloud worker, and Mira confirms that mockup cases 1 to 12 and 14 match the shipped screens.
