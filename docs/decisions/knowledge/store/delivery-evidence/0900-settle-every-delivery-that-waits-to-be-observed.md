# ADR-0900: Settle every delivery that waits to be observed

Status: `proposed`
Decision date: 2026-12-23
Amends: [ADR-0687](../0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (how `injected` is observed)
Related: [ADR-0898](0898-link-each-observed-turn-to-its-knowledge-deliveries.md) (what a turn shows of its deliveries), [delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#observing-injection-and-use), [turn knowledge use](../../../../specifications/execution/events-and-privacy/terminal-observations/turn-knowledge-use.md), pli_19d055e327d89d16434c2676

## Context

A delivery proves what Lervo sent. `knowledge.delivery.observed` says what the provider's transcript shows the model received. Many deliveries never got one, though later deliveries of the same session did.

In this project's store, from 2026-12-21T21:50Z to 2026-12-22T21:50Z, 1,032 of the 2,794 deliveries that carried a rule in full had no observation:

| Cause                                                                                 | Deliveries  |
| ------------------------------------------------------------------------------------- | ----------- |
| A held call. Its reason was taken not to be context, so it was never kept to observe. | 934         |
| A launch. Its rules went into the system prompt, which no transcript shows.           | 47          |
| Kept to observe, then lost.                                                           | 51 of 1,183 |

Of the 51 lost, 46 match the limit of 16 waiting deliveries per session, which dropped the oldest. The other 5 came within 3 seconds of another hook of the same session. That fits two hooks writing the one session state file over each other, but no record proves it.

The first cause rested on a wrong belief. Claude Code gives the model a held call's reason as that call's failed result, and writes it to the transcript with a `toolDenialKind`. All 2,422 held calls read from transcripts of versions 2.1.337, 2.1.353, and 2.1.354 had that one shape.

## Decision

**Each delivery to observe has its own file.** The hook writes it under the checkout's delivery state before it records the delivery, and the observer removes it once it is settled. Nothing else changes a file, so two hooks never overwrite each other's, and a long turn loses none.

**A held call is observed too.** The adapter reads the reason from the refused call's result. Only a result with a `toolDenialKind` that starts as a pre-tool hook's does counts, so a command that printed the same words proves nothing.

**Every waiting delivery ends with a record.** It is settled once the transcript has grown past it. After a day without that, its rules are recorded as `unknown`.

- Only what the transcript shows after the delivery's own place counts, so an earlier delivery of the same text does not stand for it.
- The transcript is read whole from the earliest waiting delivery, 16 MiB at a time. Before, a read stopped at 16 MiB.
- A missing transcript waits out its day. One that exists and does not read is also kept as the `session` step's failure.
- The order is the record, the session's delivered set, then the file. A run that fails between them leaves the delivery to the next run, which does not record it twice.

**The turn's report names what can never be observed.** A delivery from a provider whose transcript Lervo cannot read shows `delivery_not_observable`, not `not_observed_yet`.

No event schema changes. A delivery that waited out its day is recorded as `unknown`, and `transcript_unmatched` covers it.

## Rejected alternatives

- **Raise the limit of 16.** A longer turn still loses some, and the shared file still loses to a second hook.
- **Lock the session state file.** Hooks answer within a deadline, and a lock would make parallel calls wait for each other.
- **Match a held call's words anywhere in the transcript.** A command can print a rule's text, which is not what the hook gave.
- **Drop a delivery that waits too long.** It would be missing with no reason, which is the defect.
- **Add a reason field to the event.** It needs a new event schema, and the report's reasons and the kept failures already tell the cases apart.

## Consequences

- A launch still has no observation, and ADR-0898 leaves it out of a turn.
- At most 2,048 deliveries wait per checkout. Only an observer that keeps failing or never starts reaches that. The oldest are then dropped, and stay without an observation.
- A waiting file that does not read names no delivery to record. It is kept as a failure, and removed after a day.
- A waiting file is not synced to disk, so a power cut can lose it.
- Deliveries that wait in the old session state when this ships are not carried over, and stay without an observation.
- A failure to read a transcript stays shown until a later run succeeds or finds nothing waiting, even after its delivery is settled.
- Another session's `Stop` can run the observer while this session's transcript has grown by an unrelated line but does not hold the context yet. The rule is then `unknown` and is sent again. This was so before.

## Verification

- **Tests.** `terminal-knowledge-observation.test.ts` covers held calls, a turn of 20 deliveries, two hooks at once, two deliveries of one answer, a transcript that is gone, still, or unreadable, and a waiting file that does not read. `terminal-knowledge-transcript.test.ts` covers reading in pieces, `terminal-knowledge-pending-observations.test.ts` the files and their limit, `knowledge-observer-steps.test.ts` a run that fails between two steps, `session-prompt-hooks.test.ts` that a launch waits for nothing, and `knowledge-reading.test.ts` in the Claude adapter the held call's record. Each of 24 mutations of these decisions fails at least one test.
- **Installed day.** On the first full UTC day after a release that carries this record, count the deliveries without an observation by the causes above, against the 1,032 of 2,794.
