# ADR-0699: Judge a loop by turns that change nothing

Status: `accepted`
Decision date: 2026-12-02
Amends: [ADR-0697](../0697-hold-over-the-exchange-budget-and-stop-loops-by-evidence.md) (how a loop is found)

## Context

On 2026-12-02 ADR-0697's loop check stopped conversations that were working. The recorded room events and the agents' transcripts show three causes:

- **Work it did not count (07:52:01Z).** Before the last message, the release agent had raised a repository's format and commented on the release pull request. Neither was evidence.
- **Groups it merged (07:57:27Z).** Two groups of agents that had not written to each other were counted as one.
- **Messages it counted as turns (08:02:04Z, 08:05:37Z).** One turn sent to three agents counted three times. The two stops held four and five turns.

## Decision

- **Count turns.** A turn counts once, however many agents it reaches.
- **Count each group apart.** A group is the agents whose deliveries in the streak lead from each one back to each other. A delivery that nothing leads back from joins no group.
- **A loop is 6 turns in a group, or 2 for each of its agents when that is more.** Agents who each answered once repeat nothing, so five of them are a loop at 10 turns, not 6.
- **Count only idle turns.** A turn does not count when its agent showed progress since its own turn before. One piece of work no longer exempts an agent's later turns.
- **Count what a turn changed.** Besides ADR-0697's evidence, these count when the turn's own tool call succeeded: a file changed in the agent's worktree; a `gh` call that comments, reviews, merges, or otherwise changes the forge; and a Lervo command that changes state others see, such as `lervo plan add` or `lervo upgrade --apply`. A read, the agent's own bookkeeping (`lervo workstream update`), a message to another agent, and a command Lervo does not know count as nothing.
- **One target counts once in 10 minutes for each agent.** Agents that comment on one pull request every turn still stop.
- **A delivery leaves the streak after 20 minutes.** Messages hours apart are no loop.
- **Unchanged:** the window, the depth of 24, which nothing a turn does resets, what is held, who decides, and how a loop resumes.

Comparing the messages' words was rejected: in the real loop of 00:11Z to 00:13Z, every message was worded differently.

## State, events, privacy, and failure meaning

- **State and events:** none new. `room.exchange.paused` keeps its schema-15 payload: `agentTurnCount` is now turns, and `limit` is the group's limit.
- **Privacy:** an adapter passes a shell call's whole command, at most 65,536 characters, to the core in the same process. The core link removes it before the session host receives the item. Only a target such as `gh #921` is kept, in memory, and never recorded.
- **Failure meaning:** a command that cannot be read exactly, or is longer than the bound, counts as nothing. A turn recovered after a restart, or whose conversation was not loaded while it ran, shows its older evidence only. Each of these can stop a working conversation, which the decider then resumes; none lets a loop go on.

## Consequences

- The four stops above do not happen, and the loop of 00:11Z still stops. `apps/cli/test/room-exchange-replay.test.ts` replays them.
- A loop slower than one turn in 4 minutes, or one that finds a new target every turn, is left to the depth of 24.
- A shell call counts as succeeded by its last command's exit status, so a failed change followed by a successful command counts as work.
