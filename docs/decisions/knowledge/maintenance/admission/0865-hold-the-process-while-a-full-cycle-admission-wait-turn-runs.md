# ADR-0865: Hold the process while a full-cycle admission wait turn runs

Status: `accepted`
Decision date: 2026-12-22
Amended by: [ADR-1179](slot/1179-pass-a-waiter-that-does-not-take-its-turn.md) (a wait behind a silent waiter ends)
Related: [ADR-0602](../0602-wait-on-change-tokens-and-guard-idle-timers.md) (the signal-driven wait this holds open)

## Context

ADR-0602 made the full-cycle admission wait signal-driven. Each turn of the wait listens for the first signal that can change its answer: its own presence's wake, the holder's or the waiter ahead's exit, the holder's lease expiry, or abort. Process presence never keeps a process alive. Its listening server, its held connections, and the exit-wait connection and retry timer are all unreferenced, so a resident's waits cannot hold the resident open. The abort deadline of `lervo upgrade --apply` comes from `AbortSignal.timeout`, whose timer is unreferenced too.

Only two kinds of turn armed a referenced timer: a turn behind a holder, which arms the holder's exact lease expiry, and a turn that falls back to the retry delay. A turn with a free slot and a live waiter ahead armed none. In a process whose only work is the wait, the event loop then had nothing to run, and Node ended the process with exit code 13 for the unsettled top-level await. No receipt and no failure code were written.

On 2026-12-22 at about 02:42Z, while v0.105.1 was being installed, the `lervo` repository's `lervo upgrade --apply` printed the admission wait and ended about 5 seconds later without a receipt (pli_dc0dbde1). A child process that waits behind a live waiter on a free slot reproduces it: on `main` it prints the wait and ends with code 13.

## Decision

- **A wait turn holds its process until a signal ends the turn.** Each turn arms one referenced timer for the longest delay a Node timer takes (2^31−1 ms, about 24.8 days) and clears it when the turn ends. If that timer fires, the turn ends like any other signal and the waiter attempts again.
- **Process presence stays unreferenced.** The hold belongs to the wait, because the wait is the code whose caller awaits an answer. Presence connections serve residents too, and those must not keep a resident open.
- **The upgrade keeps its existing outcomes.** It is admitted, or after 15 minutes it fails with `knowledge_cycle_admission_wait_expired`, and the abort withdraws its waiter row.

## Consequences

- A process that only waits for admission stays alive until it is admitted or aborted, whatever signal the turn waits on.
- A resident's wait holds one more timer while it waits. The resident is alive anyway, so its lifetime does not change. The timer is not a poll. It fires only after about 24.8 days without any other signal.
- A turn waiting on a waiter ahead whose presence this host cannot judge still has no signal for that waiter's exit. It ends at its own wake, at the abort, or when the hold fires, and the `process_exit_wait_unavailable` attention says so.

## Verification

- `packages/repository-knowledge-runtime/test/full-cycle-admission-hold.test.ts` puts a live waiter ahead on a free slot and waits in a child process. The child stays alive for 1 second after it prints the wait, and it is admitted once the waiter ahead departs. With a 2-second deadline it ends with `knowledge_cancelled` after the deadline, with exit code 0. On `main` both tests fail: the child ends with exit code 13 right after the wait starts.
- Installed acceptance: after the release that carries this ADR, an upgrade on the Mac that prints the admission wait ends with a receipt or a failure code.
