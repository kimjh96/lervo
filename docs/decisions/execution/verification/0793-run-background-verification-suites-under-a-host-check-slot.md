# ADR-0793: Run background verification suites under a host check slot

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0717](0717-cap-concurrent-heavy-checks-on-one-host.md) (the resident's suites now take a slot, and the slot store moves to `@lervo/node-work-admission`)
Amended by: [ADR-0982](../../knowledge/maintenance/admission/0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md) (a repository that waits past 20 minutes also ends a suite's wait for a slot)
Amended by: [ADR-1151](../../knowledge/maintenance/cycle-observation/1151-judge-a-suite-that-failed-in-the-background-band-once-more-outside-it.md) (on macOS a suite that failed runs once more under the same slot, outside the background band)
Related: [ADR-0675](../../knowledge/maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md), [ADR-0587](../../distribution/0587-abandon-a-background-provider-call-for-a-waiting-upgrade.md) (a suite's wait yields to a waiting upgrade), `pli_fb488c50`

## Context

ADR-0717 caps how many heavy checks run at once on one host. Only the commands an agent session runs through the Claude Code pre-tool hook take a slot. The resident's background convergence also runs each repository's verification suites, through `runVerificationSuite` in `packages/verification/src/runner.ts`, and those suites took no slot.

On 2026-12-08 the flemo repository's suite, `bunx turbo run typecheck lint test build`, failed its gate again and again with `knowledge_verification_failed`. Its logs show vitest timeouts while the host load was between 20 and 40. The suite starts many workers of its own. It ran beside the sessions' three slotted checks, so the cap did not hold when the host was loaded, and the suite failed because of the load rather than because of the repository.

## Decision

- **Every convergence suite holds one host check slot while it runs.** `runConvergenceVerificationSuite`, the one way convergence runs a suite (stage verification, the canonical workspace, and the canonical integration candidate), runs it under `underHostCheckSlot`. The process waits in the same line as the sessions' heavy checks, oldest first.
- **The resident owns its ticket.** The ticket's owner is the resident's own process ID. While it waits, it polls about once a second with up to 250 ms of jitter, as the acquire step does. Once admitted, it refreshes the ticket every 20 seconds, so a suite longer than the two-minute silence limit keeps its slot. When the suite ends, passes or fails, it releases the slot. A resident that dies leaves a ticket whose owner is dead, and the next transaction removes it.
- **The wait has no time limit of its own.** A session's wait is bounded by its tool call's timeout. A suite waits until it is admitted, convergence stops it, or an upgrade waits. A command's own timeout starts when the command starts, so the wait never takes time from it.
- **The wait yields to a waiting upgrade.** A suite does have a caller that waits on it: the resident waits in the slot line while it holds the host's full-cycle admission, and an upgrade waits up to 15 minutes for that admission ([ADR-0574](../../distribution/0574-admit-upgrades-ahead-of-background-knowledge-cycles.md)). The cycle signal never aborts for an upgrade, so a wait that heard only that signal kept the admission while sessions held every slot, and the upgrade's own wait ran out. While it waits, the suite therefore listens for a waiting upgrade the way a background provider call does (ADR-0587): it asks at once and again on each wake of the held admission, or every second without one. Once an upgrade waits, the resident removes its ticket, records the wait as `abandoned`, and the stage rejects with `knowledge_capacity_unavailable`. The stage waits for admission without spending an attempt and runs again in a later cycle, after the upgrade. The suite never ran, so no result claims it was checked. Once admitted, the suite stops listening and runs to its end; an upgrade waits for it as it waits for any admitted stage.
- **A stopped wait runs nothing.** When the convergence signal aborts during the wait, the resident removes its ticket, records the wait as `abandoned`, and rejects with the signal's reason. The suite never runs, and no result claims it was checked (owner rule `rule_71ba2fb394f82b0827829cd2`). A stopped stage already ends on that reason.
- **Slots that cannot be used say so, and the suite runs.** When the store cannot be opened, or a poll fails for any reason other than a busy database, the resident writes one line to its standard error: "Lervo could not open the host check slots (<code>), so this verification suite runs without a slot." or "Lervo could not use the host check slots (<code>), so …". Then the suite runs. As in ADR-0717, the cap is a throttle, not a safety check. A busy database decides nothing, and the wait goes on.
- **The slot store moves to `@lervo/node-work-admission`.** The admission rules, the SQLite store, `hostProcessAlive`, and `openHostCheckSlots` move from `apps/cli` to the host work admission package, so the runtime and the CLI share one implementation. The package keeps its single dependency on `@lervo/sqlite-connection`. `hostProcessStartedAt`, which reads a shell's start time with `ps`, stays in the CLI because only the shell's holder uses it.
- **Tests keep their own line.** `defaultCheckSlotDirectory` uses an absolute `LERVO_CHECK_SLOT_DIRECTORY` when one is set. The test setup sets it to a private directory, as it does for the other user state. A test that runs a verification suite therefore never waits in the host's line. Without this, a vitest run that already holds a host slot could wait for itself.

## States, privacy, and failure meaning

- **No new event or state.** A suite's wait is one more ticket and one more wait record in the ADR-0717 store, with the same fields: a random ticket, the owner's process ID, and times. The wait outcomes are `admitted` and `abandoned`. A suite never gives up, so it never records `gave_up`. No suite, command, path, or repository is stored.
- **Visibility.** `lervo host check-slots status` and the `heavy_check_queue` attention count a waiting or holding suite like any other heavy check.
- **Failure meaning.** A suite that waited and then failed failed on its own commands. A suite stopped during the wait rejects with the stop's reason and has no result. A suite that yielded to an upgrade rejects with `knowledge_capacity_unavailable`, has no result, and runs again in a later cycle. The yield fails the stage's assignment, which ends its lease. When the yielded suite is the integrator's candidate suite, the candidate's attempt is released like any other failed candidate. The retry claims a new lease, so its checkpoints have new coordinates. It plans the next generation instead of replaying the released plan. A suite that ran without a slot says so in the resident's log.

## Consequences

- At most the cap of heavy checks, the resident's suites included, run at once on the host. A loaded host delays a suite instead of failing it.
- A convergence stage can take longer, by the time its suite waits in line.
- The CLI and the runtime read and write one store through one package.

## Limits

- **`lervo verify` and the other CLI paths through `apps/cli/src/run-verification.ts` take no slot.** A person or agent running them from a session gets the hook's slot when the command is heavy by ADR-0717's words. Otherwise it runs without one.
- **The no-slot line reaches only the resident's standard error.** No attention item names a suite that ran without a slot.
- **A suite holds one slot however many workers it starts.** The cap counts checks, not cores, as it does for a session's `pnpm test`.

## Verification

- `packages/node-work-admission/test/check-slot-in-process.test.ts`: the process holds one slot while the work runs and keeps it past the silence limit by refreshing; it waits behind a session's check and runs once that check releases its slot; it gives the slot back when the work fails; a stopped wait runs nothing, leaves no ticket, and records `abandoned`; an unusable store runs the work and reports the exact line.
- `packages/node-work-admission/test/check-slot-in-process-store-failures.test.ts`: a poll that fails for a reason other than a busy database gives its ticket back, reports the exact line, and runs the work without counting as holding or waiting; a busy database is asked again and the work runs with a slot, saying nothing; the ticket is refreshed more often than the silence limit; only an absolute `LERVO_CHECK_SLOT_DIRECTORY` is used.
- `packages/repository-knowledge-runtime/test/verification-check-slot.test.ts`: `runConvergenceVerificationSuite` holds a slot in the test's private directory during each suite, and leaves none holding or waiting afterwards.
- `packages/repository-knowledge-runtime/test/verification-check-slot-wait.test.ts`, through `verifyConvergenceEffect` behind a session that holds the only slot: a waiting upgrade ends the wait with `knowledge_capacity_unavailable` and leaves nothing holding or waiting; a stopped convergence ends it with the stop's reason; neither runs the suite; an upgrade that starts waiting after admission does not stop the suite.
- `packages/repository-knowledge-runtime/test/canonical-integration-upgrade-yield.test.ts`, through the convergence owner behind a session that holds the only slot. In the first case, the integrator's candidate suite yields, the stage waits with `knowledge_capacity_unavailable`, and generation 1 is released. The next cycle plans generation 2 under a new lease and integrates the same obligation. In the second case, the seal's suite in `verifyCanonicalWorkspace` yields before any candidate is planned, and the writer's assignment fails with that code. The next cycle plans generation 1 and integrates. Passing an empty context instead of the stage's context at either call site fails that call site's case.
- `packages/node-work-admission/test/check-slot-store.test.ts` and `check-slot-admission.test.ts`, moved from `apps/cli`, and `apps/cli/test/check-slot-acquire.test.ts` and `check-slot-attention.test.ts` on the moved package.
