# ADR-1045: Keep what each document came to between convergence discoveries

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-1038](1038-read-the-repository-once-in-one-convergence-discovery-and-name-what-it-waits-for.md) (what a discovery computes again after one edit)
Amended by: [ADR-1081](../preparation/1081-judge-an-unchanged-document-from-the-facts-an-earlier-lint-read.md) (a command that runs once now keeps what it read of a document)
Amended by: [ADR-1188](1188-follow-only-what-changed-in-the-residents-discovery.md) (a discovery follows the files that changed, and asks whether knowledge is current without a plan)
Related: [ADR-0715](../../repository/source-intake/0715-keep-the-repository-observation-across-resident-cycles.md) (the observation kept between cycles), `pli_228d6c71`

## Context

The resident host keeps its last observation of a repository and reuses it while nothing moved (ADR-0715). One edited document ends that reuse. The next discovery then computed the output file of every document in the migration plan and the layout plan, and the references of every document for the relation suspects.

Profiles of a discovery after one edit showed a second cause. The same facts were written out as text many times inside one discovery: the scan's snapshot identity for each lint item, the source units for each plan, and each navigation page again for every line added to it.

## Decision

- **A document's derivation is kept from one discovery to the next.** Two kinds are kept: the concept file of a document or category, and the references of a document. Each is a pure function, and its key holds every input: the whole concept for the first, the content hash and the path for the second. A kept value therefore equals a computed one, and needs no fence and no age.
- **Only a finished observation drops values.** It asked for every document, so what it did not ask for belongs to no document any more. An observation that failed or was cut short drops nothing.
- **The resident process owns the values, for at most eight repositories,** least recently used first out. They are never written to disk. A command that runs once keeps nothing.
- **What belongs to one scan is computed once for that scan object:** its publication identity, its source units, and the text of each source.
- **A navigation page is filled with a running byte count,** instead of being rendered again for every line.

The plans, digests and snapshot identities keep their definitions.

## Alternatives

- **Keep the plans themselves and patch the changed parts.** A plan depends on all documents through categories, collisions and capacity. A patch would need its own proof that it equals a full plan.
- **Store the derivations on disk.** They cost less to compute once after a start than to verify and prune in a store.
- **Skip reading files whose times did not move.** The scan's bytes are the evidence for everything after it. This decision leaves that check as it is.

## Consequences

- After one edited document, a discovery computes that document's concept file, its category's concept file, and its references. No other document's are computed.
- A discovery still does work that grows with the repository: it reads every file to verify its bytes, inspects normalization, writes the scan's identities once, and assembles the full output list from the kept parts.
- The first discovery after a start computes everything.
- **Memory has no bound while observations keep ending unfinished.** Each one adds what its edits came to, and a finished observation drops that only when the next one finishes. At 2,203 documents the kept values take about 6 MB of heap. An unfinished observation added 0.2 to 0.7 MB after an edit of one large document, and 5.7 MB after an edit of every document. No limit is set: a full set costs about 6 MB, one discovery makes at most three attempts, and a restart empties the values.
- A refusal of a navigation line longer than a page names the page the line would have opened. Before, it named the page before that one.

## Verification

- `packages/repository-knowledge/test/document-derivations.test.ts`: plans with and without kept values are equal after an edit, an added, a renamed and a removed document, and an edit computes two concept files and one set of references. Each part of a key changes the answer on its own.
- `scan-identities.test.ts`: a source replaced by other text of the same length is a new source.
- `scan-identities.test.ts` and `structural-navigation.test.ts`: the identities as defined, the page limits, and the refusals.
- `packages/repository-knowledge-runtime/test/repository-derivation-retention.test.ts`: one owner for each repository path, the bound of eight, and no drop after an unfinished observation.
- Built packages before and after, three alternating runs each at load 12 to 28, medians of CPU time for the discovery after one edited document. The discovery's digest was the same before and after in all runs:

| Repository      |   Discovery | Layout and migration plans | Instruction bridge |
| --------------- | ----------: | -------------------------: | -----------------: |
| 1,102 documents | 6.3 → 4.9 s |               609 → 259 ms |       617 → 141 ms |
| 2,213 documents | 7.4 → 5.5 s |               998 → 378 ms |     1,065 → 236 ms |

The two plans run at the same time and share their CPU reading, so the table gives one figure for both.

## Rollout

After installation, read one day of the host log for `lervo`: CPU time of `discover` and its `currency` scopes in cycles after an edit, against the 19 cycles named in ADR-1038. Until then the gain on the installed host is unknown.
