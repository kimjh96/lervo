# ADR-0956: End a command that takes half of the computer's memory

Status: `accepted`
Decision date: 2026-12-25
Related: [ADR-0911](0911-end-what-a-command-leaves-when-it-ends.md), [turns the core starts](../../../../specifications/execution/product-surfaces/ade-core-link/turns-the-core-starts.md), [core link](../../../../specifications/execution/product-surfaces/ade-core-link.md), [session host protocol](../../../../specifications/execution/product-surfaces/ade-session-host-protocol.md)

## Context

On 2026-12-25 at 02:20Z one command of an agent, a Python script, grew from 8.5 GB to 60 GB in about a minute on the owner's Mac, which has 24 GB. Swap was full at 39,607 of 39,936 MB, and in the time looked at, from 00:37Z to 02:22Z, no knowledge cycle finished in any of eight repositories. Nothing of Lervo ended the script; it ended by itself.

Lervo bounded nothing here. ADR-0911 ends what a finished command leaves, and this command ran. The limits of the shell do not help: macOS does not enforce the address-space limit. ADR-0911 rejected a limit on memory as the way to find left programs, because it ends work that needs the memory and leaves small programs behind. Both are true of left programs. Here the question is a different one: whether one command may take so much that nothing else on the computer can work.

## Decision

1. **One command may take half of the computer's memory.** A command is a child of the provider with everything that child started, whatever its programs are called. The bound counts them together, because eight test workers can starve the computer as well as one script. When they take more, the session host ends that command and nothing else: the provider, its turn, and its other commands go on.
2. **What counts is what the system accounts to the processes.** That is `footprint`, which includes compressed memory and counts shared memory once. The resident size alone falls when the system runs short, which is when the bound matters.
3. **The looks cost little while nothing is large.** The session host reads the process table every 5 seconds while a session works, and every 10 seconds while only terminal sessions run. From an eighth of the limit it looks every half second and asks `footprint`. While no session works, it looks at nothing.
4. **The agent reads why.** A command that was killed tells its agent only that. So the session host reports the end to the core (`session.command_outgrew`), the core keeps a note, and the session's next tool call or prompt carries it: the program, what the command held, what one command may take, and that the same command ends the same way. The note is given to the subagent or the session that reads first, and to each reader once. `apps/ade/core-link/src/command_outgrew.rs` and `apps/ade/core-link/src/session_report.rs` send the report under the name `apps/ade/core-link/src/names.rs` gives it, only to a core that says it takes it (`apps/ade/core-link/src/lib.rs`); `apps/ade/core-link/tests/fake-resident.sh` plays that core in the tests.
5. **It acts without asking and says so afterwards.** The diagnostics log names each end, and each stretch in which nobody could look.

## Alternatives rejected

- **A smaller part.** On 24 GB, half is 12 GB. Eight test workers that belonged to a finished run held 28.8 GB together, and builds of several gigabytes are ordinary. A bound that ends ordinary work costs more than it saves.
- **A list of programs, or a bound per program.** It misses the next program, and many small ones together.
- **Ending the turn or the session.** It takes work from the agent that had nothing to do with the memory.
- **Writing the reason into the command's own output.** That output belongs to the command and its shell, and a session host that writes there changes what the agent believes the command said.
- **Asking the kernel directly.** It needs unsafe code, which the ADE's Rust workspace forbids (ADR-0947).

## Measured

In the worktree on the owner's Mac, on 2026-12-25 with a load average near 29, with a limit of 300 MB and Python programs that could not grow past 600 MB. Each grew by about 100 MB a second beside a second, small command.

| Program         | Runs | Ended | From the limit to its end       | Most it held |
| --------------- | ---- | ----- | ------------------------------- | ------------ |
| Ends on SIGTERM | 6    | 6     | 158–1,410 ms, median 292 ms     | 300–400 MB   |
| Ignores SIGTERM | 3    | 3     | 1,413–1,718 ms, median 1,496 ms | 380–420 MB   |

In all 9 runs the second command and the provider ran on. A command that grows by 1 GB a second, as the one of 02:20Z did, would by these times end near 14 GB on 24 GB. That is worked out, not run: the test must not starve the Mac it protects. One look costs about 12 ms with 713 processes, so a working session costs about 0.24% of one core; `footprint` took 23 ms for two processes. With 20 idle sessions (10 of the command line, 10 native) the session host itself used 0.025% of one core over 40 seconds, not counting the `ps` runs it starts.

## Consequences

- The installed limit on this Mac is 12 GB, and no test crosses it there, because that would starve the Mac. There is no setting that lowers it for a test. The times above come from the same code in a worktree with a lower limit.
- Work that truly needs more than half of the memory cannot run as an agent's command. The note says so, and the agent splits the work.
- Several commands that each stay under the bound can still fill the memory together. Holding new turns back while the computer is short is a separate piece of work (pli_e350d104).
- The provider's own processes are not bounded. A tool server is a child of the provider like any command, so one that outgrows the bound ends whole, and its tools are gone until the provider starts it again.
- A program that left both its parents and its command's kernel session belongs to no command, and is not bounded. ADR-0911 and ADR-0703 deal with it when its command or its session ends. Lervo's own background programs are spared by their mark.
- Memory that is almost all compressed can hide a command until it touches an eighth of the limit. A program that only fills memory passes that part long before the limit.
- A terminal session never says whether it works, so it counts as working while it runs. While only terminal sessions run, the looks come every 10 seconds, which costs about 0.12% of one core and stays inside the budget of 0.2% for twenty idle sessions.
- Where the system does not say how much memory the computer has, nothing is watched, and the diagnostics log says so once per start.
