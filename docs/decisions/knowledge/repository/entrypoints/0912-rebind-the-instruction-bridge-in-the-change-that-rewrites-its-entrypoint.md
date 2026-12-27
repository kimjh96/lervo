# ADR-0912: Rebind the instruction bridge in the change that rewrites its entrypoint

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0195](../0195-reviewed-document-content-normalization.md) (what an apply leaves of the bridge record)
Related: [ADR-0185](../0185-profiled-provider-instruction-bridge.md), [ADR-0872](0872-plan-the-instruction-bridge-after-migration-creates-agents.md), [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), [ADR-0449](../canonicalization/0449-synchronize-integration-target-with-working-branch.md), [ADR-0530](../../maintenance/0530-keep-background-knowledge-moving-past-divergent-targets.md), `pli_1d310a0ff9768ea21de21da7`, `pli_05db0314959dbddcacda020d`

## Context

The instruction bridge record binds the exact bytes of `AGENTS.md` and `CLAUDE.md`. ADR-0195 let a normalization apply leave that binding stale until a later bridge stage, and Lervo's own lint tolerated `instruction_bridge_binding_stale` for that time.

Background convergence runs the repository's verification suite inside the apply. This repository's suite checks the same binding and tolerates nothing, so an apply that rewrote `AGENTS.md` could not pass it.

On the installed Mac (CLI 0.105.7), the first normalization apply in the retained event history failed this way at 2026-12-23T10:30:04Z. The batch held three approved documents. The command `repository-docs` exited 1 because the record still named the old `AGENTS.md`, and all three were rolled back. `AGENTS.md` is first among the 1,361 pending paths, so a new round starts with it again. The count of pending documents rose from 1,341 to 1,361 in the 14 hours before.

Canonical integration has the same defect. It applies its drafts to the live checkout and then lints it, so an approved `AGENTS.md` draft in a repository with a bridge record always rolls back with `instruction_bridge_binding_stale`. A test reproduces this. Such drafts are rare but real: the retained stage evidence of eight repositories holds about four distinct `AGENTS.md` drafts (one in one repository, three in another) and none for `CLAUDE.md`. Two more repositories could not be read. The single one was approved, and its integration ended with `knowledge_verification_failed` on 2026-10-12. Whether the stale record caused that failure is unknown.

## Decision

- A change that rewrites a bridge entrypoint carries the bridge record rebound to the new bytes. `rebindInstructionBridgeRecord` is the one function that computes it. It changes only the two content hashes. The hash of the managed block stays, so lint still refuses a change that alters the block.
- `createDocumentNormalizationPlan` adds the rebound record to its writes and binds it in the plan hash. Neither the background apply nor `lervo knowledge normalize` tolerates a stale binding any longer.
- A settled-output commit takes the record with its entrypoint. When the record also binds an uncommitted developer edit, the entrypoint and its normalization record wait, because either one alone would commit a stale binding.
- Under store authority, harvest keeps the record and its entrypoints in one version. A writer that changes an entrypoint alone, such as a freshness apply, does not rebind the record, so harvest adds the rebound record to that version. A declined entrypoint is not proposed, and its record then binds the committed bytes. The base of the view rebinds the record to the entrypoint bytes that the base holds, so a pending proposal for `AGENTS.md` does not make the view stale.
- The store can hold a proposal for the record that is wrong or missing: the `AGENTS.md` proposal was declined, a commit wrote another `AGENTS.md`, or an earlier version proposed `AGENTS.md` alone. The view registration keeps the path of every record the base rebound, and the next harvest settles each one. It withdraws the proposal when the rebound record equals the committed one, and stores or rewrites it otherwise. A record proposal that a session declined with the same content is not stored again. Without this, the rebound base would hide the difference, and applying what the store holds would write a stale binding.
- A canonical integration draft that rewrites an entrypoint carries the record twice: in the commit of its Git workspace, before the verification suite runs there, and in the durable apply to the live checkout. The writer and integrator assignments include the record's path, because a sealed commit may change only assigned paths.
- The integration ref then holds a record that the working branch may not have yet. Target synchronization recognizes it by derivation: its bytes equal the base's record rebound to the entrypoints on the ref, and at least one of those entrypoints changed. Any other difference in the record stays a divergence. When a discarded draft returns an entrypoint to its earlier bytes, the record follows in the same commit. The disposition ledger gets no entry for the record.

### Alternatives

- Skip `AGENTS.md` in normalization. Rejected: it hides the document instead of fixing the binding, and `CLAUDE.md` would need the same exception.
- Tolerate the stale binding in the repository's check. Rejected: the check exists to refuse that state, and other repositories bring their own suites.
- Run the bridge stage right after the apply. Rejected: the suite runs inside the apply, before any later stage.

## Failure and privacy

No event, state, or failure code is added. A record that cannot be parsed, or whose entrypoint is missing, is left as it is. Lint reports it, or a changed managed block, and the apply rolls back with its existing code. The record holds paths and hashes only.

## Consequences

- An approved rewrite of `AGENTS.md` no longer rolls back its batch for this reason. Whether typecheck and tests then pass in the installed product, and whether the pending count falls, is unknown until measured there.
- A person or agent who applies an `AGENTS.md` proposal together with edits of their own still updates the record. `pnpm docs:check` names the hash.
- An approved canonical integration draft for an entrypoint no longer rolls back for this reason. No such draft has run on an installed build with this change, so its effect there is unknown.

## Verification

- `packages/repository-knowledge/test/instruction-bridge-rebinding.test.ts`: one apply writes both files, a refused apply restores both, a plan that rewrites no entrypoint carries no record, and only a valid record whose entrypoints exist and changed is rebound.
- `packages/repository-knowledge-runtime/test/instruction-bridge-settlement.test.ts`: commit selection and harvest grouping.
- `packages/repository-knowledge-runtime/test/knowledge-store-view-bridge.test.ts`: the record proposed with an `AGENTS.md` that changed alone, added to a stored `AGENTS.md` proposal that lacks it, and kept out when either proposal was declined; the base of the view with a pending `AGENTS.md` proposal; and the record's own proposal after that proposal is declined or another `AGENTS.md` is committed.
- `packages/repository-knowledge-runtime/test/canonical-integration-bridge.test.ts`: an approved entrypoint draft reaches the ref and the live checkout with its record, and another document's draft carries none. The entrypoint cases failed before the change.
- `packages/repository-knowledge-runtime/test/integration-target-bridge.test.ts`: synchronization with a rebound record on the ref, a record that someone else changed, and discarded entrypoints.
- Trial on 2026-12-23: the refused candidate's outputs were written to a working tree of this repository. `docs:check` passed with the rebound record and exited 1 without it. This is not an installed result.

## Rollout

The change ships in the next CLI. The refused obligation is retried after a Lervo change. After installation, compare the pending count with 1,361 and read the outcome of `normalization_apply` from the stage events.
