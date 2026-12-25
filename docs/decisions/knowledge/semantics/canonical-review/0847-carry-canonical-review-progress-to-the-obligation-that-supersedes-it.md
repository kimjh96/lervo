# ADR-0847: Carry canonical review progress to the obligation that supersedes it

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0479](../0479-park-rejected-semantic-candidates-and-settle-opaque-assets-by-the-delegation-suite.md) (where parked sources and the bounded canonical retry live)
Amended by: [ADR-0852](../../store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (a successor also carries a finished assessment), [ADR-0858](0858-integrate-an-approved-batch-and-judge-its-undecided-sources-alone.md) (a successor also carries held sources), [ADR-0920](../0920-let-normalization-pass-a-batch-it-cannot-apply.md) (a successor also carries the normalization cursor and rejections)
Related: [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0675](../../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md)

## Context

Background knowledge convergence in the `lervo` repository has not integrated a canonical workset since 2026-12-08T03:07Z, and no normalization stage has run since then. Normalization debt grew from 1,177 to 1,276 documents.

The project event store shows why:

- Every obligation since 2026-12-05 ended `superseded` with `source_bytes_changed`: 345 of 345. Discovery opens a new obligation whenever the repository bytes or the debt change, and the team changes the repository many times an hour. Between 2026-12-18T15:00Z and 2026-12-19T03:00Z, discovery opened 21 obligations.
- One review round takes far longer than that. A stage runs for about a minute, but while turns run it yields to them (ADR-0675), and the waits between stages last 30 to 60 minutes.
- ADR-0479 gives a rejected canonical workset one re-assessment with the reviewer's rationale, then halves it, then parks a single rejected source. The retry count, the halved span, and the parked sources all live in the obligation's stage data. Discovery opened every successor with empty stage data, so a supersession discarded them.
- The workset at the cursor's start (`AGENTS.md`, `apps/cli/README/knowledge.md`, and `docs/architecture/data-ownership-and-failure.md`) was rejected at offset 0 in six obligations between 2026-12-08T23:23Z and 2026-12-18T22:58Z. Each rejection was that obligation's first, so each obligation retried, was superseded, and handed the next one nothing. The workset was never halved and none of its sources was parked, so the cursor never passed it.

Parked sources already carried forward, but only through the `knowledge_sources_parked` dependency that an obligation records when it finishes everything else. An obligation that never finishes never records it.

## Decision

- **Discovery hands the superseded obligation's progress to its successor.** When discovery opens an obligation, it reads the latest input of the newest open obligation, which it is about to supersede. The host's optional `carriedStageData(predecessor, baseline)` returns the stage data the successor opens with. A host without it carries nothing.
- **Progress carries only over the bytes it judged.** The runtime host carries three things and nothing else:
  - The canonical review retry (`canonicalReviewRetry`) and the halved span (`canonicalIsolation`) now record the path and content hash of every source in the workset they judged. A span carries when each judged source still in the successor's assessment scope has the same bytes, and those sources stand next to each other. Judged sources that left the scope (settled or removed) drop out. The span's offset and end move to where the remaining sources now stand. A changed source, a new source between two judged ones, or a span written before this decision makes the workset start over.
  - Parked sources (`parkedSources`) carry under the same rules as the `knowledge_sources_parked` dependency: unchanged content, unchanged layout capacity, and unchanged target bytes. A lifecycle plan stays parked by its plan hash.
- **A retry applies only to the workset it judged.** A retry that names its judged sources applies only to a workset holding exactly those sources, in that order and with the same bytes. Assessment and review both read it through one decision, `canonicalReviewRetryFor`. When judged sources dropped out and the window at the new offset now takes in a source the reviewer never saw, that workset gets a first assessment, not the retry. A retry written before this decision still applies by offset within its own obligation, as it did before.
- **The canonical cursor does not carry.** Sources the predecessor settled have already left the successor's scope, through the settled canonical disposition ledger, and parked ones are skipped. The successor starts at the front of its scope.

With this, the retry and the halving of the same workset happen in successive obligations: one rejection in each obligation is enough to move it forward. A repository that changes faster than one review round still reaches isolation, parks the source that keeps being rejected, and moves the cursor past it.

## States, privacy, and failure meaning

- No event type, state, or failure code is added.
- `canonicalReviewRetry` and `canonicalIsolation` gain `sources: [{ path, contentHash }]`. They stay in the private stage data. Paths and hashes are already in the same input's baseline.
- If discovery cannot read the predecessor's input, it fails the cycle with the existing input errors (`knowledge_job_source_invalid` or the invalid coordinate and identity errors). It never opens a successor that silently dropped progress it could not read.

## Consequences

The first obligation after an upgrade carries a retry or span only if a version with this decision wrote it. One more review round of the blocked workset happens once, and then the bound applies across obligations.

A rejected workset reaches its single-source parking after at most two rejections at each halving level, no matter how many obligations those rejections fall in. Sources parked this way appear in owner status once an obligation finishes everything else, as before.

Discovery reads one obligation input per new obligation. That input is about 4.5 MB in the `lervo` repository today. Discovery replays the convergence events anyway, and opening an obligation happens a few times an hour.

## Verification

- `convergence-progress-carry.test.ts` checks the carry decision without a repository:
  - A retry keeps its rationale and moves to the new offset when an earlier source settled.
  - A changed judged source, and a retry without `sources`, carry nothing.
  - A retry applies only to a workset with exactly its judged paths and hashes, in order. A longer, shorter, or changed workset, or another offset, gets none. Carried after one source settled, a retry gives none to the larger window that then takes in a source it never judged.
  - A halved span keeps its remaining sources when one settled, and is dropped when a new source falls between two judged ones.
  - Parked sources with unchanged bytes carry, and an edited one is readmitted.
- `knowledge-convergence-owner.test.ts` checks the discovery wiring. After a source change, the host receives the superseded obligation's latest input together with the successor's baseline, and the successor's first stage runs on exactly the stage data the host returned. Before any supersession, the host is not asked.
- Existing parking tests, `convergence-parking.test.ts`, `canonical-layout-parking.test.ts`, and `canonical-target-parking.test.ts`, still pass with the shared parked-source filter.
- On the owner's Mac, after the release is installed: within a day, the `lervo` convergence log shows a `canonical_review` result of `review_rejected_isolating` or `source_parked` for the workset at offset 0, and normalization debt then falls.
