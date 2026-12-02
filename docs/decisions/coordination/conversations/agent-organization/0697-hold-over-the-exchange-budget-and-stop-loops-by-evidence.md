# ADR-0697: Hold over the exchange budget, and stop loops by evidence

Status: `accepted`
Decision date: 2026-12-02
Amends: [ADR-0454](0454-open-multi-responder-rooms-and-natural-staffing.md) (the exchange budget and depth), [ADR-0664](0664-keep-a-working-conversation-working.md) (the backstops), [Lervo ADE rooms](../../../../specifications/execution/product-surfaces/ade-rooms.md) "Bounds"

## Context

On 2026-12-02 three agents of the product conversation acknowledged one another in turn, Yuna to Noel to Orin and back to Yuna, until the room reached ADR-0664's bounds: 48 agent-to-agent deliveries in 10 minutes, or a depth of 24. The core then set a pause that only the owner's turn cleared. The defect had three parts:

- **The pause latched.** It stayed after the 10-minute window slid.
- **Mentions sent while paused were dropped.** Routing returned nothing for them. They were neither queued nor owed, which owner rule `rule_71ba2fb3` forbids.
- **Depth reset only on the owner's turn.** A conversation the owner does not speak in reaches 24 and pauses for good.

AGENTS.md invariant 10 says that budgets and loop guards are backstops, not admission gates, and the ADE rooms specification says open work never waits on the owner.

## Decision

- **A sliding window, not a latch.** A delivery that fits the window of 48 in 10 minutes goes out. One that does not is held, and goes out once the window slides, without anyone speaking.
- **Held, never dropped.**
  - A held delivery stays in the routing state with its depth, its recorded mention, and its owed answer, so it outlives a restart. Its text is read back from the sender's transcript by a digest of the message alone, as the waited turns' contract defines.
  - Held deliveries share one store, and one bound, with a busy session's waited turns (#734), each with its reason. A recipient keeps 64 in full and the host 128; past either, the oldest merge into a count of senders and messages, never dropped and never sent early, and the batch tells the recipient to ask for them again. This applies to every reason.
  - A recipient receives everything due as one batch, newest first, each message marked with how long it was held. This is the path that #734's batch of waited messages takes.
- **A loop is judged per group of agents, by what their turns did.** The [amendment of 2026-12-02](#amendment-of-2026-12-02-what-counts-as-a-loop) below replaces this ADR's first rule, which counted 6 consecutive deliveries in the whole conversation. A chain deeper than 24 also counts as a loop.
- **A stopped loop holds only its own agents.** Each loop is kept apart, with its own agents, decision, and held deliveries; a second loop never replaces the first, and the evidence is checked for every turn that could close a streak, counting each agent the turn reaches, while another loop stands too.
  - Other agents, other conversations, the owner's turns, and Lervo's own turns, such as event wakes, keep flowing.
  - The product owner and the lead get one turn. It names every agent of the loop, what they are stuck on (pull requests, plan items, files), and their last turns, and asks for a decision in that turn.
  - With a product owner hired, only it resumes the loop, even from inside it. Without one, the lead resumes it, from inside the loop too when no one else can, because a loop guard never waits on the owner (AGENTS.md invariant 10). The decider writes a line of its own, `lervo: resume exchange`, and mentions who continues. The owner's turn resumes every loop of the conversation.
  - With no product owner hired, the loop is Lervo debt, and a lead that resumes its own loop is recorded as Lervo debt for a day, so the missing independent decision stays visible.
- **Depth resets on exactly three triggers:** the owner's turn, an event wake (ADR-0696), and a decider's resume. A product owner's turn does not reset it, because the product owner is an agent and sits inside loops.

## Amendment of 2026-12-02: what counts as a loop

### Why

CLI 0.80.0 shipped the first rule on 2026-12-02. From 07:52:01Z to 08:27:31Z it stopped two conversations 20 times, most of them in the middle of a release. It had three faults:

- It counted messages, so one turn that answered three agents counted three times.
- It counted the whole conversation, so two pairs that never wrote to each other made one streak, and four agents that answered once or twice each made a loop.
- It accepted commits, pushes, merges, tags, commitments, and named plan items only. Raising a host's record format, reviewing a pull request, and reporting what a check showed counted as nothing.

[ADR-0664](0664-keep-a-working-conversation-working.md) already decided that the backstops catch loops, not teamwork. The first rule contradicted it. This amendment restores it.

### The rule

- **A turn counts, not a message.** A turn that reaches several agents counts once.
- **A group is agents that write back and forth.** Two agents are in one group when messages of counted turns lead from each to the other, directly or through others. A message that nothing comes back from joins no group.
- **A turn counts only when it did nothing new.** The turns Lervo's core decodes already show each tool call the turn made. The provider's adapter says which of three kinds a successful call is, from the whole command:
  - **A change:** an edit to a file in the agent's own worktree; a commit, push, or merge; a forge write, such as a pull request, review, or comment; or a Lervo command that changes state. A workstream update, a knowledge acknowledgement, and a session's other bookkeeping are none.
  - **A new look:** any other call, unless the agent made the same call within the last hour.
  - **Nothing:** bookkeeping, a failed call, or a call the agent repeats.
- **What each kind does:**
  - A turn with a change does not count, and every earlier counted turn that its agent spoke or received stops counting. A change made while a turn still runs does the same.
  - A turn with only new looks does not count. It takes nothing out.
  - Every other turn counts: an acknowledgement, a repeated question, a status nobody looked up.
- **One target gives credit once in 10 minutes.** A second comment on the same pull request, or the same Lervo command on the same item, is no change until 10 minutes pass, or until the agent commits, pushes, or merges.
- **A loop** is a group with at least 6 counted turns, in which one agent spoke at least 3 of them. Several agents that answer once or twice each are not a loop.
- **The earlier evidence stays.** A commit, push, merge, tag, commitment, or named plan item that Lervo finds in its records still takes turns out as it did.
- **The depth of 24 stays, and no evidence resets it.** It resets on the owner's turn, an event wake, or a decider's resume only.

Counted turns have no time limit, so a slow loop stops as a fast one does. Who decides a stopped loop, how it resumes, and how its messages are held do not change. Nothing waits for the owner, and nothing is dropped.

### Why reviews and comments are safe to count

The first rule left them out because agents that loop can also post. They count here as calls that the agent's own turn made and that succeeded, never because a message says so. One pull request gives an agent credit once in 10 minutes, so two agents that comment on one pull request every turn still stop. The depth of 24 stops a chain that finds new targets.

### The alternatives, and how a busy-looking agent passes each

| Alternative                               | How a loop passes it                                                                                                  | Decision                                                         |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| A streak for each group                   | It keeps drawing in new agents, so no group grows                                                                     | Used. Alone it does not prevent the stop at 07:52:01Z            |
| Counting what a turn changed or looked up | It comments slower than once in 10 minutes, finds a new target, makes an empty edit, or runs a new command every turn | Used, with one credit for each target and the depth of 24        |
| Comparing what messages say               | It says the same thing in other words                                                                                 | Not used. In the loop of 00:11Z each message had its own wording |

A turn started by the agent's own background work begins at depth 0. A loop that looks busy and starts each turn that way passes both bounds, and only the window of 48 in 10 minutes slows it.

### What Lervo cannot tell

- A command that Lervo does not know, such as a host's own script, is a new look and never a change.
- A session whose provider does not show its tool calls has none that Lervo sees, so its turns count. Its commits, pushes, and other recorded evidence still take turns out, and the loop's summary names what was not seen.
- What the core follows of a turn stays in its memory, as the streak does. A restart starts both again.

### State and privacy

No event or stored state is new. The core keeps, in memory alone, each call's kind, its target, a digest of its command, and its time. It keeps no command text.

### What the records show

The replay tests hold the turns of all 20 stops, without message text. No stop has more than 4 turns that count, so no group in any of them reaches 6. Some turns in the last stops only acknowledged, and those count.

Between 02:00Z on 2026-12-01 and 08:28Z on 2026-12-02, one conversation's recorded turns were run through a simulation of each rule. It read commands by pattern, so the counts are estimates. "The loop of 00:11Z" is three agents that told each other from 00:11:42Z to 00:13:26Z on 2026-12-02 that nothing was left to do.

| Rule                                       | Stops | After 07:39Z | Stops the loop of 00:11Z |
| ------------------------------------------ | ----- | ------------ | ------------------------ |
| Groups; every turn without a change counts | 25    | 1            | Yes                      |
| The same, and one agent spoke 3 times      | 22    | 1            | Yes                      |
| This rule: new looks do not count either   | 2     | 0            | Yes                      |
| This rule, but two agents spoke 3 times    | 1     | 0            | No                       |

## State, events, privacy, and failure meaning

- **State:** a held delivery's `heldFor` gains its reason, a digest of the sender's message, and the sender, its role, and its session; pending deliveries gain `wake`. The routing state gains `counted` and `stopped`. Each holds identifiers, names, counts, digests, and times, never text.
- **Events:**
  - `room.exchange.held` and `room.exchange.released` are new at event schema 21. They carry IDs, counts, enumerated reasons, and times.
  - `room.exchange.paused` keeps its schema-15 payload and now means that a loop was detected.
- **Privacy:** message text stays in the providers' transcripts.
- **Failure meaning:**
  - A held message that cannot be read back after a restart becomes Lervo's line in its place, naming the sender and the time, and its mention closes as `room.mention.failed` with `held_text_unreadable`, at schema 21.
  - An evidence source that cannot be read counts as no evidence, and the loop's summary names it.
  - A routing state that cannot be written shows a room line. The held messages wait in memory and are lost only if the process ends first.

## Consequences

- Nothing an agent says to another agent is dropped at a bound.
- A long working stretch without the owner continues. Every 24 hops, or at a loop, the product owner decides in one turn.
- A group whose turns show work is not stopped, while an acknowledgement cycle is stopped once 6 turns did nothing new.
- Release still rides the next decoder answer of any session. A host with no decoder traffic releases nothing until a session writes, as with recovered deliveries.
