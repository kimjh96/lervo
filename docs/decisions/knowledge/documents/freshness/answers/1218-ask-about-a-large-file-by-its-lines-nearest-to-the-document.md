# ADR-1218: Ask about a large file by its lines nearest to the document

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-1134](1134-ask-about-a-large-folder-by-the-list-of-its-changes.md) (decision 1: only a folder is told by a list; decision 8: the count of answers from a list holds folders), [ADR-1164](1164-begin-only-a-document-question-that-its-turns-can-finish.md) (decision 5: a question of one large change takes up to 21 requests), [ADR-0790](../0790-page-one-changed-paths-diff-by-its-hunks.md) (a path whose diff fits no page alone always goes in pieces), [ADR-1119](1119-give-a-repeated-document-question-the-change-and-the-reviewers-reason.md) (a diff that does not fit the evidence bytes is replaced by excerpts)
Related: [ADR-0751](../0751-bound-a-freshness-request-by-its-token-budget-before-the-call.md), [ADR-0780](../0780-page-a-freshness-request-by-the-documents-sections.md), [ADR-1070](../1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md)

## Context

A document that names a file is asked about with the whole change of that file. When the change is larger than the evidence of one question, 80 KiB, the question is never sent. When it is smaller but still large, every part of the document goes with every piece of the change, and the question takes many requests or more than the 21 it may take.

A read-only count on 2027-01-01 ran the product's own question code over the knowledge view of `lervo`. Of 2,451 documents 81 had an open suspicion. Five of them could not be asked about one of their changes because that change was too large: `release-artifact-manifest.json` with 225,544 bytes of change in four documents, and `docs/foundation/code-quality-and-commit-ci.md` with 64,938 bytes in one. Each new change of such a file raised the question again. Two questions that could be sent took 16 and 15 requests.

Most of such a change says nothing about the document. In the manifest, 2,131 of 2,155 changed places have no word of the document that names it beside them.

## Decision

1. **A change goes whole while five requests carry the question.** Nothing changes for such a question. The five are a value of their own, `FRESHNESS_WHOLE_CHANGE_REQUESTS`. They are no share of the day's budget, because that one bounds what is spent and not what a good question looks like.
2. **In a question that needs more, each file whose change takes over half a request is told by a list.** The other files still go whole. A document takes up to half a request, so a larger change never stands beside a full part of it.
3. **The list gives the changed places nearest to what the document says.** A place is one removed line, one added line, or one replaced by another. It is near when a name that the document writes in backticks stands in its own lines, in the lines it stands below, such as the key that holds a value, or in the same block. A block is what stands around a line up to a blank line, a line indented less, or another list item, so an entry with `id` on one line and `limit` on another is one. Both the file before the change and the file after it are read this way. A change within three lines but in another block is not taken for the name's: the next entry is often that near. After the names come the words of the document near the line that names the file, then its other words. A name that few places have goes first, and each name gets its first place before another gets its second. Names and words are compared as whole words.
4. **Each shown place is a piece of the real diff.** It has two unchanged lines on each side, and its header tells the lines it stands below and, behind a `~`, the line with the name when the piece does not show it. All of them take at most 3,900 bytes.
5. **The list says what it leaves out, and never that a name did not change.** `unread` counts the changed places that are not shown. `partly` takes each name in backticks that has such places, with how many, up to 800 bytes, and `partlyMore` counts the names without room. For each other name in backticks that the file has, no changed place was found. That is no proof that there is none, because a value can stand in any shape below its name. So `standing` gives the lines of the file around the name as they are now, one above and six below, and the reader compares them with the document. Of up to 20 places where the name stands it takes the one whose lines share the most words with the document. `standing` has what `shown` leaves of 4,800 bytes, and `standingMore` counts the names without room. Of a name that is in none of these nothing is known.
6. **A statement that rests on what nobody read stays open.** When a statement gives a value, a condition, or a behavior that the file holds, and neither a shown place nor a line in `standing` settles it, the provider answers `needs_owner_input`, and the reviewer disagrees with an answer that passes over it. This does not hold for what the file is for.
7. **The question asked again starts with what was lacked.** The names in the explanation of the earlier answer (ADR-0561) come before all others.
8. **The evidence of the file says what the list says.** The reviewer of a correction gets the evidence and not `listing`, and its excerpt of 6 KiB holds the whole list.
9. **An answer from a list says so and is bound to the whole file.** Its dependency witness keeps the file in `listed`, so `lervo knowledge freshness status` counts it, and it holds only while the file's bytes are those it was asked about.

`packages/repository-knowledge-runtime/src/freshness-file-listing.ts` owns the list, `packages/repository-knowledge-runtime/src/freshness-changed-places.ts` which changed places belong to a name, `packages/repository-knowledge-runtime/src/freshness-name-blocks.ts` the block of a line, `packages/repository-knowledge-runtime/src/freshness-standing-lines.ts` the lines around a name, `packages/repository-knowledge-runtime/src/freshness-changed-path-supply.ts` puts it or the change into the question, `packages/repository-knowledge-runtime/src/freshness-document-terms.ts` the names and words of a document, `packages/repository-knowledge-runtime/src/freshness-spoken-words.ts` how words are compared, `packages/repository-knowledge-runtime/src/freshness-enclosing-lines.ts` the lines a place stands below, and `packages/repository-knowledge-runtime/src/freshness-unified-diff.ts` reads and writes a diff. What the provider is told about a list is in `packages/repository-knowledge/src/document-freshness-response.ts`, and what the reviewer is told in `packages/repository-knowledge-runtime/src/freshness-assessment-review.ts`. `packages/repository-knowledge-runtime/src/freshness-request-bound.ts` decides when a file is told by a list, `packages/repository-knowledge-runtime/src/freshness-turns.ts` has the five requests, `packages/repository-knowledge-runtime/src/freshness-evidence-coverage.ts` names the changed paths with no evidence, and `packages/repository-knowledge-runtime/src/freshness-dependencies.ts` writes the witness.

## States, privacy, and failure meaning

`changedPaths[].listing` is additive. It holds `changed`, `unread`, `shown`, and, when there are any, `partly` with `{ name, changed, unread }`, `partlyMore`, `standing` with `{ name, lines, text }`, and `standingMore`; `diff` is then null. `lines` counts the lines of the file that have the name. It carries only text of a file that the whole question would have carried. An older version ignores `listed` in a witness and compares the file as it did.

A change that is not the lines of one file has no list, and its question is judged as before. A statement that rests on an unread place ends as `freshness_evidence_undetermined`, which Lervo shows as its own debt and tries again later. The recovery key names this decision, so what was given up before it is tried once more.

## Measurement

The five blocked documents, asked by the same code before and after, on the same findings. No provider was called.

| Document                                   | Requests before          | Requests after | Request bytes after |
| ------------------------------------------ | ------------------------ | -------------- | ------------------- |
| `cli-version-management.md`                | 2, the manifest not sent | 4              | 72,691              |
| `deploy-lervo-release/SKILL.md`            | 2, the manifest not sent | 3              | 55,736              |
| `release-preparation-workflow-evidence.md` | 3, the manifest not sent | 5              | 93,973              |
| `fleet-release-deployment.md`              | 1, the manifest not sent | 1              | 16,238              |
| `ci-cost-and-duration.md`                  | 26 needed, none sent     | 1              | 19,418              |

Two that could be sent: `ade-motion/audit.md` went from 18 requests and 330,537 bytes to 5 and 88,551, and `code-quality-and-commit-ci.md` from 73 and 1,326,826 to 55 and 989,728.

The product's caller at low effort, on 2027-01-01, about files of 600 or 900 entries whose values all changed, three calls for each cell:

| Statement about the file                            | The writer's answer  | The reviewer of no change, or of a correction |
| --------------------------------------------------- | -------------------- | --------------------------------------------- |
| True, about one route                               | kept, 3 of 3         | agrees, 3 of 3                                |
| False, about one route                              | corrected, 3 of 3    | disagrees with no change, 3 of 3              |
| The right and a wrong correction of it              | not asked            | agrees 3 of 3, disagrees 3 of 3               |
| About a name with places that are not shown         | undetermined, 3 of 3 | disagrees, 3 of 3                             |
| A changed value, with no name to look for           | undetermined, 3 of 3 | disagrees, 3 of 3                             |
| What the file is for                                | kept, 3 of 3         | agrees, 3 of 3                                |
| False, the value four lines below the name          | corrected, 3 of 3    | disagrees with no change, 3 of 3              |
| False, the value under a comment's name             | corrected, 3 of 3    | disagrees with no change, 3 of 3              |
| False, the name's own line changed as well          | corrected, 3 of 3    | disagrees with no change, 3 of 3              |
| About an entry whose name changed                   | undetermined, 3 of 3 | disagrees, 3 of 3                             |
| True, about a name in `standing`                    | kept, 3 of 3         | agrees, 3 of 3                                |
| False, the value below the parameters of a function | corrected, 3 of 3    | disagrees with no change, 3 of 3              |
| False, the value behind a blank line                | corrected, 3 of 3    | disagrees with no change, 3 of 3              |
| False, the value in the next declaration            | corrected, 3 of 3    | disagrees with no change, 3 of 3              |
| The value 14 lines below the name                   | undetermined, 3 of 3 | disagrees, 3 of 3                             |

These statements were written for it. They do not show how often a stale document is found.

What the list says of the names in real files, over the 84 pairs of a document of `lervo` and a file it names whose change from `efcb5e6348` was over 42,000 bytes. The documents write 1,226 names that stand in those files:

| What the list says                         | Names |
| ------------------------------------------ | ----- |
| All their changed places are shown         | 259   |
| Some are shown, the rest counted           | 450   |
| None is shown, all counted                 | 174   |
| Their present lines, in `standing`         | 86    |
| Nothing, so a statement on them stays open | 257   |

The first form of the list said nothing of 309 names and told a reader to take that as unchanged. A second form had a field for the names that did not change, with 200 of them. A function with its parameters on lines of their own had its name there while its body had changed: the writer kept the stale statement 3 of 3 times, and the reviewer agreed 3 of 3 times. Both forms were given up before this decision reached `main`. One list took at most 0.5 seconds.

## Alternatives rejected

- **Tell which names did not change.** Each rule for what belongs to a name missed another shape of an entry, and each miss closed a stale statement as true.
- **Raise the evidence bytes or the number of requests.** The manifest's change would be 15 requests for each part of each of four documents, and nearly all of it is about other things.
- **Cut the change to its first bytes.** What is left out would not be told, and a stale statement could be closed as true.
- **Send the hunks that have a word of the document.** The largest hunk of the manifest has 18,903 bytes, and that of the other file 17,815: one hunk fills a request.
- **Leave generated files out by name.** A document can be wrong about them too, and the list of names would have to grow.
- **Always use the list for a large change.** The whole change is the better evidence while few requests carry it.

## Limits

- A statement in words that shares no name and no word with the changed place is shown only as not settled. It costs an undetermined answer, which is asked again later. How many answers end so on an installed release is not counted yet.
- A value that stands more than six lines below its name, in another block, is not shown with it. The statement then stays open.
- A block that goes on for more than 40 lines on one side is a list of peers. Only the three lines on each side of the name are then about it.
- In a block that removes and adds several lines, the first removed line is taken with the first added one, and so on. They can be about different things. Where entries changed their names as well, Git can pair one entry with the next.
- A changed line too long for the 3,900 bytes is counted as unread.
- The question is built twice when the whole one takes more than five requests. On this Mac, at a load of about 60, one build took between 2.4 and 10 seconds.
- Nothing here was measured on an installed release yet.

## Verification

- `packages/repository-knowledge-runtime/test/freshness-file-listing.test.ts`: which places are shown, the lines they stand below, the order of the names, what `partly` and `partlyMore` count, seven shapes of an entry whose name and value are on different lines, the lines given in `standing`, which place of a name they are taken from, and how many names have no room, a changed line beside a shown one, and the evidence text.
- `packages/repository-knowledge-runtime/test/freshness-request-bound.test.ts`: a change that five requests carry goes whole; a larger one is asked by a list and closed, where the code before asked nothing; small changes beside it go whole; an answer does not hold after the file changed again.
- `packages/repository-knowledge-runtime/test/freshness-question-turns.test.ts` and `packages/repository-knowledge-runtime/test/freshness-evidence-gaps.test.ts`: the bounds of ADR-1164 over changes that no list can take.
