# ADR-0921: Start providers so that they yield to the app a person uses

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADE performance and resource use](../../../../foundation/ade-convention/performance.md) ("CPU"), [Lervo ADE session host protocol](../../../../specifications/execution/product-surfaces/ade-session-host-protocol.md) ("The diagnostics log")
Related: [ADR-0792](../../../distribution/0792-run-the-host-follower-at-interactive-priority.md), [ADR-0915](0915-replace-the-session-hosts-program-while-its-sessions-run.md), pli_c39104cf

## Context

Agents run tests and builds while a person uses the app. On 2026-12-24 at 08:18 the owner's Mac, with 10 cores, had a load of 26, and the browser tests of one repository took about 380% of a core.

Nothing said that this work matters less than the app. At 08:21, on ADE 0.27.19, `ps -o pri` showed priority 31 for the session host, for the core, and for all 90 programs below the session host. Every screen a person opens waits for an answer of the session host and the core, so those answers competed with every test on equal terms. The app's own drawing threads ran at 47 to 55.

The slots for heavy checks ([ADR-0717](../../verification/0717-cap-concurrent-heavy-checks-on-one-host.md)) do not settle this. They know a check by its command's name, so a command they do not name, or that another command starts, takes no slot.

## Decision

1. **A provider starts at the utility quality of service on macOS.** Everything it starts inherits that, in its shell, detached from it, or handed to Lervo with `lervo work wait --run`. A program cannot raise itself above it. So the rule holds for every command, repository, and provider without naming any.
2. **The session host decides it in one place**, `session-host/src/yielding.rs`, for native and terminal sessions. The session host and the core stay at the usual priority.
3. **The system's `taskpolicy` makes the change.** It sets the clamp and then becomes the provider through `exec`, so the process keeps its number, streams, signals, and exit code.
4. **Nothing fails because of it.** Without that tool the provider starts as before, and the diagnostics log says so with `session.not_yielding`. A provider that is not installed is still reported as missing.

## Measurements

One fixed single-threaded loop, 6 runs at each level, at a load of about 12 on the same Mac:

| Level            | Wall time         |
| ---------------- | ----------------- |
| Usual priority   | 393 to 462 ms     |
| `nice` 10        | 410 to 437 ms     |
| Utility (chosen) | 391 to 463 ms     |
| Background       | 1,558 to 2,130 ms |

ADR-0792 measured the other side: with the processors taken, utility work got about 54% of what work at the usual priority got.

What the app gains is not measured yet. It needs the installed release, with the same reads before and after.

## Alternatives rejected

- **`nice`.** `ps` still showed priority 31 for programs at `nice` 10, and a program can be started without it.
- **Background.** An agent would run about four times slower even while processors are free.
- **More names for the check slots.** The list would grow with every tool and still miss the next one.
- **Lowering a provider that already runs.** The system offers this for a program's start only.
- **Calling the system directly.** It needs unsafe code, which the ADE's workspace forbids.

## Consequences

- Under load agents' work takes longer. That is the intent.
- The provider's own client and the hooks it runs yield too. The context server that answers those hooks does not (ADR-0792). The hook's 200 ms target has to be read again on the installed release.
- A terminal session's program yields as well, so its own screen can answer later under load.
- This shares processors only. Memory, disk, and the graphics processor are shared as before, so a browser test can still slow drawing there.
- A provider that runs during an update keeps its priority until it starts again, also through a takeover in place (ADR-0915).
- `taskpolicy` is a protected system program, so macOS removes `DYLD_` variables from what the provider inherits. Whether anyone relies on one is unknown.
- Linux and Windows are unchanged.

## Verification

- `session-host/src/yielding/tests.rs`: the provider and a program it starts in a session of its own run at 20 or lower; the process number, arguments, and exit code stay; a missing program is reported as missing for both kinds of session.
- Installed: `ps -o pri` shows 20 at most for what a provider starts, and the p95 of a screen switch while agents work is read before and after.
