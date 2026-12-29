# ADR-0972: Keep answered freshness pages when the next call waits

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0791](0791-carry-answered-freshness-pages-across-days.md) (answers given before a deferred call are not carried, and carried answers are reused only when the stored bundle has the same hash)
Amended by: [ADR-1025](1025-settle-a-stale-document-finding-in-one-reserved-turn.md) (a paged finding may make all its calls in one reserved turn), [ADR-1070](1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md) (decision 4: a later edit of a file the document only links no longer ends a candidate)
Related: [ADR-0754](0754-page-a-freshness-request-by-whole-changed-path-diffs.md), [ADR-0943](0943-depend-on-a-referenced-directory-existing-not-on-its-content.md), [ADR-0881](../../maintenance/admission/0881-give-owner-turn-work-its-own-provider-call.md)

## Context

A resident's maintenance turn may make one provider call for freshness, practice, and convergence together. A large finding is asked over several pages, one call each. Its first page spent the turn's call, its second page was deferred with `knowledge_capacity_unavailable`, and ADR-0791 kept no answers for a deferral. The next cycle asked page 1 again, so a finding of two or more pages could never finish.

On this repository, on 2026-12-25 under CLI 0.105.20, 11 cycles each spent about 7,100 tokens and built no candidate, 78,094 tokens in all. The finding was `docs/specs/background-knowledge-convergence/runtime/cli-wrappers/watch-and-cleanup.md`, four pages. It is a `safety` finding, so it came first each time, while 86 findings were stale.

Keeping the answers is not enough. ADR-0791 reuses them only when the stored bundle has the same hash, and the stored bundle holds the dependency witness: the Git objects of every path the document refers to. Between three of those cycles the only change in the bundle was the object of one linked document, which no page carries. The provider is never sent the witness, so the question was the same each time.

## Decision

1. When a page's call is deferred for any reason, the no-change answers given so far are kept in `pageAnswers`, as they are when today's budget cannot pay the next page. The next cycle asks from the first page without an answer.
2. `pageAnswers[].bundleHash` and `answers[].requestHash` name what a request asks: the hash of the bundle, or of the page, without its `dependencyWitness`. The task instructions stay in the hash, so a release that changes them asks again.
3. A change to anything a page carries still drops every answer, as ADR-0791 decided: the document, a diff, an excerpt, a related document, or whether a reference resolves.
4. The witness keeps its own role. Every cycle captures it again and checks it before a call, and the candidate carries the one of the cycle that built it. ADR-0943 still ends a candidate when a file its document links changes.
5. An abandoned call is charged to the day and not to the carried answers, because it gave none.

## Alternatives

- **Allow a paged finding all its calls in one turn.** The turn would hold the host's shared provider slot for up to one call per page, which is what the bound of one call prevents.
- **Try another finding after a deferral.** The large finding would still never finish, and its first page would still be paid for again.
- **Reuse each page's answer by itself when another page changed.** A changed path starts a new finding as soon as a suspicion records it, so this would save little, and nothing measured asks for it.

## States, privacy, and failure meaning

The shape of `pageAnswers` is unchanged and no new source text is stored. Entries an earlier version wrote do not match and are asked once more. A cycle that answers one page and defers the next still reports the deferral and its tokens.

## Limits

- A no-change over N pages takes N turns to ask and N to review. If a linked file changes during the review, the candidate ends and its pages are asked again. How often that happens is not measured.
- Not yet measured on an installed release: how many cycles a paged finding takes, and applied, deferred, and newly stale documents over one day.

## Verification

`packages/repository-knowledge-runtime/test/freshness-page-carry.test.ts`:

- With one call a cycle, a finding of four pages builds its candidate in the fourth cycle after four calls and 37,200 tokens, and its review settles `verified` in the eighth cycle after eight calls.
- A commit that changes only a linked document keeps the answers, and the candidate carries that document's new object.
- A commit that changes a page's diff still drops them.

Each of these mutations fails a test: dropping the answers on a deferral, not storing them, keeping the witness in the hash, reusing the answers of another bundle, and leaving out the earlier cycles' tokens.
