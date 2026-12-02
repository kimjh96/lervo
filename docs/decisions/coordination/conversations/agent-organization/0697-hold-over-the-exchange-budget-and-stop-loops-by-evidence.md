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
- **Depth resets on four triggers:** the owner's turn, an event wake (ADR-0696) other than one for a comment or an agent's own promise, a decider's resume, and a recorded commit, push, or merge by the agent that speaks. A product owner's turn does not reset it, because the product owner is an agent and sits inside loops.

## Amendment of 2026-12-02: what counts as a loop

### Why

CLI 0.80.0 shipped the first rule on 2026-12-02. From 07:52:01Z to 08:27:31Z it stopped two conversations 20 times, while a release ran. It had three faults:

- It counted messages, so one turn that answered three agents counted three times.
- It counted the whole conversation, so two pairs that never wrote to each other made one streak, and four agents that answered once or twice each made a loop.
- It accepted commits, pushes, merges, tags, commitments, and named plan items only. Raising a host's record format, reviewing a pull request, and reporting what a check showed counted as nothing.

[ADR-0664](0664-keep-a-working-conversation-working.md) already decided that the backstops catch loops, not teamwork. The first rule contradicted it. This amendment restores it.

### The rule

- **A turn counts, not a message.** A turn that reaches several agents counts once.
- **A turn counts only when it did nothing new.** Lervo's core decodes each tool call a turn makes. The provider's adapter reads the whole command and says which of three kinds a successful call is:
  - **A change:** an edit to a file in the agent's own worktree; a forge write, such as opening, reviewing, or commenting on a pull request; or one of the Lervo commands that change state: `upgrade --apply`, `host upgrade --apply`, `repository hold`, `repository release`, and `plan add`, `start`, `move`, `done`, `cancel`, and `supersede`.
  - **A new look:** any other call, unless the agent made the same call within the last 30 minutes.
  - **Nothing:** a failed call, a call the agent repeats, a call that still runs, bookkeeping such as a workstream update, and talk such as `workspace send` and `workspace start`.
- **A commit, push, or merge counts by its record, never by its command.** A `git push` with nothing to push succeeds too. Lervo reads the new commit in the worktree's HEAD reflog, the branch that moved, or the merge, as it did before.
- **What each kind does:**
  - A turn with a change does not count, and every earlier counted turn that its agent spoke or received stops counting. A change made while a turn still runs does the same.
  - A turn with only new looks does not count, at most twice for one agent in 30 minutes. A change by that agent starts this again.
  - Every other turn counts: an acknowledgement, a repeated question, a status nobody looked up.
- **One target gives credit once in 30 minutes.** A second comment on the same pull request is no change until then, or until a commit, push, or merge is recorded. Every `plan add` is one target, and so is every commitment an agent records.
- **A group is agents that write back and forth.** Only agents with at least 2 counted turns are in it, and the group is found again without the others. Two agents are in one group when messages of counted turns lead from each to the other, directly or through others.
- **A loop** is a group with at least 6 counted turns in the last 30 minutes, at least 3 of them by one agent.
- **The depth of 24 stays, and only finished work resets it.** A chain starts again at a recorded commit, push, or merge by the agent that speaks, besides the owner's turn, an event wake, and a decider's resume. A wake for a comment or for an agent's own promise keeps the chain's depth and its count, since agents make both by talking. A stop by depth holds only the agents of its chain's group.

Who decides a stopped loop, how it resumes, and how its messages are held do not change. Nothing waits for the owner, and nothing is dropped.

### Why reviews and comments are safe to count

The first rule left them out because agents that loop can also post. They count here as calls that the agent's own turn made and that succeeded, never because a message says so. One pull request gives an agent credit once in 30 minutes, so two agents that comment on one pull request every turn still stop, at any pace up to one turn every 240 seconds.

### The alternatives, and how a busy-looking agent passes each

| Alternative                               | How a loop passes it                                                                   | Decision                                                                             |
| ----------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| A streak for each group                   | It keeps drawing in new agents, so no group grows                                      | Used. Alone it does not prevent the stop at 07:52:01Z                                |
| Counting what a turn changed or looked up | It comments slower than once in 30 minutes, finds a new target, or makes an empty edit | Used, with one credit for each target, two looks for each agent, and the depth of 24 |
| Comparing what messages say               | It says the same thing in other words                                                  | Not used. In the loop of 00:11Z each message had its own wording                     |

A loop that finds a new target every turn, and whose turns are started by the agents' own background work, passes every bound but the window of 48 in 10 minutes. So does a loop slower than one turn in 5 minutes that never reaches a depth of 24.

### What Lervo cannot tell

- A command that Lervo does not know, such as a host's own script, is a new look and never a change. A stopped loop's summary says how many calls Lervo could not judge.
- A session whose provider does not say what its tool calls did is "not seen", never "did nothing". Its turns count only by the recorded evidence, and the summary names the session.
- After a restart, the calls of a turn that still runs are read back from its transcript. When they cannot be read, the summary says so. The streak starts again, as before.

### State and privacy

No event or stored state is new. The core keeps, in memory alone, each call's kind, its target, a digest of its command, and its time. It keeps no command text.

### What the records show

The replay tests hold the turns of all 20 stops, without message text. Each turn was judged by what it ran, and the end of each message was read.

- **Not loops: the exchange before each stop, taken by itself.** In each, at most 4 turns did nothing new. Some of those only acknowledged, most of them after 08:20Z.
- **The stop at 08:21:48Z.** One agent spoke three times and nobody answered, because its orders changed three times. That was confusing, and it was not a loop.
- **Mixed: 08:09:19Z to 08:11:26Z.** Read together, two agents wrote to each other in 6 turns that changed nothing new, and the simulation of this rule stops them at 08:11:26Z. They only talked about the stops themselves. Some of the turns acknowledged, and others decided something or asked for help, so this stop is arguable.

One conversation's turns from 02:00Z on 2026-12-01 to 08:28Z on 2026-12-02 were run through a simulation of each variant. It read commands by pattern, and it took a commit, push, or merge command for its record, so the counts are estimates. It did not judge every remaining stop. "The loop of 00:11Z" is three agents that told each other from 00:11:42Z to 00:13:26Z on 2026-12-02 that nothing was left to do.

| Variant of this rule                                                 | Stops | After 07:39Z | Stops the loop of 00:11Z |
| -------------------------------------------------------------------- | ----- | ------------ | ------------------------ |
| Every turn without a change counts; agents with one turn join groups | 37    | 6            | Yes                      |
| Every turn without a change counts                                   | 21    | 3            | Yes                      |
| **This rule: two new looks are excused**                             | 8     | 1            | Yes                      |
| Every new look is excused                                            | 2     | 0            | No                       |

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
