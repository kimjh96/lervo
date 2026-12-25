# ADR-0864: Name why each unprobed provider candidate was skipped

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0849](0849-close-the-admission-probe-budget-by-time.md) (what the projection and the `provider_not_admitted` finding show while the budget is spent)

## Context

Provider admission writes one observation per detected candidate to `.lervo/state/knowledge/provider-clis.json`. A candidate that resolution did not probe got `admitted: false` with `reason: null`. Five different causes wrote that same value: a provider pause, an admission-probe budget that refused the reservation, a delegation that excludes the provider, a cached-only observer, and an earlier candidate that was already admitted.

`providerCliFindings` skipped every not-admitted candidate whose reason was null. The `provider_not_admitted` finding for a waiting projection had a null detail. ADR-0849 says that while the budget is spent, "the `provider_not_admitted` attention finding names it", but nothing named it. The CLI instruction for a null detail said that no allowed provider passes the no-capability contract, which is false for a spent budget.

On the owner's Mac, from 2026-12-19 to 2026-12-21 the admission-probe budget was spent every day (lervo 6, 8, and 8 of 8; argo 8 and 8; axli 8, 8, and 8). After 2026-12-21T11:34:59Z every probe was refused. Convergence on `lervo` waited about 12 hours with `provider_not_admitted`, and the projection showed only `reason: null` (pli_01675b0d). Finding the cause took reading the event store and the host log.

## Decision

- **A skipped candidate carries a skip reason.** The projection contract adds `providerCliSkipReasons`: `provider_paused`, `probe_budget_spent`, `outside_delegation`, `cached_observer`, and `earlier_candidate_admitted`. A skip reason is valid only on a candidate with `admitted: false`. A probe's rejection reasons are unchanged. No event records a skip reason, because no probe ran.
- **Resolution picks one reason per skip, in this order:** the provider's pause, or the refusal that paused it during this resolution; a delegation that excludes the provider; a cached-only observer; an earlier admitted candidate. A refused probe names `probe_budget_spent` for `normalization_budget_exceeded` and `provider_paused` for an availability pause. The provider's later paths in the same resolution keep that reason.
- **A spent budget raises its own attention finding.** Each candidate with `probe_budget_spent` adds `provider_not_admitted` with the detail `<provider>:<version>:probe_budget_spent`. The other skip reasons add no finding of their own, and no skip adds `provider_cli_rejected`. A paused provider is already reported by its pause finding.
- **The waiting finding lists what it waits on.** When the projection is `waiting`, the `provider_not_admitted` detail lists each candidate as `<provider>:<version>:<reason>`, joined by commas. An admitted candidate outside the delegation shows `admitted`. If no candidate was detected, the detail is `none_detected`.
- **The bound of 32 findings never cuts the waiting finding.** Pause findings, a detection failure, and the waiting finding come first and are kept whole. Per-candidate findings fill the remaining room, with attention findings before `provider_cli_detected` and `provider_cli_admitted`. Before this rule, the waiting finding came last and was cut once about 15 candidates had a spent budget (pli_30515d4b).
- **The CLI instruction follows the detail.** A detail with `:probe_budget_spent` says that the budget is spent and that the first retry after its 24-hour window probes again. Any other detail is quoted in the generic instruction, which no longer claims that every provider failed the contract.
- **An older projection stays readable.** A `reason: null` on a not-admitted candidate is still valid. The waiting detail shows it as `unknown`.

## Consequences

- While the budget is spent, the projection and the attention finding both show `probe_budget_spent`, so the cause of a `provider_not_admitted` wait is readable without the event store.
- The projection, host records, and findings carry only fixed codes, provider names, and versions. They add no paths, environment values, or provider output.
- A host record from this build fails validation in a build without skip reasons. All hosts on the owner's Mac run one installed build, so this does not happen there.

## Verification

- `packages/repository-knowledge-runtime/test/provider-cli-probe-budget-window.test.ts` spends the real 8-call batch. The ninth retry's projection names `probe_budget_spent`, and its findings carry the budget finding and the waiting finding.
- `packages/repository-knowledge-runtime/test/provider-pause-reprobe.test.ts` names `probe_budget_spent` for both providers a denied reservation skips, and `provider_paused` for a provider paused until a known reset, in the projection and in the waiting finding.
- `packages/repository-knowledge-runtime/test/provider-cli-admission.test.ts` names `outside_delegation`, `earlier_candidate_admitted`, and `cached_observer`. It also checks the waiting detail for a delegation that excludes Claude, and `none_detected`.
- `packages/repository-knowledge-runtime/test/provider-cli-admission.test.ts` also gives `probe_budget_spent` to the second path of a provider whose refusal paused it, shows an old `reason: null` as `unknown`, and keeps the waiting finding and all 20 budget findings within 32 findings for 20 spent candidates.
- `packages/sync-contract/test/knowledge-convergence-host-record.test.ts` accepts a skip reason only on a candidate that was not admitted.
- `apps/cli/test/provider-admission-attention.test.ts` gives a spent budget its own instruction.
- Installed acceptance: on the owner's Mac, every not-admitted candidate in `provider-clis.json` that was not probed shows a skip reason instead of null, and a waiting `provider_not_admitted` finding lists its candidates.
