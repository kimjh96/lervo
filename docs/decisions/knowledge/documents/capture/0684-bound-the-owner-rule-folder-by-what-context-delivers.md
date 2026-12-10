# ADR-0684: Bound the owner-rule folder by what context delivers

Status: `accepted`
Decision date: 2026-11-30
Amends: [ADR-0620](../../repository/0620-bounded-role-based-document-layout.md) (capacity of a generated projection)
Amended by: [ADR-0819](0819-bound-owner-rule-delivery-by-bytes-not-by-a-count-of-64.md) (context no longer refuses rule 65; the folder follows the context-quality obligation bound, which is the instruction catalog bound of 4096)
Related: [ADR-0683](0683-park-an-owner-rule-the-document-layout-refuses.md), [issue #762](https://github.com/kimjh96/lervo/issues/762), [issue #755](https://github.com/kimjh96/lervo/issues/755)

## Context

ADR-0683 stopped the retry cost, but it did not land the rules. In `axli`, `docs/instructions/generated/` holds 32 owner rules. The layout refuses each further rule with `document_directory_file_capacity_exceeded`, because 32 direct documents is the ADR-0620 default for an authored directory. Eleven accepted owner rules have therefore never reached a session.

ADR-0620 sets 32 for directories that people write and browse. A generated projection must instead declare a finite output count, depth, and pruning rule in its generator contract. The owner-rule folder already has all three:

- Context delivers at most 64 rule files. A 65th fails discovery with `instruction_catalog_overflow` (`MAXIMUM_GENERATED_INSTRUCTIONS` in `packages/context/src/instruction-sources.ts`).
- The folder holds `rule_<24 hex>.md` files only, with no subdirectories.
- A rule that replaces an older rule in the same scope deletes the older file ([ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md)).

## Decision

The layout bounds `docs/instructions/generated/` by its generator contract. Its direct-document limit is `MAXIMUM_GENERATED_INSTRUCTIONS` (64), whatever the repository default is. Its child-directory limit stays at the repository default.

- **Where it applies.** `withGeneratedInstructionCapacity` in `@lervo/repository-knowledge` adds a `generated_reference` override for the folder. Every layout evaluation uses it: `evaluateCurrentRepositoryDocumentLayout`, the layout-move capacity hold, and the capacity hash that parks convergence batches and owner rules.
- **Repository policy can only narrow it.** An override for the folder in `.lervo/knowledge/document-layout.yaml` sets its limit up to 64. A larger value, or a repository default above 64, is held at 64. No repository policy file needs rewriting.
- **Why 64.** It is the most rules context can deliver. A higher layout limit would admit a rule file that breaks discovery for every rule. A lower one would refuse rules that context could still deliver.

Upgrading changes the capacity hash, so the rules ADR-0683 parked are retried on the first cycle without waiting for the hour.

### Failure meaning

A rule past 64 is still refused with `document_directory_file_capacity_exceeded`, now naming the limit of 64. It stays parked and visible in attention, as ADR-0683 specifies.

## Consequences

- `axli`'s eleven rules fit: 32 + 11 = 43 of 64.
- The bound stays finite. Growth past 64 needs a structural change: generated rules in more than one directory, with context discovery reading all of them. That change moves stored paths, so it needs its own decision. It is tracked as a plan item from #762.

## Verification

- `packages/repository-knowledge/test/generated-instruction-capacity.test.ts` refuses rule 65 when the repository default is 100 and when the folder's own override is 100, and keeps a narrower override.
- `packages/repository-knowledge/test/document-layout-enforcement.test.ts` fills the folder with 32 rules. It checks that eleven more are bounded, that rule 65 is refused with limit 64, and that an authored sibling folder keeps the limit of 32.
- `apps/cli/test/instruction-candidate-owner-apply.test.ts` now fills the folder to 64 before it expects the ADR-0683 refusal and parking.
