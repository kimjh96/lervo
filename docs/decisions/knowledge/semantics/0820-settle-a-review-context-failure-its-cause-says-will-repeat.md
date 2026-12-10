# ADR-0820: Settle a review context failure its cause says will repeat

Status: `accepted`
Decision date: 2026-12-11
Amends: [ADR-0818](0818-retry-a-review-context-that-could-not-load-and-names-no-document.md) (which review context failures retry), [ADR-0600](../maintenance/0600-rewind-an-obligation-whose-own-commits-were-undone.md) (which requeued stages carry their attempts)
Related: [ADR-0675](../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md)

## Context

ADR-0818 classifies a `review_context_unavailable` failure that wraps a cause and names no document as `review_context_load_failed`. That failure retries four times, then settles with a reevaluation six hours later. The rule assumes that a wrapped failure without a document came from the host.

The assumption does not hold. Instruction discovery throws `instruction_catalog_overflow` when the repository holds more instruction sources than the catalog supports (ADR-0819). It throws `required_rule_unresolved` when an instruction's conditions conflict, and the document registry throws `document_layout_conflict` when both registry layouts exist. None of them names a document, and each repeats on every attempt at the same snapshot. ADR-0818 retried them as if the host had caused them.

Two defects in the owner loop then kept such a failure from reaching attention:

- **The retry limit counted only the current delivery.** The owner compared `delivery.attemptCount` with the limit, so attempts carried by a requeued record did not count.
- **A foreground yield reset the count.** While a turn runs, a stage settles as `waiting_authority` with `knowledge_foreground_yield` (ADR-0675). When the wait ended, the owner requeued the stage with no prior attempts, because only a `stale` stage carried them (ADR-0600). The workstream for pli_f2a09582 observed 119 assessment records with that wait after 2026-12-08. A failure that returned between turns therefore started its count again after each yield and never settled.

Each reschedule also stores only the normalized code in the outbox row. During retries, the cause was visible nowhere, and once yields reset the count, it was never recorded.

## Decision

- **The raising module declares whether a failure repeats.** `ContextPreparationError` and `LervoProjectError` carry `contentBound`, taken from an exhaustive table over their codes, next to the code union. A failure is content-bound when it follows from the repository's bytes or the caller's input, so it repeats at the same snapshot. A read that failed or raced a write, a manifest that `lervo upgrade` is rewriting, and a stale plan are not.
- **The original cause decides.** The classifier keeps `review_context_unavailable`, with no retry and no reevaluation, when the deepest cause in the chain has `contentBound: true`. It reads the declaration, not the code, so a new code is classified where it is defined. A content-bound error that wraps an I/O error is not the deepest cause, so the I/O error still retries.
- **The settled record names the cause.** A settled `review_context_unavailable` record carries the identifier-shaped `code` and `name` of the deepest wrapped cause, as `review_context_load_failed` already does. A failure that wraps nothing carries nulls.
- **The retry limit counts carried attempts.** The owner compares delivery attempts plus carried attempts with the code's limit, and computes the backoff from the same count. Status reports that count.
- **A wait spends no attempt, and the count survives it.** A stage settled as `waiting_authority` records the attempts it had before the attempt that waited. When the wait ends, the requeued record carries that count, as a `stale` requeue already does.
- **The outbox row keeps only the code.** Its failure field is a short machine-readable code without secrets. The cause goes to the settled record and the private stage evidence. With the count preserved, a repeating failure reaches that record within its retry limit.

## States, privacy, and failure meaning

- `ContextPreparationError.contentBound` and `LervoProjectError.contentBound` (boolean): whether retrying at the same snapshot repeats the failure. They add no message content and no path.
- The stage failure record for `review_context_unavailable` gains `cause: { code, name }`, with each field null unless it is identifier-shaped. The record stays in content-addressed storage, like the record for `review_context_load_failed`.
- A `waiting_authority` stage record's `attemptCount` now counts failed attempts only. Records written before this decision counted the waiting attempt too, which adds at most one attempt to a stage that resumes from such a record.
- No event type, public code, or state is added.

## Consequences

A catalog overflow, an unresolved instruction condition, or a registry layout conflict settles at its first attempt as content-bound `review_context_unavailable`, names its original cause, and waits for the repository to change. A transient load failure still retries, but foreground turns between its attempts no longer reset its count, so a repeating one reaches attention within four failures. Turns that keep yielding never exhaust a stage.

A stage requeued after a wait or as stale may settle sooner than before, because its earlier failures now count toward the limit.

Other modules whose errors reach a review context (the knowledge policy and the knowledge query) do not declare `contentBound` yet, so their wrapped failures keep ADR-0818's retry. A module adds the declaration when its failures are observed to repeat.

## Verification

- `knowledge-convergence-failure.test.ts`: real `instruction_catalog_overflow` and `required_rule_unresolved` context errors, and a real `document_layout_conflict` project error, each wrapped once, normalize to `review_context_unavailable`, with no retry and no reevaluation. The overflow's settled record names `instruction_catalog_overflow` and `ContextPreparationError`, and has no `reevaluateAt`. A one-level wrap of `EBUSY`, a content-bound error that wraps `EIO`, `document_changed_during_read`, and `not_initialized` still normalize to `review_context_load_failed`.
- `knowledge-convergence-owner.test.ts`: load failure, load failure, foreground yield, load failure, then load failure settles as `attention_required` with `review_context_load_failed`. The wait records `attemptCount: 2`, and the resumed retry reports `attemptCount: 3` of 4. Twenty consecutive yields followed by an admitted run reach `idle`.
- Mutations, each caught by those tests: carrying attempts only for `stale`, recording the waiting attempt, comparing the limit with `delivery.attemptCount`, ignoring `contentBound`, and omitting the cause from a `review_context_unavailable` record.
