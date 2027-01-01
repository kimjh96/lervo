# ADR-1134: Ask about a large folder by the list of its changes

Status: `accepted`
Decision date: 2026-12-30
Amended by: [ADR-1164](1164-begin-only-a-document-question-that-its-turns-can-finish.md) (9, 10), [ADR-1218](1218-ask-about-a-large-file-by-its-lines-nearest-to-the-document.md)
Amends: [ADR-1125](1125-ask-every-waiting-suspicion-of-a-document-in-one-question.md) (decision 8: what is left out is a reason, and the smaller question is asked in the same cycle), [ADR-1070](../1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md) (decision 5: a folder with more than 256 changed files is not asked about), [ADR-0780](../0780-page-a-freshness-request-by-the-documents-sections.md) (a part of the document takes up to half of a request), [ADR-0463](../../0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md) (files of the same name are looked for in place of a renamed one), [ADR-0751](../0751-bound-a-freshness-request-by-its-token-budget-before-the-call.md) (after a question that is too large, the cycle first asks the smaller one)
Related: [ADR-0791](../0791-carry-answered-freshness-pages-across-days.md), [ADR-1117](1117-read-the-views-settled-answers-from-its-checkouts-history.md), [ADR-1119](1119-give-a-repeated-document-question-the-change-and-the-reviewers-reason.md)

## Context

A document that names a folder is suspected whenever something below it changes. The question then carried the change of every file below the folder. More than 256 changed files left it without evidence, and so did a change too large to send. Such a document was never asked about, and every new change below the folder raised the same question again.

`docs/roadmap/ade.md` names `apps/ade/` on line 19. A dry run on its stored finding found 224 changed files, below the limit of 256. With the 53 references of the document it bound more than 256 paths, and its request was estimated at 1,405,008 tokens; one request may take 30,000 and a day 150,000. So the number of files alone does not say whether a folder can be asked about.

A read-only count on 2026-12-30 found in the queue of `lervo` 396 reasons that name a changed folder, in 7 documents: 11 with more than 256 files, and 64 more with over 64 KiB of change. `flemo` had 20 in 5 documents, 5 of them over 64 KiB. No answer kept in five projects judged a changed folder, and no candidate had more than 4 pages.

Three more things kept a document from being asked about after ADR-1125:

- One change often raises several reasons in one suspicion, 5 for `docs/roadmap/ade.md`. One of them that could not be asked, or all of them being too large together, held back the others, because a suspicion was asked whole or not at all.
- A smaller question waited for the next cycle. A document that gets a new suspicion each cycle has a new whole question each time, so the smaller one was never reached.
- A changed file whose bytes are no text left no evidence and no gap that named it, so nothing said which suspicion to leave out.

## Decision

1. **A folder that one question cannot carry whole is told by a list.** That is a folder with more than 256 readable changed files, or with more than 64 KiB of change, the bound that ADR-1125 sets for a joined question, or with a changed file that is no text, such as an image: the list counts what no diff tells. When the files of the folders with everything else the question reads and links are more than the 256 paths one witness binds, its folders are listed too. Every other folder is told whole, as before.
2. **The list counts the changes by subfolder.** It has at most 3 KiB, splits the largest subfolders first, and says which subfolder is new or gone and which folder moved files left. It is an evidence item of the folder, so an answer can cite what it shows, and it is bound to the folder's Git tree.
3. **The nearest changes go whole beside it.** First come the files the document speaks of: it links them, writes their name, or says the two or more words of their name in order, as "the history reader" for `history-reader.mjs`. A name that several changed files share points to one of them only when it is written with a folder that no other has, such as `host/main.ts`. Then come the least deep ones. They are at most 16 files and 8 KiB. When the question still needs several requests, only the files it speaks of go along, up to 3 KiB, because each request repeats the list.
4. **Each name the document writes is told with every file below the folder that has it.** `listing.named` takes the names that the document writes and that a file below the folder has, and one word in backticks such as `queue` for `queue.ts`. Beside each it says what became of all of them, up to 4: gone from its place, moved from one place to another, added, modified, or not changed. So a file that is gone, one of the same name that stayed, and one that was rewritten as it moved, which is a deleted and an added file to Git, are told in the same way. The names take 2,600 bytes; first those that a move or a deletion settles, last those whose files did not change. `namedMore` and `unchangedMore` count the names without room.
5. **A change nobody read is marked.** The provider answers `needs_owner_input` when a statement rests on a file marked `(change not read)`, and the reviewer disagrees with an answer that passes over it, so such a statement is not closed as true. Both do the same for a file that no list has room for. The question asked again after such an answer (ADR-0561) carries the files the answer named whole, up to 64 KiB, as long as it fits one request.
6. **The evidence of the folder says what the listing says.** The reviewer of a correction gets the evidence and not `listing`. A reviewer's excerpt has 6 KiB, which holds both the counts and the names whole.
7. **The list says what it does not tell.** It never says that other files stayed. A file elsewhere may have the same name, so a statement that gives a place where none of the told files stood is not shown wrong.
8. **An answer from a list says so.** Its dependency witness keeps the folder in `listed`, and `lervo knowledge freshness status` counts these answers.
9. **What is left out is a reason, not a suspicion.** A question given up is divided by its reasons, and an answer closes the reasons it was asked about. The others stay open with their own time.
10. **The smaller question is asked in the same cycle.** It takes the slot of the one that was given up, for at most 20 seconds a document. What is not reached goes on in the next cycle.
11. **A file that is no text, and that a document names itself, is a gap**, `changed_path_without_evidence`. It is left out like any other path that cannot be read, and is not asked about by its name alone: a name does not show whether a statement about its content still holds.
12. **A part of the document fits beside what each page repeats.** Parts of half, a quarter, and an eighth of a request are compared, and the split with the fewest requests is asked. Each part goes with the names it holds itself, and `listing.notRead` gives the paths of the unread files that the other parts name.
13. **A renamed file needs no search for others of its name.** Git says where it went. One `main.tsx` brought seven others of that name, 20 KB, into the question.

`packages/repository-knowledge-runtime/src/freshness-directory-listing.ts` owns the list and what goes beside it, `packages/repository-knowledge-runtime/src/freshness-folder-counts.ts` the counts by subfolder, `packages/repository-knowledge-runtime/src/freshness-document-file-names.ts` which files a document names, `packages/repository-knowledge-runtime/src/freshness-directory-evidence.ts` when a folder is listed, `packages/repository-knowledge-runtime/src/freshness-request-bound.ts` the order in which the forms are tried, and `packages/repository-knowledge-runtime/src/freshness-deleted-path-evidence.ts` what stands in the place of a path that is gone. `packages/repository-knowledge-runtime/src/freshness-narrower-question.ts` asks the smaller question, `packages/repository-knowledge/src/document-freshness-askable-question.ts` divides it, and `packages/repository-knowledge/src/document-freshness-joined-suspicion.ts` closes the answered reasons.

## States, privacy, and failure meaning

`directories[].listing` holds `unread`, the number of files told by the list alone, `lines`, `named`, `namedMore`, `unchangedMore`, and, beside a part of the document, `notRead`. It names only folders and files that may be read; the others are counted in `directories[].unread` as before. The witness field `listed` holds folder paths. Both are additive and carry no document text. An older version ignores `listed` and compares the folder's tree as it did.

A folder whose list cannot be read is `changed_path_unreadable`, and the question is not sent. A statement that rests on an unread file ends as `freshness_evidence_undetermined`, which Lervo shows as its own debt and tries again later. The recovery key names this decision, so what was given up before it is tried once more.

## Measurement

The product's caller at low effort, on 2026-12-30, about `apps/ade` between `c13598a02` and `cbdcba3b0`, with the prompts of that time:

| Statement about the folder                     | The list and the least deep files | Files the document speaks of first | Unread files named as well                 |
| ---------------------------------------------- | --------------------------------- | ---------------------------------- | ------------------------------------------ |
| True (2 statements)                            | 4 of 4 kept                       | 4 of 4 kept                        | 2 of 2 kept                                |
| False about the structure (3)                  | 6 of 6 corrected                  | 6 of 6 corrected                   | not asked again                            |
| False about a file it speaks of                | 0 of 2 found                      | 2 of 2 corrected                   | 1 of 1 corrected                           |
| The same, the change over the bound            | 0 of 2 found                      | 0 of 2 found                       | 4 of 4 undetermined, then 1 of 1 corrected |
| False about content, in words no file name has | not asked                         | not asked                          | 1 of 1 refused by the reviewer             |

These few statements, written for it, do not show how often a stale document is found.

Review then found scenes where a wrong answer passed both models. The list told moved, unread, unchanged, and unclear names apart in four lists, and a file fell between them. Told name by name, three calls each:

| Scene, for a document that names the files                | Four lists                                   | Every file of each name |
| --------------------------------------------------------- | -------------------------------------------- | ----------------------- |
| Five files gone, in one request and in a part of six      | some or all left as true, 6 of 6             | corrected, 6 of 6       |
| One of that name moved, the one it means stayed           | wrongly changed, 5 of 6                      | kept, 3 of 3            |
| The same, the one it means outside the folder             | not asked                                    | kept, 6 of 6            |
| Seven of that name, the one it means not among those told | not asked                                    | undetermined, 3 of 3    |
| A value in a file whose change is not read                | not asked                                    | undetermined, 3 of 3    |
| A name and the statement about it in two parts            | undetermined, 3 of 3                         | undetermined, 3 of 3    |
| Moved: large, small, or one word, in backticks or not     | 0 of 12 wrong                                | 0 of 12 wrong           |
| Wrong corrections given to the reviewer                   | 4 of 6 accepted with a file of the same name | 33 of 33 refused        |
| Right corrections given to the reviewer                   | 6 of 6 accepted                              | 6 of 6 accepted         |

The folder reason of `docs/roadmap/ade.md` took 4 requests, each answered and reviewed as needing no change, for 91,156 tokens. With 8 KiB of files beside the list it took 7 and 165,961 tokens, more than a day has, so the bound is 3 KiB there. All names on every request made it 18; with decision 12 it is 4 again. Its other four reasons take 1 or 2 requests each.

## Alternatives rejected

- **Look for files of the same name in the whole repository.** It would read every file name for each question; the scenes needed only the sentence of decision 7.
- **A list for each kind of change, or a sentence about the files that no list names.** Each review found one more file that belonged to none, and a reader cannot tell which one that is.
- **Raise 256.** The request would still be 47 times too large.
- **Ask about the folder in parts, each whole.** It is about 1,400,000 tokens for one document, more than nine days of the budget, and the folder changes every day.
- **Start at the newest suspicion's own base.** Its range had 494 files.
- **Close the question when only the list was read.** Four of four false statements about content were closed as true in the first measurement.
- **Refuse the question when a file it speaks of is unread.** Twelve such files changed for `docs/roadmap/ade.md`, so it would not be asked about at all.
- **Send every file an answer lacked, however many requests it takes.** For `docs/roadmap/ade.md` that was 28 requests, about 600,000 tokens.

## Limits

- A file named by one word outside backticks is in no list, and the evidence says nothing about it.
- A true statement about a name that more than 4 files have can stay undetermined.
- A false statement about the content of a file that the document does not name can be closed as true. The number of answers from a list is shown for that reason. One reviewer refused such an answer; how often that happens is unknown.
- A folder between 64 KiB and what a question could carry over many days was told whole before, in principle. No such answer was found in five projects.
- A changed symbolic link below a folder still leaves the folder without evidence, `changed_path_not_file_or_directory`, as before.
- When a suspicion names a file that is no text before the folder that holds it, the smaller question leaves out both, and the folder waits. Reasons are recorded sorted by path, so the folder comes first today; nothing enforces that order.
- When several folders together bind too many paths, all are listed, also a small one.
- A file is taken as spoken of when the document has the words of its name in order, also when it means something else. That costs bytes, or an undetermined answer.
- A long document can still take 4 requests for each change below a large folder. How often is measured on an installed release.
- An edit that answers one reason changes the document, which closes the others, as every edit did before (ADR-0716).

## Verification

- `packages/repository-knowledge-runtime/test/freshness-unaskable-suspicion.test.ts`: a folder of 300 files, and folders of 250 and 10 files, are asked by a list and closed, and so is a folder of two files, one of them an image; a folder of 20 files is told whole; the stored request to the reviewer of a correction names the moves; a file that is no text, one that may hold a secret, and one that is not read stay open while the newer change is asked in the same cycle; the other reasons of one suspicion are asked and closed; a document that gets a new suspicion each cycle is asked each time.
- `packages/repository-knowledge-runtime/test/freshness-evidence-gaps.test.ts`: 256 and 257 files, a few large files, the files a document speaks of, what became of every file of each name, the count of names without room, a shared name written with its folder, the reviewer's 6 KiB, a folder with 4,000 subfolders, and a second question that carries what was lacked.
- `packages/repository-knowledge-runtime/test/freshness-document-pages.test.ts`: the split with the fewest requests, the names beside each part, and a row that no part fits beside.
- `packages/repository-knowledge/test/document-freshness-askable-question.test.ts`: which reasons are asked.
