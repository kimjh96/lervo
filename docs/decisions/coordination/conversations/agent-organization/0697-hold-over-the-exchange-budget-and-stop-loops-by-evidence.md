# ADR-0697: Hold over the exchange budget, and stop loops by evidence

Status: `superseded` by [ADR-0700](../../work-records/0700-call-agents-only-when-work-changes.md) (an agent starts only when a record changes)
Decision date: 2026-12-02
Amends: [ADR-0454](0454-open-multi-responder-rooms-and-natural-staffing.md) (the exchange budget and depth), [ADR-0664](0664-keep-a-working-conversation-working.md) (the backstops), [ADR-0641](0641-let-agents-mention-each-other-in-core-rooms-and-keep-their-own-context.md) (what happens at the exchange bound), [Lervo ADE rooms](../../../../specifications/execution/product-surfaces/ade-rooms.md) "Bounds"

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
  - Held deliveries share one store, and one bound, with a busy session's waited turns (#734), each with its reason. A recipient keeps 64 in full and the host 128. Past either, the oldest merge into a count of senders and messages, never dropped and never sent early, and the batch tells the recipient to ask for them again. This applies to every reason.
  - A recipient receives everything due as one batch, newest first, each message marked with how long it was held. This is the path that #734's batch of waited messages takes.
- **A loop is judged per conversation, by evidence.**
  - A loop is 6 consecutive agent-to-agent deliveries in a conversation (`LOOP_STREAK`) that no evidence of progress follows. A chain deeper than 24 also counts as a loop.
  - Evidence is any of the following. A review or a comment alone is not evidence.
    - A commit the agent's worktree made (from its HEAD reflog, so merges pulled from main never count) or a push.
    - A pull request merged or a tag published by the agent.
    - A commitment the agent recorded or kept.
    - A change to a plan item the messages named.
  - Progress turns are Lervo's routing and do not count. Neither do deliveries from an agent that the evidence shows working.
- **A stopped loop holds only its own agents.** Each loop is kept apart, with its own agents, decision, and held deliveries. A second loop never replaces the first, and the evidence is checked for every turn that could close a streak, counting each agent the turn reaches, while another loop stands too.
  - Other agents, other conversations, the owner's turns, and Lervo's own turns, such as event wakes, keep flowing.
  - The product owner and the lead get one turn. It names every agent of the loop, what they are stuck on (pull requests, plan items, files), and their last turns, and asks for a decision in that turn.
  - With a product owner hired, only it resumes the loop, even from inside it. Without one, the lead resumes it, from inside the loop too when no one else can, because a loop guard never waits on the owner (AGENTS.md invariant 10).
  - The decider writes a line of its own, `lervo: resume exchange`, and mentions who continues. The owner's turn resumes every loop of the conversation.
  - With no product owner hired, the loop is Lervo debt, and a lead that resumes its own loop is recorded as Lervo debt for a day, so the missing independent decision stays visible.
- **Depth resets on exactly three triggers:** the owner's turn, an event wake (ADR-0696), and a decider's resume. A product owner's turn does not reset it, because the product owner is an agent and sits inside loops.

## State, events, privacy, and failure meaning

- **State:** a held delivery's `heldFor` gains its reason, a digest of the sender's message, and the sender, its role, and its session. Pending deliveries gain `wake`. The routing state gains `counted` and `stopped`. Each holds identifiers, names, counts, digests, and times, never text.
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
- A loop whose messages show work is not stopped, while an acknowledgement cycle is stopped after 6 deliveries.
- Release still rides the next decoder answer of any session. A host with no decoder traffic releases nothing until a session writes, as with recovered deliveries.
