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
- **Depth resets on four triggers:** the owner's turn, an event wake (ADR-0696) that talk did not make, a decider's resume, and finished work, as the amendment says. A product owner's turn does not reset it, because the product owner is an agent and sits inside loops.

## Amendment of 2026-12-02: what counts as a loop

### Why

CLI 0.80.0 shipped the first rule on 2026-12-02. From 07:52:01Z to 08:27:31Z it stopped two conversations 20 times, while a release ran. It had four faults:

- It counted messages, so one turn that answered three agents counted three times.
- It counted the whole conversation, so two pairs that never wrote to each other made one streak, and four agents that answered once or twice each made a loop.
- It accepted commits, pushes, merges, tags, commitments, and named plan items only. Raising a host's record format, reviewing a pull request, and reporting what a check showed counted as nothing.
- It looked only for work after a message. An agent commits first and reports next, so a commit at 08:40:00Z did not count for the message of 08:41:41Z, and the conversation stopped again at 08:46:04Z. The stop at 09:05:18Z had the same cause: three commits came before the reports on them.

[ADR-0664](0664-keep-a-working-conversation-working.md) already decided that the backstops catch loops, not teamwork. The first rule contradicted it. This amendment restores it.

### The rule

- **A turn counts, not a message.** A turn that reaches several agents counts once.
- **What a turn did.** Lervo's core decodes each tool call a turn makes. The provider's adapter passes the whole call, and the core says which of three kinds a successful call is:
  - **A change:** an edit to a file in the agent's own worktree; a forge write, such as opening, reviewing, or commenting on a pull request; or one of these Lervo commands: `upgrade --apply`, `host upgrade --apply`, `repository hold`, `repository release`, and `plan start`, `move`, `done`, `cancel`, and `supersede`.
  - **A new look:** any other call, unless the agent made the same call within the last 30 minutes. `plan add` is a look: it records something for later, and agents that only talk do it too.
  - **Nothing:** a failed or repeated call, bookkeeping such as a workstream update or a commitment command, and talk such as `workspace send` and `workspace start`.
- **No change is taken from a command that cannot show one:** `--help`, `--dry-run`, a command that still runs in the background, or text inside quotes or a here-document. The same holds for a command that may have failed, or not run, while the line succeeded: one followed by `;`, a pipe, or `||`, for example. It is then only a look. A command counts when only `&&` follows it, or when `set -e` starts the line and nothing hides its failure.
- **A commit, push, or merge counts by its record, never by its command.** A `git push` with nothing to push succeeds too. Lervo reads the new commit in the worktree's HEAD reflog, the branch that moved, or the merge, from the turn's start on.
- **One target gives credit once in 30 minutes,** or again after a commit, push, or merge is recorded. Every commitment an agent records is one target.
- **A change takes turns out of the count:** the turns its agent spoke before, and those it alone received. From a turn that reached others too, only that agent drops out, so two agents cannot hide behind a third that works. A change made while a turn still runs does the same.
- **A group is agents that write back and forth.** An agent with fewer than 2 counted turns drops out, and the group is found again until none does. Messages lead from each of the rest to the others and back.
- **A loop** is a group with, in the last 30 minutes:
  - **6 turns that did nothing new,** or
  - **24 turns that changed nothing,** new looks included.
- **The depth of 24 stays.** It resets on the owner's turn, a decider's resume, an event wake that talk did not make, and finished work: when a chain is at its limit, a commit, push, or merge recorded in the last 30 minutes, by the agent that speaks or one it reaches, starts it again. One commit does so once. A stop by depth holds only the agents of its own group.
- **A wake that talk made resets nothing.** A comment, an answer in a room, or an agent's own captured promise can wake an agent. Such a turn goes on from the depth of the agent's last turn, and the count goes on. A turn the agent's background work starts keeps its session's depth too, as before.

Who decides a stopped loop, how it resumes, and how its messages are held do not change. Nothing waits for the owner, and nothing is dropped.

### Why reviews and comments are safe to count

The first rule left them out because agents that loop can also post. They count here as calls that the agent's own turn made and that succeeded, never because a message says so. One pull request gives an agent credit once in 30 minutes, so two agents that comment on one pull request every turn still stop, at any pace up to one turn in 4 minutes. The depth catches what is slower.

### The alternatives, and how a busy-looking agent passes each

| Alternative                               | How a loop passes it                                     | Decision                                                                          |
| ----------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------- |
| A streak for each group                   | It keeps drawing in new agents, so no group grows        | Used. Alone it does not prevent the stop at 07:52:01Z                             |
| Counting what a turn changed or looked up | It finds a new target every turn, or makes an empty edit | Used, with one credit for each target, the limit of 24 turns, and the depth of 24 |
| Comparing what messages say               | It says the same thing in other words                    | Not used. In the loop of 00:11Z each message had its own wording                  |

What still passes: a loop that finds a new target every turn, until the depth of 24 stops its chain; and a loop slower than one turn in 5 minutes, until the depth does. An agent that always ends its line with `; echo done` gets no credit for that line, so its work counts as a look, and only the limit of 24 turns can stop it.

### What Lervo cannot tell

- A command that Lervo does not know, such as a host's own script, is a new look and never a change. A stopped loop's summary says how many commands Lervo could not follow.
- A provider that does not say what its calls did hides them. Such a turn counts, and the loop's summary names the agent whose calls were not seen.
- A turn this process did not see begin, as after a restart, never counts. The streak starts again after a restart, as before.

### State and privacy

No event or stored state is new. The core keeps, in memory alone, each call's target or the digest of its input, and its time. It keeps no command text. The core link removes the call before the session host receives the item.

### What the records show

The replay tests hold the turns of all 20 stops, and the whole exchange of 00:11:34Z to 00:13:00Z in which three agents told each other that nothing was left. They keep no message text.

- **The 20 stops:** the first rule stops in each, taken by itself. This rule stops in none, and not in one run of the 19 in "제품 개발". Some turns in the later stops only acknowledged.
- **The stop at 08:21:48Z, in another conversation:** one agent spoke three times and nobody answered, because its orders changed three times. That was confusing, and it was not a loop.
- **The loop of 00:11Z:** this rule stops it at 00:12:30Z. With `plan add` as a change it did not: one agent recorded a plan item in the middle, which took out every turn before it.
- **00:58:36Z, which an earlier draft of this rule stopped:** mixed. Two agents' messages crossed, some decided which of two fixes to take, and others only confirmed it.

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
