# ADR-0948: Tell only the first of a line of left programs

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0911](0911-end-what-a-command-leaves-when-it-ends.md) (decision 1: each program a command left is told)
Related: [ADR-0947](0947-ask-whose-a-program-is-of-the-providers-own-child.md), [turns the core starts](../../../../specifications/execution/product-surfaces/ade-core-link/turns-the-core-starts.md), [session host protocol](../../../../specifications/execution/product-surfaces/ade-session-host-protocol.md)

## Context

The diagnostics log of ADR-0947 showed a harm on its first morning in the installed ADE 0.27.22. An agent started a grading script with `nohup python3 grade.py &`. The script was told once, ignored the SIGHUP, and went on, as `nohup` promises. For each item it started a `claude` program, which sets its own handling of SIGHUP. Each of those counted as left too, because its line of parents ended at the script and not at the provider. So the next look after any command of that conversation told them. Between 08:46:26 and 08:50:08, 73 of them ended with `command_ended`. The script went on without their answers: 295 of 513 items got both grades. An earlier batch, before the log was installed, got 293 of 293.

The rule was as old as ADR-0911. A program that chose to stay was left alone, and its work was not.

The same log named 39 `claude` programs `daemon` that were none. A program that is just ending shows no kernel session any more, and the look took that for a kernel session led by something else.

## Decision

1. **Only the first of a line of left programs is told.** When a left program was started by another untied program that still runs, by itself or through others that all still run, it is not told. The first of that line is.
2. **The next is told when the first ended.** The system then gives what it started another parent, so each of those is the first of its own line at the next look, a quarter of a second later.
3. **What a program that stays started, stays with it.** This holds for a program that ran on after the SIGHUP, for a daemon, and for one that waits for its own starter. The diagnostics log names each once with `starter_runs` and the number of the first of its line. The session's end still ends it.
4. **A program without a kernel session is passed over.** Nothing is known of it at that look, so it is neither told nor named.

## Alternatives rejected

- **Reading whether a program ignores SIGHUP.** What the first program ignores says nothing about what it starts, and the outcome of the hangup already shows its choice.
- **Telling a program's children only when they are older than the hangup.** It ends the batch that runs at that moment.
- **A list of programs that may be started from `nohup`.** It misses the next one.

## Consequences

- A leftover that runs on after the SIGHUP now keeps what it started until the session ends, such as a test runner that handles the signal and its workers. Before, its workers ended. The log names both.
- A line of leftovers that each end at the SIGHUP takes a quarter of a second longer for each generation.
- A program whose own starter ended while the first of the line stays has lost its tie to it: the process table shows no parent. It is told like any leftover. A batch that starts its work through a launcher that ends is safe as a background task of the provider or with `lervo work wait --run`.
