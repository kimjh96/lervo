# ADR-1170: Run the resident process of the app as an application on macOS

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADE core link](../../../../specifications/execution/product-surfaces/ade-core-link.md#transport) (how the session host starts the resident process)
Related: [ADR-1126](../../../knowledge/maintenance/cycle-observation/1126-give-the-health-refresh-a-core-and-say-why-health-is-late.md) (what each band gets), [ADR-0792](../../../distribution/0792-run-the-host-follower-at-interactive-priority.md) (the same cause for the hooks), `pli_55fc4d24e8468eb6d1e3c2d0`

## Context

The window waits for the resident process's lists as it opens. On 2026-12-31 the installed process answered `agents.list` 240 times, 60 s apart, at a load of 12 to 91 on 10 cores: median 162 ms, p95 1,984 ms, longest 7,532 ms.

The answer needs little computing. Its steps read files and start Git, and after each of them the process waits for a core again. The session host starts it plainly, so it runs at priority 31, as every command of a shell does: the type checks, linters, and tests of the agents. With more of those than cores, it waits its turn among them, at every step. Memory was looked at first and is not the cause: of the installed process's 329 MB, 285 MB were compressed or swapped, but it read almost no page back while it was slow.

`taskpolicy -a` starts a program at 46, as an application runs. Two processes of a small tool, not the resident process itself, each read what this answer reads from the same stores 60 times, 60 s apart, in turns. The load was 34 to 86:

| Started         | Median | p95    | Longest |
| --------------- | ------ | ------ | ------- |
| Plain           | 60 ms  | 619 ms | 945 ms  |
| `taskpolicy -a` | 35 ms  | 184 ms | 200 ms  |

## Decision

**On macOS the session host starts the resident process through `/usr/sbin/taskpolicy -a`** (`apps/ade/core-link/src/band.rs`). `taskpolicy` replaces itself with the program, so the process ID, the pipes, the signals, and the exit status are the program's own.

- What the resident process starts, such as Git, stays at the priority of a command: a child does not take the band over.
- A program that cannot be found is still started by its own name, so the start fails as before, with `core_program_not_found`.
- Other platforms start the process as before.

## Rejected alternatives

- **Keep a prepared answer.** The window already shows a kept list first and waits for the true one. A second kept answer would be another state that can be old.
- **Make the steps cheaper only.** Fewer trips help and are made on their own (`pli_51f7663a`). Every trip that is left would still wait among the checks.
- **Lower the agents' checks.** Heavy checks already take a host slot (ADR-0717), and Lervo starts only some of what loads the Mac.

## Consequences

- The resident process competes with the owner's applications, no longer only with commands. The installed one used 258 seconds of CPU in 80 minutes, about 5% of one core. Work it does for the records runs in that band too.
- Without `/usr/sbin/taskpolicy`, which is part of macOS, the resident process does not start, and the app says `core_program_not_found`.

## Failure meaning and privacy

No event, state, or failure code is added, and nothing new is recorded.

## Verification

- `apps/ade/core-link/tests/core_band.rs`, on macOS: a process the link started runs above a command it starts itself, gets its arguments, and answers; a program that is on no path is still reported as missing. Each part fails when its rule is taken out.
- The other tests of the link pass with the process started this way: its reported ID, exit code, and signal are the program's own.
- Not shown yet: the installed app. The same tool asks the installed process again 60 times or more, 60 s apart, and its median, p95, longest answer, and load are read next to those above.
