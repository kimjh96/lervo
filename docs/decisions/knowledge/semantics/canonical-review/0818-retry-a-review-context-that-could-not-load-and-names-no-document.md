# ADR-0818: Retry a review context that could not load and names no document

Status: `accepted`
Decision date: 2026-12-10
Amends: [ADR-0472](../../documents/0472-start-absent-integration-refs-and-bound-untyped-stage-failures.md) (which settled stage failures retry and reevaluate)
Amended by: [ADR-0820](0820-settle-a-review-context-failure-its-cause-says-will-repeat.md) (a failure whose original cause declares itself content-bound does not retry), [ADR-0958](../normalization/0958-take-turns-between-canonical-assessment-and-normalization.md) (while assessments remain, this failure in a normalization turn ends the turn at its first occurrence instead of being retried up to four times)
Related: [ADR-0485](../0485-reevaluate-settled-semantic-candidates-once-per-evaluation-contract.md), [ADR-0659](../0659-bound-review-instructions-by-bytes-not-by-count.md)

## Context

On the installed Mac, 0.98.0 carries ADR-0805. Normalization debt was 1,236 at 15:16Z on 2026-12-09 and was still 1,236 at 16:23Z.

The `lervo` convergence obligation `kconv_d8a8758d` failed its assessment at 15:17:47Z with `review_context_unavailable`. Its private stage evidence names no document. Its stack ends in `loadRequiredInstructions`, which wraps any failure to read the document registry or to discover the instruction set as `review_context_unavailable`, with the failure as its cause and no `documentPath`.

The owner loop treated the code as content-bound. It gave no retry and no reevaluation time, so the stall holds until the source snapshot or the evaluation contract changes. The evidence also dropped the wrapped cause, so the original failure is unknown. A rerun of the same assessment over all 1,235 paths afterwards found no failure. That points to a host-side or transient failure, but does not prove one.

The code has three meanings today:

- A read failure of one named document. That document's bytes are the cause, and retrying cannot help until they change.
- A failure to load the required set itself, which wraps the error that stopped the load. That covers the registry, instruction discovery, the knowledge policy, and the knowledge query. No source byte is known to cause it.
- An empty instruction set: no instruction applies to the reviewed paths. It wraps nothing, and the repository's state causes it.

## Decision

- **A distinct code.** The convergence failure classifier maps `review_context_unavailable` to `review_context_load_failed` when the error wraps a cause and neither the error nor any cause under it (up to eight levels) names a `documentPath`. A failure that names its document, or that wraps nothing, keeps `review_context_unavailable` and stays content-bound.
- **Retry, then reevaluate.** `review_context_load_failed` retries up to `MAXIMUM_REVIEW_CONTEXT_LOAD_ATTEMPTS` (4) times with the existing backoff. Loading a context makes no provider call, so each attempt costs only local reads. After the last attempt, the stall settles as `attention_required` with a `reevaluateAt` six hours later, like every other failure the host may have caused.
- **Keep the cause.** The settled record carries the identifier-shaped `code` and `name` of the deepest wrapped cause, never its message. Private stage evidence, in both the host and the assignment return, adds `originalCause`: the deepest wrapped error's name, code, and message, bounded as before.

## States, privacy, and failure meaning

- New normalized failure code `review_context_load_failed`: loading the review's required context failed on a wrapped error, and no repository document is named. The stage retries, then reevaluates. The public event keeps only the code.
- The stage failure record gains `cause: { code, name }` for this code, with each field null unless it is identifier-shaped.
- Private CAS evidence gains `originalCause: { name, code, message } | null`. It stays owner-only, like the existing `message` and `stack`.

## Consequences

A transient registry or discovery failure no longer stops convergence until the next source change. A failure that repeats after retries comes back every six hours and names its original cause, so it can be fixed where it starts. A broken named document still stops at once and names its path, and so does an empty instruction set.

The stall on the Mac clears on the next deploy, through the evaluation contract (ADR-0485). Whether debt then falls must be measured on the release that carries this decision.

## Verification

- `knowledge-convergence-failure.test.ts`: a failure with no document that wraps a registry error, which wraps an I/O error, normalizes to `review_context_load_failed`. It retries 4 times and is reevaluated, and its record carries `reevaluateAt` and the identifiers of the I/O error, the deepest cause. A failure that wraps nothing, or that names its document directly or in a cause, stays `review_context_unavailable`, with no retry and no reevaluation.
- `review-context-failure-evidence.test.ts`: when the registry read fails with `document_layout_conflict` wrapping an `EIO` error after the baseline, the host's private evidence carries `documentPath: null` and the `EIO` error as `originalCause`. The oversized-instruction case still names `AGENTS.md`.
