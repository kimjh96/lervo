# ADR-0909: Apply freshness edits in the store view beside queued convergence

Status: `accepted`
Decision date: 2026-12-23
Amended by: [ADR-1184](answers/1184-settle-stale-documents-one-after-another-while-a-turn-has-calls.md) (a reserved turn settles findings one after another)
Amends: [ADR-0463](../0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md) (when a verified edit may apply), [ADR-0493](../../maintenance/0493-schedule-knowledge-maintenance-by-ready-work-and-safe-effects.md) (what the reserved preparation may do), [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (user-owned edits in a store view)
Related: [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (an apply in the view is a proposal), [ADR-0852](../../store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (back links apply beside queued work), [ADR-0465](../0465-commit-settled-knowledge-documents-at-batch-boundaries.md) (batch boundaries)

## Context

Freshness applied a verified edit only while convergence was parked: `idle`, `current`, `waiting_authority` or `attention_required`. The reason was the commit. A freshness commit moves `HEAD`, and inside an ADR-0465 batch it would invalidate the stage that batch had queued.

Under `store` authority there is no such commit. The edit applies in the knowledge store view, and harvest carries it to the store as a document proposal. The gate stayed, so a repository with a standing backlog never applied anything. On this Mac, `lervo` and `argo` ran 82 worker cycles after 2026-12-22T15:00Z and applied no edit. Every third cycle still paid for observation and drafting.

A second cause lay behind the first. A user-owned edit in the view was meant to become a proposal (ADR-0687), but the state it was given after drafting ignored the view. It became `suggested`, which spends no cross-check, and the apply step reads only `verified`. Of 54 candidates in the `lervo` view on 2026-12-23, 28 were applied. All 28 were mechanical back links, and none was an edit a model had written.

## Decision

1. **One gate per write authority.** `documentWriteMayLand` in `freshness-convergence-gate.ts` answers whether a document write may land beside convergence. Under `repository` authority it still waits until convergence is parked. Under `store` authority it waits only while a stage is `running` or its transaction is in `recovery_required`. Back links and freshness edits ask the same function.
2. **The reserved cycle applies in the view.** The step that runs on every third cycle applies what it verified when the gate allows it. It only prepares when a stage is in flight, when the last convergence state is unknown, and always under `repository` authority.
3. **A candidate says where its user-owned bytes go.** A candidate made in a store view records `userOwnedBytes: "proposed"`. Its user-owned hunks then take the agreeing rounds ADR-0561 sets for them, and apply in the view after those agree. Without the field, user-owned bytes stay a suggestion, as AGENTS.md invariant 5 requires in a checkout.
4. **No suggestion is an end in a view.** An open candidate stored in a view before this decision gains the field. A suggestion reopens whether or not it has the field: a version before this decision returns a proposed candidate to `suggested` and keeps the field, so after a rollback and an upgrade the edit continues from the checks it already has. One that was never cross-checked kept no check input, so it is superseded and drafted again. The stage fence includes the field, so an unchanged repository does not skip this.

## Rejected

- **Raise the freshness budget or its share of cycles.** Nothing could apply whatever was spent.
- **Drain the backlog first.** Another record does that, but correct documents should not wait for it.
- **Open the gate for repository authority too.** That would commit inside a batch.
- **Apply user-owned edits in the view without a cross-check.** A proposal still reaches every later reader of the store.

## Consequences

- A backlog no longer keeps a verified edit out of the store. The checkout and the repository's `HEAD` are not written.
- User-owned edits in a view now spend cross-check calls inside the existing daily budget.
- An apply beside a convergence batch that is still moving costs that batch one repeated turn: a review probe applied its document on turn 5 instead of 4.
- One candidate is admitted per reserved cycle, as before. This decision does not raise that rate.
- The installed product has not shown an applied edit yet. That count is the measure of this decision.

## Verification

- `freshness-store-view-apply.test.ts`: an edit applies in the view after two agreements, a disagreement writes nothing, a stored suggestion is drafted again and applied, an agreed edit that a rollback returned to a suggestion applies, and the reserved cycle applies or prepares by authority and convergence state.
- `freshness-convergence-gate.test.ts` and `document-freshness-cross-check.test.ts` hold the gate and the candidate states.
