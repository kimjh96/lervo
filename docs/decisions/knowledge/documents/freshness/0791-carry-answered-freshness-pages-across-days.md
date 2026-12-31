# ADR-0791: Carry answered freshness pages across days

Status: `accepted`
Decision date: 2026-12-09
Amended by: [ADR-1070](1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md) (a paged finding leaves two requests of the day to waiting documents)
Amended by: [ADR-0972](0972-keep-answered-freshness-pages-when-the-next-call-waits.md) (answers given before a deferred call are carried too, and answers are reused while the bundle asks the same)
Amended by: [ADR-1164](answers/1164-begin-only-a-document-question-that-its-turns-can-finish.md) (a question that needs more requests than its document's turns pay is not begun)
Amends: [ADR-0754](0754-page-a-freshness-request-by-whole-changed-path-diffs.md) (a paged finding whose cost is over `maximumTokensPerDay` is deferred, and its review starts only when today's budget holds every page), [ADR-0780](0780-page-a-freshness-request-by-the-documents-sections.md) (a finding whose section pages cost more than a day is deferred)
Related: [ADR-0751](0751-bound-a-freshness-request-by-its-token-budget-before-the-call.md), [ADR-0790](0790-page-one-changed-paths-diff-by-its-hunks.md), [ADR-0604](../../semantics/0604-share-one-review-contract-per-candidate-and-cache-only-accepted-answers.md)

## Context

ADR-0754 charges a paged finding one candidate budget per page and checks the whole cost before the first call. A cost over `maximumTokensPerDay` is deferred with `freshness_request_over_budget` in every cycle, so the finding is never judged. The independent review of a no-change asked over pages started only when today's budget held every page. With the default policy of 30,000 tokens a candidate and 150,000 a day, a finding of six or more pages was never asked, and one of three to five pages was asked but reviewed only on a day with almost nothing else spent. ADR-0780 and ADR-0790 make such findings common: a long document or a large diff now pages instead of failing.

## Decision

1. **Admission.** A paged finding is admitted when today's budget has one candidate budget left for it, whatever its page count. It is skipped and counted in `skippedForBudget` otherwise, as before. `freshness_request_over_budget` no longer comes from the page count.
2. **Asking across days.** Before each page, the generation checks that the tokens spent on the finding today plus one candidate budget fit what today has left for it. When they do not, the call stops. The no-change answers its pages gave so far are kept in the cycle record as `pageAnswers[findingDigest]`, with the stored bundle's hash and the tokens observed. The finding is counted in `skippedForBudget` and today's spend is charged to the day.
3. **Resuming.** A later cycle on the same finding reuses those answers only when the stored bundle has the same hash. The finding digest alone does not name the evidence: a changed path's `afterHash` is fixed at the suspicion's head revision, while the bundle reads each diff at `HEAD`. A commit no suspicion records, such as a human commit in a repository whose user-owned git hook keeps Lervo's hook out, changes the bundle under the same digest. The bundle hash check is what keeps answers about the old bytes from judging the new ones. The new bundle's answers replace the old entry, and the tokens spent on the old bundle stay charged to the days that spent them, not to the new candidate. The cycle asks the pages with no answer, and always asks the last page, whose answer is the candidate's. The candidate's `tokensObserved` is the sum over every day. The entry is dropped when a candidate is built, and when a cycle no longer observes the finding.
4. **Reviewing across days.** The stage opens the review of a no-change while today's budget pays one candidate budget. The review stops before a page that today's remaining budget cannot pay. The pages that agreed with known usage are kept on the candidate as `reviewedPages`, the sha256 of each page's bundle bytes, and the candidate is charged for the tokens observed. A later review skips those pages, except the last, whose answer is the review's. The review's total budget is still `maximumTokensPerCandidate × requestPages`, shared with the generation.
5. **Recovery key.** The recovery key gains `lervo.document-freshness.pages-across-days.v1`, so a finding whose recovery is exhausted is admitted once more.

## States, privacy, and failure meaning

- `FreshnessCycleState.pageAnswers` is additive. Each entry is `{ bundleHash, answers: [{ requestHash, explanation }], tokensObserved }`. Absent, no finding has answers waiting. It is local cycle state, not an event.
- `DocumentFreshnessCandidateV1.reviewedPages` is additive. Absent, no page has agreed on an earlier day. It names content hashes only.
- Both hold explanations and hashes of evidence the bundle already carries; no new source text is stored.
- A changed bundle drops the answers, and the finding is asked from its first page. A candidate whose review is carried stays `generated` and is reviewed on a later day; the day's spend is reported as usage, never as a deferral.

## Consequences

- A finding whose pages cost more than a day's budget is asked and reviewed over several days instead of being deferred forever.
- One large finding can take most of a day's budget. Other findings admitted after it are skipped that day, as any finding over today's budget is.
- An edit proposal still ends the generation at once: only no-change answers are carried, since an edit is applied from the page that proposed it.

## Limits

- The bundle hash check is required, not defensive (decision 3). Since ADR-0972 a change in the dependency witness alone keeps the answers.
- Always asking the last page again is defensive: a run that answered the last page has built the candidate and dropped the entry.
- When the provider deferred a generation call, the answers given that day were not carried, and the finding was asked from its first page on the next cycle. ADR-0972 carries them.

## Verification

`freshness-request-bound.test.ts` covers the stage:

- A finding of four pages, at 9,300 tokens a call and a day's budget of 45,000, asks pages 1 and 2 on the first day and keeps two answers with 18,600 tokens used. The second day asks pages 3 and 4, builds a `generated` candidate with `tokensObserved` 37,200, drops the answers, and does not review it the same day. The third day reviews pages 1 and 2 and records two `reviewedPages`. The fourth day reviews pages 3 and 4 and settles `verified`, with `tokensObserved` eight calls.
- The review opens with a no-change of eight pages at 120,000 tokens used and stays closed at 120,001.
- A finding today's budget cannot pay one page for is skipped and asked once a budget can.

`freshness-page-carry.test.ts` covers the carried entry:

- After a first day asks pages 1 and 2, a commit no suspicion records changes page 1's path again. The second day keeps the finding digest, asks from page 1 again, and keeps an entry with the new bundle's hash, its own two answers, and 18,600 tokens.
- At a day's budget of 35,000, one page a day is asked. The carried tokens are 9,300, 18,600, and 27,900 on the first three days, and the fourth day builds a `generated` candidate of four pages with `tokensObserved` 37,200.

Each of these mutations fails a test: ignoring the carried answers; reusing the carried answers of another bundle; leaving the earlier days' tokens out of a carried entry; reviewing the pages already agreed again; and not stopping the review before a page today's budget cannot pay.
