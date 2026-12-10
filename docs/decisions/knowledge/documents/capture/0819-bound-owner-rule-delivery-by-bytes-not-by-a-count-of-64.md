# ADR-0819: Bound owner-rule delivery by bytes, not by a count of 64

Status: `accepted`
Decision date: 2026-12-11
Amends: [ADR-0684](0684-bound-the-owner-rule-folder-by-what-context-delivers.md) (why the owner-rule folder holds 64)
Related: [ADR-0659](../../semantics/0659-bound-review-instructions-by-bytes-not-by-count.md), [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), [ADR-0719](../../store/0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md)

## Context

The Lervo store on the Mac holds 67 active owner rules. The convergence view (ADR-0687) writes every one of them into `docs/instructions/generated/` in its tree. `generatedInstructionPaths` refused any folder with more than 64 rule files (`MAXIMUM_GENERATED_INSTRUCTIONS`) with `instruction_catalog_overflow`. Every background assessment loads its required instructions from the view tree, so every assessment failed with `review_context_unavailable`.

On v0.99.0, the stage evidence written at 05:25 and 05:51 KST on 2026-12-11 shows this cause. Over the hour after that release was installed, normalization debt stayed at 1,239. Its baseline was 1,177.

The same count was refused in three more places:

- `storeOwnerRuleSources` refused more than 64 store rules. Under store authority, applied owner-rule reports were therefore `unavailable`.
- `packInstructionSources` threw on more than 64 sources.
- The instruction preparation report schema capped every count at 64.

Those checks bounded a count, but the packer already bounds by bytes. Under `maximumBytes` it packs whole rules, then reports each rule it leaves out in `omittedCount` with `instruction_capacity_insufficient`. The review context also bounds required instructions by bytes. It stops and names the largest rule when they exceed `MAXIMUM_CONTEXT_BYTES` (ADR-0659). A count of 64 added no protection that these bounds lack. Its only effect was to refuse every rule once the 65th was accepted.

## Decision

Bytes, not a count of 64, bound what context delivers.

- **One catalog bound.** `MAXIMUM_INSTRUCTION_CATALOG_ENTRIES` (4096), in `packages/schemas/src/instruction-preparation-report.ts`, is the only count that fails a catalog with `instruction_catalog_overflow`. Each of the following reads it:
  - discovery of the folder's directory entries
  - `storeOwnerRuleSources`
  - the packer's input bound
  - the report schema's counts
- **Delivery past the bound is reported.** A rule that does not fit the preparation byte bound is counted in `omittedCount` with `instruction_capacity_insufficient`, never shown as delivered.
- **The review context is unchanged.** It already takes every applicable rule up to `MAXIMUM_INSTRUCTION_DOCUMENTS` (256) and `MAXIMUM_CONTEXT_BYTES`.
- **The folder keeps 64, for a stated reason.** One context-quality observation carries at most `MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS` (64) obligations, one per instruction source, in `packages/schemas/src/context-quality-plan.ts`. `readRepositoryQualitySnapshot` refuses a larger catalog by that constant. `withGeneratedInstructionCapacity` holds the folder at that constant, so the layout does not admit a rule file that the quality observation would refuse. This replaces ADR-0684's reason, "context delivers at most 64". The limit and its layout behavior do not change.

### Failure meaning

- `instruction_catalog_overflow` now means more than 4096 entries in one catalog.
- A repository folder or a store with 65 to 4096 rules is discovered, reviewed, and prepared.
- A rule that does not fit the byte bound is reported as omitted.

## Consequences

- Background assessment and canonical review load their instructions again on the Mac, with 67 rules in the view tree.
- Applied owner-rule reports under store authority count every store rule, instead of reporting `unavailable`.
- The context-quality observation still refuses more than 64 instructions. Under store authority with 67 rules, it fails before it records. Sizing that contract past 64 is a separate change, tracked as one follow-up plan item:
  - obligations, sections, and coverage counts in `context-quality-plan.ts`
  - `validateQualitySections`
  - the evidence budget in `repository-quality-evidence.ts`

  When it lands, the folder capacity follows the new bound.

## Verification

- `packages/context/test/instruction-scope.test.ts` packs 65 rules and exactly 4096, and refuses 4097.
- `packages/repository-context/test/applied-instruction-context.test.ts` checks these cases:
  - 65 folder rules are prepared in full.
  - 65 rules under a small byte bound are reported as omitted.
  - 4097 folder entries fail as `instruction_catalog_overflow`.
  - 67 store rules are prepared.
  - 4097 store rules fail as `instruction_catalog_overflow`.
- `packages/repository-context/test/knowledge-review-context.test.ts` gives the reviewer all 65 rules and the `AGENTS.md` chain.
- Restoring the 64-file refusal in `generatedInstructionPaths` fails three of these tests.
- `generated-instruction-capacity.test.ts`, `document-layout-enforcement.test.ts`, and `instruction-candidate-owner-apply.test.ts` still refuse rule 65 at the folder. They now read the limit from `MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS`.
