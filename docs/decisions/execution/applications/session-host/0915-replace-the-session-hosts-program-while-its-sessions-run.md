# ADR-0915: Replace the session host's program while its sessions run

Status: `accepted`
Decision date: 2026-12-23
Amends: [Lervo ADE session host protocol](../../../../specifications/execution/product-surfaces/ade-session-host-protocol.md) ("Following an installed session host")
Related: [turns the core starts](../../../../specifications/execution/product-surfaces/ade-core-link/turns-the-core-starts.md), [ADE core link](../../../../specifications/execution/product-surfaces/ade-core-link.md), pli_3cb5bc22

## Context

The session host follows the file it was started from. It handed over only at a check at which nothing it ran was occupied. A team of agents rarely leaves such a moment: on 2026-12-23 the diagnostics log of the owner's Mac held five successors found and one handover. A session host of 0.27.12 found three of them within five hours and replaced itself with none, so fixes that were installed did not run.

Waiting longer does not help. The transcripts of the Lervo repository from 2026-12-21 to 2026-12-23 hold 1,554 turns in 43 files. A turn took 2.1 minutes at the median, 53.9 at the 95th percentile, and 403.3 at the longest. Sampled over that time, the next moment without a turn was 397 minutes away at the median and 2,104 at most.

## Decision

1. **The process stays and its program changes.** When an installed session host is found and something runs, the session host replaces its own program with the installed one through `exec`. The process number stays, so its providers stay its children, and it keeps the pipes to them, its lock, and its claims. No provider notices.
2. **Every session stands still first.** A session stands still between two whole messages, with everything it read stored. A turn goes on: the provider keeps working, and what it writes waits in the pipe. The session host has 30 seconds to find a moment at which all stand still, and otherwise lets them go on and tries again 2 minutes later.
3. **Nothing is given up before the new program runs.** Until `exec` succeeds the old program owns everything. A try that fails at any step leaves the sessions as they were.
4. **The two programs agree on what is left.** What the new program needs is in one file that only the owner can read, which the new program removes as it reads it. The installed file is asked first whether it reads this format. One that does not answer with the same format number is started only when nothing runs, as before.
5. **A turn that is not given yet is not lost.** A turn that reaches the session host while the sessions stand still is held, not given and not reported. The program that goes on gives it once.
6. **The idle handover stays.** When nothing runs, the session host still ends and starts its successor, which needs no agreement between the two.

## Alternatives rejected

- **Give no new turns until the running ones end.** From the samples above, the last running turn ended 57 minutes later at the median, 214 at the 90th percentile, and 402 at most. Agents that finished would stand idle for that time.
- **A small process that holds the providers beside the session host.** It would survive a crash of the session host too, but adds a second process with its own protocol, versions, and updates. Nobody has asked for more than the update.
- **Two session hosts side by side, the old one finishing its turns.** Both would need the lock, the socket, and the core's turns at once, and an agent's next turn belongs to the session that the old one still runs.
- **Ending the turns and starting them again.** It cuts work that runs, which the owner can already choose with Restart.
- **Carrying the core's process as well.** It holds no state that a restart loses here, and the new program starts the installed `lervo` at once.

## Consequences

- An installed session host takes over within 105 seconds of the install as long as no single message takes longer than the 30 seconds to write, the core answers, and nothing below holds it. A longer message puts it off to the next try.
- A question that waits for the owner, a session whose index is damaged, and a terminal session put it off for as long as they last. The diagnostics log names the reason at each try.
- A conversation can show nothing new for up to 30 seconds while the others come to stand still.
- If the new program ends by itself after `exec`, its providers end with it, as after a crash of the session host. The file is asked for its version and its format before, so a file that cannot start at all is not used.
- A change to what is left between the programs that one of them could not read needs a new format number. A new field that may be missing does not. The first install after such a change waits for a moment at which nothing runs, or for the owner's Restart. So does the first install of this decision itself, because the session host that runs then does not know it.
- Windows has no `exec`. There the session host waits for a moment at which nothing runs.
