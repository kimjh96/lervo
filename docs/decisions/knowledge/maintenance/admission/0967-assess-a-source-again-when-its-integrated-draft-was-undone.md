# ADR-0967: Assess a source again when its integrated draft was undone

Status: `proposed`
Decision date: 2026-12-25
Amends: [ADR-0446](../../repository/canonicalization/0446-retain-integrated-dispositions-across-baseline-supersession.md) (when a `candidate` disposition stays settled), [ADR-0600](../0600-rewind-an-obligation-whose-own-commits-were-undone.md) (which input a rewound obligation restarts from)
Related: [ADR-0530](../0530-keep-background-knowledge-moving-past-divergent-targets.md), [ADR-0902](0902-open-another-obligation-when-a-repository-returns-to-superseded-bytes.md), [integrated draft evidence](../../../../specs/background-knowledge-convergence/runtime/reviewed-output-commits/integrated-draft-evidence.md), `pli_16fabf5f`

## Context

A `candidate` decision says that a source holds a requirement no document states. Its batch carries a draft that adds it. When that batch is integrated, ADR-0446 records the source as settled, and later baselines leave it out of assessment.

A supersession or a publication sync can reset the branch and undo the draft's commit. The requirement is then in no document, but the record still says the source is settled. The next baseline finds nothing to assess and settles `current`. The requirement is lost and the status says everything is up to date.

The complete stages were run against this case, with real normalization and lifecycle verification. The reset came after integration or after normalization, and either did or did not move the integration target back. In all 4 cases the requirement was gone, and the repository was recorded `current`.

ADR-0600 has a second gap. It restarts an undone obligation from its baseline input. Stage results are stored under the hash of their input, so the restarted stages found their earlier results and reported them again. The writer made no change and no provider was called.

`covered` decisions do not have this problem, because each one is checked against its quotes in the current documents. A `candidate` has no quote: the requirement was written by the draft.

## Decision

- **A candidate stays settled only while no document of its batch is back before its draft.** The ledger already holds the bytes each integrated draft replaced and wrote. It keeps them for each document in order, and looks for the newest place where the current bytes stood. A place before the draft means the draft was undone, and the source returns to assessment.
- **Any other bytes keep the source settled.** Bytes that no draft replaced or wrote come from a later edit or a reviewed normalization. They do not show that a requirement is gone.
- **After a baseline settles `current`, the owner's revert stands.** The same bytes can mean that the owner took a finished change back. A draft integrated before the last `current` record is not checked, so Lervo does not write it again.
- **A rewound obligation restarts from an input of its own.** The input is the baseline's with the number of the rewind added, so no earlier result matches it.

### Alternatives

- **Search the documents for the draft's text.** Normalization rewrites documents, so a requirement that is still there would often look missing.
- **Ask Git whether the integration commit is still an ancestor.** Lervo squashes and re-creates its commits, and root apply can leave the output uncommitted.
- **Delete stored stage results on a rewind.** They are evidence for records that remain in the history.

## States, events, privacy, and failure meaning

No event type, state, or failure code is added. The input that a rewind stores has one more private field, `stageData.obligationRewind`, a number from 1 to 3. A document that cannot be read says nothing about an undo, so its source stays settled as before.

## Consequences

- An undone requirement is generated, reviewed, and integrated again. This costs provider calls: one undone draft returns every candidate of its batch, because the contract does not say which draft carries which decision.
- A reset that keeps recurring still ends. With a reset after every integration, one test repository integrated the requirement 6 times across 3 obligations and then stopped with `knowledge_effect_undone_repeatedly`. That is more than the 4 of one obligation, because a returned source gives the next baseline another id. The test ran without the provider budget. With it, the work stopped earlier, after 5 integrations, with `normalization_budget_exceeded`.
- The ledger also reads `repository.knowledge.convergence.recorded` events. It still reads each event once per process. For each settled candidate since the last `current` record it reads the batch's documents.

Limits:

- A loss that was already recorded `current` is not repaired. It looks the same as an owner's revert.
- An undo that leaves other edits in the document is not seen, because the bytes match no recorded place.

## Verification

- `packages/repository-knowledge-runtime/test/rewound-canonical-integration.test.ts` runs every stage, undoes the integration, and expects the requirement back and the baseline `current`.
- `packages/repository-knowledge-runtime/test/integrated-draft-undo.test.ts` covers one and several undone drafts, a created document that is gone, a document that moved on, a later draft that wrote older bytes, and an owner's revert after `current`.
- `packages/repository-knowledge/test/knowledge-convergence-owner.test.ts` expects the stages of a rewound obligation to share no input with the run that was undone.

Nothing has been measured in an installed release.

## Rollout

The change reaches the Mac with the next CLI release and needs no migration.
