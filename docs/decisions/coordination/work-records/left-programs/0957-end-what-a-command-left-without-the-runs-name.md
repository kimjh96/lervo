# ADR-0957: End what a command left without the run's name

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0911](0911-end-what-a-command-leaves-when-it-ends.md) (decision 2: "It is a program of this provider's run")
Related: [ADR-0947](0947-ask-whose-a-program-is-of-the-providers-own-child.md), [ADR-0948](0948-tell-only-the-first-of-a-line-of-left-programs.md), [turns the core starts](../../../../specifications/execution/product-surfaces/ade-core-link/turns-the-core-starts.md)

## Context

On 2026-12-25 an agent's script ran shell commands one after the other, each with an environment of its own that held a few variables only, and stopped each at a time limit. 60 `yes` programs stayed for about ten minutes, and the Mac's load was 139. The session host ended none and logged none. The same scene in the installed ADE 0.27.23 gave the same answer: of three programs one command left, the two started with the conversation's variables ended, and the one started without them ran on with no entry in the diagnostics log.

A program was only looked at when its environment named the run, when an earlier look had seen it under the provider, or when it shared its kernel session with one of those. A program that a script starts with a clean environment names no run, and `yes` is one of Apple's own, which nobody can read. Both were passed over without a word. Yet the looks had noted the command under which they saw that kernel session (ADR-0947), and nobody asked that note.

## Decision

1. **A program that names no run is of the run whose look noted its kernel session.** It then is sorted as one that names the run is: told when its command ended, held while that command runs, reported as a daemon when something else leads its kernel session. The log gives the same reasons.
2. **A name still says more than a kernel session.** A program that names another run is that run's, wherever it stands.
3. **What Lervo runs behind a session gives no note.** A kernel session that a look saw only marked programs in is no command's. So what Lervo's own program leaves there without its mark is not told. The look at a quiet moment therefore reads the environments too, of what runs under the provider and of nothing else. When a later look finds that one of Lervo's own programs leads a noted kernel session, the note goes.
4. **What is held with a known child ends with the session.** The session's end knows such a program by its number and start time, as it knows the ones that were told, because its environment does not say whose it is.

## Alternatives rejected

- **Telling every program without a parent that names no run.** Most programs of the Mac are such.
- **Putting the run's name where a clean environment keeps it**, such as the arguments. The session host does not start these programs.
- **A list of programs that hide their environment.** It misses the next one.
- **Reading every environment at a quiet moment**, as the look after a command does. On 2026-12-25 that took 8.4 ms for 721 processes, against 0.04 ms for 5 programs under a provider and 0.32 ms for 40 (medians of 200 reads).

## Consequences

- `env -i` or a script's own environment no longer keeps a program after its command. What keeps it is what keeps any other: it ignores the hangup, leads a kernel session of its own, or runs as a background task or with `lervo work wait --run`.
- `shares_session` is now rare in the log: only where no look noted the kernel session. Elsewhere the entry says `command_ended` with the command's number.
- What stays unknown, and is not in the log: a program that names no run in a kernel session no look noted. That is one left by a command shorter than the half second of quiet a note waits for, or one whose kernel session was made later in a long command that said nothing meanwhile. Nothing in the process table ties it to the conversation.
