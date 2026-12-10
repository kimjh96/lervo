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
- **The context-quality observation reads the same bound.** It carries one obligation per instruction source, so `MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS`, in `packages/schemas/src/context-quality-plan.ts`, is `MAXIMUM_INSTRUCTION_CATALOG_ENTRIES`. Each of the following reads it:
  - the plan schema's obligations, sections, coverage counts, and missing rule IDs
  - `validateQualitySections`
  - `readRepositoryQualitySnapshot`
  - the evidence budget in `repository-quality-evidence.ts`

  Quality events record counts and hashes, not plans, so the larger bound adds no stored bytes.

- **The folder follows that bound.** `withGeneratedInstructionCapacity` holds the folder at `MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS`, so the layout never admits a rule file that the quality observation would refuse. `generatedInstructionFolderLimit` is the one place that computes the folder's limit, and the held-rule notice of #834 reads it too. A repository override can still only narrow the folder. This replaces ADR-0684's reason, "context delivers at most 64".

### Failure meaning

- `instruction_catalog_overflow` now means more than 4096 entries in one catalog.
- A repository folder or a store with 65 to 4096 rules is discovered, reviewed, prepared, and observed for context quality.
- A rule that does not fit the byte bound is reported as omitted.

## Consequences

- Background assessment and canonical review load their instructions again on the Mac, with 67 rules in the view tree.
- Applied owner-rule reports under store authority count every store rule, instead of reporting `unavailable`.
- The context-quality observation records with 67 store rules, instead of failing as `unavailable` before it records.
- Under the default document policy, the repository total (`maxRepositoryDocuments`, 4096) binds before the folder does. An owner rule refused by that total is shown in capture attention with `document_repository_capacity_exceeded` and its attempts, but without the #834 held-rule wording, which names the folder's limit only.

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
- `packages/repository-context/test/quality-observation-rule-count.test.ts` observes 67 store rules. They become 67 obligations, all loaded, when the bytes fit. When the bytes do not fit, more than 64 are reported missing. One rule past the bound leaves the observation `unavailable`. Restoring the bound of 64 fails the first two tests.
- `generated-instruction-capacity.test.ts` and `document-layout-enforcement.test.ts` refuse the rule past `MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS` at the folder.
- `instruction-candidate-owner-apply.test.ts` narrows the folder through a repository override and checks the hold, the retry, and the #834 notice at that narrowed limit.
