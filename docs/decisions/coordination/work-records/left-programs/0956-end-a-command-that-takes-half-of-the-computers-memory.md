# ADR-0956: End a command that takes half of the computer's memory

Status: `accepted`
Decision date: 2026-12-25
Amended by: [ADR-1101](../../../knowledge/store/delivery-evidence/1101-keep-a-prompts-answer-within-what-the-provider-shows-whole.md) (a prompt without room brings the note later)
Related: [ADR-0911](0911-end-what-a-command-leaves-when-it-ends.md), [turns the core starts](../../../../specifications/execution/product-surfaces/ade-core-link/turns-the-core-starts.md), [core link](../../../../specifications/execution/product-surfaces/ade-core-link.md), [session host protocol](../../../../specifications/execution/product-surfaces/ade-session-host-protocol.md)

## Context

On 2026-12-25 at 02:20Z one command of an agent, a Python script, grew from 8.5 GB to 60 GB in about a minute on the owner's Mac, which has 24 GB. Swap was full at 39,607 of 39,936 MB, and in the time looked at, from 00:37Z to 02:22Z, no knowledge cycle finished in any of eight repositories. Nothing of Lervo ended the script; it ended by itself.

Lervo bounded nothing here. ADR-0911 ends what a finished command leaves, and this command ran. Shell limits do not help: macOS does not enforce the address-space limit. ADR-0911 rejected a memory limit as the way to find left programs, because it ends work that needs the memory and leaves small programs behind. Both are true of left programs. The question here is a different one: whether one command may take so much that nothing else on the computer can work.

## Decision

1. **One command may take half of the computer's memory.** A command is a child of the provider with everything that child started, whatever its programs are called. The bound counts them together, because eight test workers can starve the computer as well as one script. When they take more, the session host ends that command and nothing else: the provider, its turn, and its other commands go on.
2. **What counts is what the system accounts to the processes.** That is `footprint`, which includes compressed memory and counts memory that processes share once, but in full for each fork that wrote into it. The resident size alone falls when the system runs short, which is when the bound matters.
3. **The looks cost little while nothing is large.**
   - The session host reads the process table every 5 seconds while a session works, and every 10 seconds while only terminal sessions run. While no session works, it looks at nothing.
   - From an eighth of the limit it looks every half second and asks `footprint`.
   - A look only finds the commands that are large. Each is then measured by itself, and ended as soon as its measure says so: neither the next look nor another command waits for a measure.
4. **The agent reads why.** A command that was killed tells its agent only that.
   - The session host reports the end to the core (`session.command_outgrew`), the core keeps a note, and the session's next tool call or prompt carries it: the program, what the command held, what one command may take, and that the same command ends the same way.
   - The note is given to the subagent or the session that reads first, and to each reader once.
   - `apps/ade/core-link/src/command_outgrew.rs` and `apps/ade/core-link/src/session_report.rs` send the report under the name `apps/ade/core-link/src/names.rs` gives it, only to a core that says it takes it (`apps/ade/core-link/src/lib.rs`). `apps/ade/core-link/tests/fake-resident.sh` plays that core in the tests.
5. **It acts without asking and says so afterwards.**
   - The diagnostics log names each end, and each stretch in which nobody could look or judge.
   - The conversation shows each end as a line of Lervo's, a failure with the code `command_outgrew_memory`: the program, what the command held, and what one may take.
   - The session host writes that line itself, so it shows without the core and names no one command of the provider's. It stands where the command's failed line does, because the end is what makes the provider report the failure.
   - `apps/ade/session-host/src/command_memory/tests.rs` holds the bound and its report to this, and `apps/ade/session-host/src/clock.rs` gives the line its time.
   - A line never cuts a text the agent is writing: it waits until the text ends (`apps/ade/session-core/src/transcript.rs`). A turn that ends closes a text whose end never came, as when the core process ends halfway through it.
6. **What nobody can tell ends nothing.** A wrong end takes work that nobody can give back, while a missed look is made up by the next one.
   - A provider that a wrapper started is found by what its processes read as input. While the system does not say that of a child, the child may be the provider, so it is left to run.
   - When `footprint` does not answer within 10 seconds, the command is left to run too, and the next look has it measured again. Its resident memory does not stand in: it counts shared memory once for each process, and would end a command that is within its limit and give its agent a wrong size.

## Alternatives rejected

- **A smaller part.** On 24 GB, half is 12 GB. Eight test workers that belonged to a finished run held 28.8 GB together, and builds of several gigabytes are ordinary. A bound that ends ordinary work costs more than it saves.
- **A list of programs, or a bound per program.** It misses the next program, and many small ones together.
- **Ending the turn or the session.** It takes work from the agent that had nothing to do with the memory.
- **Writing the reason into the command's own output.** That output belongs to the command and its shell, and a session host that writes there changes what the agent believes the command said.
- **Resident memory, or a part of it, when `footprint` does not answer.** Five processes that share one buffer of 60 MB have about 300 MB resident together. No part of that number tells how much is shared.
- **Asking the kernel directly.** It needs unsafe code, which the ADE's Rust workspace forbids (ADR-0947).

## Measured

### Ending a command

In the worktree on the owner's Mac, on 2026-12-25 with a load average near 29, with a limit of 300 MB and Python programs that could not grow past 600 MB. Each grew by about 100 MB a second beside a second, small command.

| Program         | Runs | Ended | From the limit to its end       | Most it held |
| --------------- | ---- | ----- | ------------------------------- | ------------ |
| Ends on SIGTERM | 6    | 6     | 158–1,410 ms, median 292 ms     | 300–400 MB   |
| Ignores SIGTERM | 3    | 3     | 1,413–1,718 ms, median 1,496 ms | 380–420 MB   |

In all 9 runs the second command and the provider ran on. A command that grows by 1 GB a second, as the one of 02:20Z did, would by these times end near 14 GB on 24 GB. That is worked out, not run: the test must not starve the Mac it protects.

### Cost of looking

One look costs about 12 ms with 713 processes, so a working session costs about 0.24% of one core; `footprint` took 23 ms for two processes. With 20 idle sessions (10 of the command line, 10 native) the session host itself used 0.025% of one core over 40 seconds, not counting the `ps` runs it starts.

From an eighth of the limit, which is 1.5 GB on this Mac, the looks come twice a second. For a `rustc` of 1.6 GB, one took 11–12 ms of processor time for the process table and 36–42 ms for `footprint`. That makes about 10% of one core for as long as a command holds that much. It is worked out from single looks, not measured over a build.

### What `footprint` counts

For five Python processes that share one buffer of 60 MB, on the same day:

| What the forks do with the buffer | `footprint` | Resident, summed |
| --------------------------------- | ----------- | ---------------- |
| Read it                           | 74 MB       | 305–379 MB       |
| Each writes one byte into it      | 326 MB      | 305–379 MB       |

### How long `footprint` takes

On this Mac while agents work, measured on 2026-12-25 with the command line the session host runs. The first row is from 12:20Z to 12:43Z, the others from about 13:45Z:

| Processes   | Load average | Measures | Median | 95th percentile | Longest |
| ----------- | ------------ | -------- | ------ | --------------- | ------- |
| One command | 16–48        | 1,682    | 0.15 s | 1.12 s          | 4.25 s  |
| 2           | 17           | 30       | 0.05 s | 0.08 s          | 0.10 s  |
| 24          | 17–32        | 30       | 0.41 s | 3.26 s          | 5.04 s  |
| 95          | 32–34        | 30       | 1.45 s | 2.87 s          | 2.97 s  |

The load average was never below 16, so no time is given for a Mac at rest.

The deadline was 2 seconds at first. In those 23 minutes the installed session host said 13 times that it could not measure a command, and in 11 of the 13 a measure of the same kind took more than 2 seconds within 7 seconds of it. A measure that is stopped starts over, so a command whose measure always takes longer was never judged. Hence the 10 seconds, about twice the longest one seen. How many looks were missed is not known, because the log names a stretch of them once.

### Measuring each command by itself

At first a look measured the commands one after another, and none was ended before all had been measured. In a review on 2026-12-25 (Orin), a command of 90 MB was over its limit of 40 MB and grew by 30 MB a second. It still ran at 376 and 377 MB when the look returned after 10 seconds, because `footprint` did not answer for the command beside it.

Since each command is measured by itself, a command of the same growth with a limit of 80 MB was judged at 90 MB and ended 3.34 to 3.48 seconds after its start in 5 of 5 runs, while the one beside it stayed unanswered for 10 seconds (load average 32, in the worktree). That time holds about 2 seconds of growing and the second between SIGTERM and SIGKILL.

At first the session host slept the whole second after SIGTERM, also when the command was gone at once. The line was written after that second, and in the installed ADE 0.27.26, with a scratch core that answered at once and a limit of 300 MB, the next reply had begun by then in 2 of 2 runs: the line stood below it, away from the failed line. Now the wait ends when the command is gone (`apps/ade/session-stream/src/family/memory.rs`; `apps/ade/session-stream/src/family/memory/tests/ending.rs` holds the wait and the kill to this). From the moment the command was gone to the line, measured on 2026-12-26 in the worktree with a command of 60 MB, both versions in turn, at a load average of 19 to 26:

| Program         | Runs of each | Before                          | Now                       |
| --------------- | ------------ | ------------------------------- | ------------------------- |
| Ends on SIGTERM | 12           | 1,029–1,059 ms, median 1,037 ms | 28–190 ms, median 98 ms   |
| Ignores SIGTERM | 4            | 140–158 ms, median 142 ms       | 132–151 ms, median 139 ms |

That wait also looks at what the command starts while it ends, and such a program is a plain fork of the command until it runs its own program, which carries Lervo's mark. The first version kept a fork it had once seen as the command's own, so it killed a background program of Lervo whose mark showed later. Now each look lets go of what carries the mark by then, with what that started. The same scenes ran on both versions on 2026-12-26, in the worktree with a command of 60 MB, at a load average of 13 to 19:

| How the background program starts, once the command is asked to end | Runs of each | Ran on before | Runs on now |
| ------------------------------------------------------------------- | ------------ | ------------- | ----------- |
| A fork that runs its own program 20, 150, or 400 ms later           | 24           | 2             | 24          |
| Python's `subprocess.Popen`                                         | 20           | 19            | 20          |

## Consequences

- A command is measured by one `footprint` at a time, and several commands may be measured at once. A command is measured only from a sixteenth of the computer's memory, so there are few of them.
- A command is judged as late as its own `footprint` answers, up to 10 seconds. One that grows by 1 GB a second can gain that many gigabytes meanwhile. Stopping the measure earlier does not help, because the next one starts over.
- When a command over its limit includes background programs of Lervo, it is measured a second time without them, so its judgement may take up to 20 seconds. Both measures do not share the 10 seconds: two as slow as the longest one seen would not fit, and the command would never be judged. While the process table cannot be read, nobody can tell whether it includes any, so the command counts as not measured (`command_unmeasured`). Any other command is measured once. It was measured twice as well at first, and a review (Orin, 2026-12-25) saw a judgement after 18.06 seconds with a measure that answers after 9.
- A session host that ends while a command is measured stays as a process until the measure answers or its time is over. In that review the runtime took 10.0 seconds to go with a judgement of 10 seconds, in 3 of 3 runs. By reading the code, the host lets go of its socket and its lock before that, and the shell does not wait for the process. This was not run with a real session host.
- While `footprint` stays unanswered, which a severe shortage of memory may cause, the bound does not act. The diagnostics log says so (`command_unmeasured`), and `provider_unknown` says the same of a child nobody can tell from the provider.
- A command whose forks write into a large region they share reaches the limit before it really holds that much. `footprint` is the only measure of the system that needs no unsafe code, and at 12 GB this is accepted.
- A build that holds more than 1.5 GB pays about 10% of one core for being watched. A slower pace would let a command that grows by 1 GB a second pass the limit by more.
- The installed limit on this Mac is 12 GB, and no test crosses it there, because that would starve the Mac. There is no setting that lowers it for a test. The times above come from the same code in a worktree with a lower limit.
- Work that truly needs more than half of the memory cannot run as an agent's command. The note says so, and the agent splits the work.
- A reply that begins within those tenths of a second still comes before the line.
- Several commands that each stay under the bound can still fill the memory together. Holding new turns back while the computer is short is a separate piece of work (pli_e350d104).
- The provider's own processes are not bounded. A tool server is a child of the provider like any command, so one that outgrows the bound ends whole, and its tools are gone until the provider starts it again.
- A program that left both its parents and its command's kernel session belongs to no command, and is not bounded. ADR-0911 and ADR-0703 deal with it when its command or its session ends. Lervo's own background programs are spared by their mark. One whose mark does not show before the second is over is killed with the command, because nothing tells it apart. One that was forked just before SIGTERM and has no mark yet ends at SIGTERM, before any wait: 4 of 4 in a scene made for it (Nari, 2026-12-26). The version that kept every fork did the same.
- Memory that is almost all compressed can hide a command until it touches an eighth of the limit. A program that only fills memory passes that part long before the limit.
- A terminal session never says whether it works, so it counts as working while it runs. While only terminal sessions run, the looks come every 10 seconds, which costs about 0.12% of one core and stays inside the budget of 0.2% for twenty idle sessions.
- Where the system does not say how much memory the computer has, nothing is watched, and the diagnostics log says so once per start.
