# ADR-0918: Reuse an answer whichever PATH found its author

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0195](../../../knowledge/repository/0195-reviewed-document-content-normalization.md) (what the compiler descriptor in a cache key covers), [ADR-0863](0863-keep-admission-results-for-identities-a-resolution-did-not-see.md) (what a second `PATH` changes)
Related: [ADR-0752](../../../knowledge/maintenance/admission/0752-claim-a-convergence-stage-only-while-the-turn-has-its-provider-call.md) (one provider call per turn), [ADR-0604](../../../knowledge/semantics/0604-share-one-review-contract-per-candidate-and-cache-only-accepted-answers.md) (review answers)

## Context

A background turn makes one provider call, and a call normalizes at most two documents. A batch of three documents therefore needs a second turn, which finds the first two answers in the normalization cache by the compiler descriptor and the exact document input.

The descriptor carried the executable identity hash, and that hash covers the invocation environment, including `PATH`. ADR-0863 describes how a login shell lookup can report another `PATH` for the same Claude file. It kept both admission results, but every other reader of the hash still took the second `PATH` for another author.

On 2026-12-23 the `lervo` store shows what that cost. Its nine cached answers include two pairs of documents that were each asked twice, at 08:06Z and 11:28Z and at 15:48Z and 16:11Z. Within each pair the document input, compiler ID, and compiler version are equal and only the compiler build differs. Recomputing the build from the host's cached identities gives exactly those two values for two identities with one executable path, real path, version, and content hash, and two `PATH` values. In both turns of the second pair the batch stopped with `knowledge_turn_quantum_spent`, so both cycles spent a call and finished no document. Which lookup timed out in those turns was not recorded.

The review answer cache used the same hash, so an accepted review could be asked again. The learned batch size is kept per descriptor, so each `PATH` learned its own.

## Decision

- **Admission and authorship are two questions.** The identity hash still answers which executable runs and whether it is admitted. `providerCliAnswerHash` answers who authored a stored answer.
- **The answer hash is the identity without its lookup `PATH`.** It keeps the dispatch policy, provider, paths, version, version output, content hash, and the rest of the environment, such as `HOME`. A dispatcher that `PATH` sends to another version already differs in its version and version output.
- **Everything that reuses a model's answer binds the answer hash:** the compiler descriptor, and through it the normalization cache and the learned batch size, and the review answer key.
- Nothing is admitted by the answer hash. The check before each call still compares the admitted file and version output, and a changed executable still stops the batch.
- The call limit, batch size, and debt counts do not change.

The sources are `packages/repository-knowledge-runtime/src/provider-cli-identity.ts`, `packages/repository-knowledge-runtime/src/background-provider-resolution.ts`, `packages/repository-knowledge-runtime/src/background-provider-invocation.ts`, `packages/repository-knowledge-runtime/src/provider-call.ts`, and `packages/repository-knowledge-compiler/src/provider-invocation-preflight.ts`.

## Consequences

- A batch that needs two turns finishes when `PATH` changes between them.
- Answers stored by an earlier release have another descriptor, so each is asked once more after the update.
- A provider that ran a different helper from `PATH` would keep its answer hash. Background calls run with every tool disabled, so no such helper takes part in an answer.

## Verification

- `packages/repository-knowledge-runtime/test/maintenance-quantum.test.ts` ("asks each document once while the login shell alternates between two PATHs") alternates the detected `PATH` on every one-call turn. Three documents take two calls and reach currency. With `PATH` in the hash the test fails.
- `packages/repository-knowledge-runtime/test/background-provider-identity.test.ts` expects one descriptor and one review author for two `PATH` values with different identity hashes, and another for another `HOME` or a changed file of the same version.
- `packages/repository-knowledge-runtime/test/provider-call-cache.test.ts` replays a review for the same author under another admitted identity, and asks again for another author.
- Installed acceptance, not measured yet: on the owner's Mac, no document with unchanged input is answered twice by one executable and version, and a batch of three documents reaches review.
