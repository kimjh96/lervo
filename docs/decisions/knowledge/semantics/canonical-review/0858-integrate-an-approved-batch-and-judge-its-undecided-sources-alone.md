# ADR-0858: Integrate an approved batch and judge its undecided sources alone

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0479](../0479-park-rejected-semantic-candidates-and-settle-opaque-assets-by-the-delegation-suite.md) (where the cursor goes after an approved batch), [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (what a `needs_review` source does to its batch), [ADR-0852](../../store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (how canonical upkeep is measured)
Amended by: [ADR-0904](0904-assess-a-document-by-the-bytes-an-approved-integration-left.md) (a held source that an integration rewrites is held by its new bytes), [ADR-0958](../normalization/0958-take-turns-between-canonical-assessment-and-normalization.md) (normalization takes a turn after every canonical workset, so the canonical pass no longer ends first)
Related: [ADR-0847](0847-carry-canonical-review-progress-to-the-obligation-that-supersedes-it.md), [baseline evidence](../../../../evidence/quality/owner-discipline-baseline-2026-12-18.md), pli_01e2c1161686186ed2ec5410

## Context

ADR-0561 lets a source whose generator marked it `needs_review` regenerate once like any rejection, then park as Lervo debt. The code applied that rule to the whole batch: when any source in a batch was `needs_review`, `reviewCanonicalBaseline` rejected the batch even when the independent reviewer approved it (`packages/repository-knowledge-runtime/src/canonical-review.ts:123-127` before this change). Every other source in the batch then paid for one more assessment and review, then halving, then parking (ADR-0479).

The [baseline evidence](../../../../evidence/quality/owner-discipline-baseline-2026-12-18.md) records that since 2026-12-05, `canonical_review` finished 35 times: 6 approved and 29 rejected. 15 of the 29 rejected batches carry a `needs_review` disposition. The reviewer prompt also told the reviewer to reject "unresolved needs_review", so the reviewer and the code both rejected for the same source.

Normalization waits for the canonical pass over all sources, so normalization debt (1,284 on 2026-12-19) cannot fall while that pass is stuck. ADR-0852 measured canonical upkeep by that debt alone, which says nothing about whether the canonical pass is moving.

## Decision

### 1. An approved batch holds its undecided sources back

When the reviewer approves a batch and some, but not all, of its sources are `needs_review`, the batch is not rejected:

- **Integration.** The batch integrates. Its decided sources are recorded in `canonicalCoverage` and settle in the disposition ledger as before. A held source records nothing there; the ledger already skips `needs_review` decisions.
- **Cursor.** The cursor stops at the first held source instead of moving past the batch, so it never moves backward and never skips a held source. The stage data names the held sources by path and content hash in `canonicalHeldSources`.
- **Window.** `canonicalWorksetWindow` skips sources this obligation already settled, judges a held source alone, and stops a workset before the next held source.
- **Alone.** A held source judged alone is the whole batch. If its generator still cannot decide, the ADR-0561 path applies unchanged: one regeneration with the reviewer's rationale, then parking as `review_rejected` debt.
- **Successor.** A successor obligation carries held sources over unchanged bytes (ADR-0847); an edited held source is judged again with the others.
- **Target parking.** When the batch parks at its targets, the same rule decides the cursor and the held sources (`canonical-target-parking.ts`).

A batch whose sources are all `needs_review`, and a batch the reviewer rejects, take the rejection path as before. A rejection retained across an upgrade (ADR-0435) is reused as recorded.

The reviewer prompt no longer asks for a rejection because a `needs_review` source exists. It asks the reviewer to judge the other dispositions and drafts on their own and to reject a draft or disposition that relies on a `needs_review` source.

The decision lives where the batch outcome is owned: `canonical-review.ts` decides approval, and `approvedCanonicalAdvance` and `canonicalWorksetWindow` in `canonical-isolation.ts` own the cursor and the window. No exception list or per-source case is added, and no check is weakened: an undecided source still settles nothing and still parks after its bounded regeneration.

### 2. Canonical upkeep is measured by the canonical pass first

The ADR-0852 measure for canonical upkeep changes to the targets below. No Lervo command reports these figures yet. Until one does, they are read for each UTC day with agents working on the installed build, from the disposition ledger and the integration stage records, and recorded under pli_01e2c1161686186ed2ec5410. The targets are:

- obligations whose canonical pass integrated at least one batch, against obligations opened, and integrated must be at least opened;
- canonical sources settled that day, from the disposition ledger;
- the canonical backlog (sources in the assessment scope that are neither settled nor parked), which must fall every day, with the projected date it reaches zero at the observed rate.

Normalization debt is not deferred without a bound. Once the canonical backlog reaches zero, normalization debt must fall below 1,284 within 24 hours. A day whose figures cannot be read is recorded as unknown, never as met. A command that reports these figures is decided separately, once reading them by hand under that record repeats.

## State, events, privacy, and failure meaning

- `canonicalHeldSources` is stage data: an array of `{path, contentHash}` for sources held back from an approved batch. It holds repository paths and hashes, never source bytes.
- No event type is added. The integration stage's existing `repository.knowledge.stage.recorded` event and its result artifact carry the cursor, the coverage, and the held sources.
- A held source that still cannot be decided alone parks with reason `review_rejected`, as ADR-0561 states. Nothing waits for the owner.

## Consequences

- A batch with one undecided source integrates its other sources after one review instead of at least two reviews, two assessments, and halving.
- A held source costs its own assessment and review, plus one regeneration when it is still undecided.
- The canonical pass reports progress before normalization can start, so a stuck pass is visible as a backlog that does not fall.

## Verification

- `canonical-rejection.test.ts`, "integrates an approved batch and judges its needs_review source alone before parking it": the batch `a, b, c, runtime` with `b` undecided is reviewed once and integrates `a`, `c`, and `runtime`; `b` is reviewed alone twice around one regeneration and then parks with 2 attempts. No workset is halved.
- `convergence-progress-carry.test.ts`, "keeps a held source over unchanged bytes and judges it alone in the successor (ADR-0858)": an unchanged held source is carried, an edited one is not, a workset stops before a held source, and a settled source is skipped.
- Reverting the approval condition, the alone window, the settled skip, or the carry each makes one of these tests fail.
- Not verified here: the daily targets in section 2. They are read and recorded on the installed build under pli_01e2c1161686186ed2ec5410; no test covers them.
