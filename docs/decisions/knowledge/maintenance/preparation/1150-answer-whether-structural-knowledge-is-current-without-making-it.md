# ADR-1150: Answer whether structural knowledge is current without making it

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-1107](1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md) (what the plans of an inspection do after an edit)
Amends: [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md) (one more keyed cache, `concept-files`)
Amended by: [ADR-1163](1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md) (what the scan of an inspection costs after an edit)
Amended by: [ADR-1188](../cycle-observation/1188-follow-only-what-changed-in-the-residents-discovery.md) (the answer names the entrypoints a plan would create)
Related: [ADR-0934](0934-plan-structural-knowledge-from-the-repository-alone.md), [ADR-0713](../../repository/layout/0713-hold-only-the-registry-file-lervo-cannot-read.md), [ADR-0583](../../repository/layout/0583-hold-moves-that-overfill-a-directory-and-report-existing-overflow.md)
Work record: `pli_a5403572`

## Context

An inspection asks three plans whether the repository's layout, its structural knowledge, and its instruction bridge are current. ADR-1107 let them share one scan that reads only what changed, but each plan still did work for every document. After an edit of one file, in a clone with twice the documents, the layout and structural plans took 1.7 times the CPU time.

Three things made up most of it:

- The structural plan wrote every concept, page, and state file, and compared each with the one on disk. The inspection then asked only whether all of them were unchanged.
- Each plan read and decoded the whole concept registry, one file for every document.
- The layout plan hashed the list of every document twice and asked every path anew what its folder already told.

## Decision

### An inspection asks a question, not for a plan

`inspectStructuralKnowledge` in `packages/repository-knowledge/src/structural-currency.ts` gives the status a plan would have and whether every file is as the plan would leave it. `apps/cli/src/terminal-knowledge-lifecycle-steps.ts` asks it. Commands that write still make the plan.

After an edit, the snapshot ID at the head of `inventory.json` differs from the scan's (`packages/repository-knowledge/src/state-projections.ts` reads only that head). A plan would then write at least that file, so the answer is "not current" as long as nothing stops the plan. That is all that is left to show. Each step that can stop a plan has a counterpart here, and no output is made for it:

- The layout contract has no blocker, and the claims, the relations, the earlier state files, and the ignore file of the pages can be read. The plan's own functions are asked, so they refuse in the same words.
- What an earlier generation, or a write that never ended, recorded and this one does not write lies in the repository and can be read. The plan's own function is asked (`packages/repository-knowledge/src/stale-generated-files.ts`), of every recorded path but the places named below.
- Each concept is within the registry's bound, told from the lengths of its path and title.
- Each page is within the policy's limits. The pages themselves are made for this, without their hashes.
- Each place the plan writes to is free or holds what it may replace: a page that begins with the Lervo header, or a regular file of Lervo's own state that opens for reading. A link is not followed, a pipe is not waited for, and each folder of that state can be entered.
- README.md and AGENTS.md are the repository's own, or absent.

Where one of the other steps does not show, the whole plan is made and asked. When several files stop a step, the refusal names the one that stands first in its list, not the one whose look ended first (`packages/repository-knowledge/src/all-in-order.ts`), so the plan and the short way name the same one. The short way gives one answer of its own, "ready and not current"; every other answer and every refusal is the plan's. `lervo terminal status` names the same issue codes as before.

### The concept registry is read once and kept

`packages/repository-knowledge/src/concept-registry-reading.ts` reads the registry for the layout plan, the bridge (`packages/repository-knowledge/src/instruction-bridge.ts`), the lint, and the question above. A concept file is opened again only when its stamp changed (ADR-0829), and what it decoded to is kept in `concept-files`, a cache beside `document-facts` under the rules of ADR-0831. A file that was written less than two seconds before it was looked at, or between the look and the reading, is not kept. A kept value is checked against the concept contract each time. A file that must be held (ADR-0713) is never kept, so it is looked at again each time. When the registry cannot be read as a whole, nothing is handed on, and each plan reads it and says why.

### What a folder or a page decides is asked once for it

- The layout plan asks once for a folder whether the texts in it decide its documents' places (`packages/repository-knowledge/src/repository-layout-source-classification.ts`), looks at references only when a document moves, and takes layout findings without the hashes of an authorization (`packages/documents/src/document-layout.ts`).
- A navigation page works out its own folder once for all its links (`packages/repository-knowledge/src/structural-navigation.ts`).
- The recorded generations are read once with the scan and handed on (`packages/repository-knowledge/src/recorded-generations.ts`).
- The kept facts of a document are found by the scan's own source, not by a key written for each question.

What structural knowledge says of a scan now lives apart from the plan: `packages/repository-knowledge/src/structural-outputs.ts`, `packages/repository-knowledge/src/structural-concepts.ts`, and `packages/repository-knowledge/src/structural-entrypoints.ts`.

### Failure and privacy

No code, event, or state is added. `concept-files` holds only what the concept files hold: IDs, titles, paths, and hashes. A cache that could not be stored is named like the others (ADR-1107), and one that cannot be read counts as absent.

## Measurements

Two clones of this repository, one with 2,318 documents and one in which every document stood twice, 4,638. Each had written structural knowledge and one edited line in one TypeScript file. Each run was a new process and timed the first call of each plan, without the scan. CPU time in ms, checkout builds:

| Plan              | Documents | Before, median | Range          | After, median | Range     |
| ----------------- | --------: | -------------: | -------------- | ------------: | --------- |
| Layout            |     2,318 |          1,250 | 1,185 to 1,329 |            80 | 73 to 88  |
| Layout            |     4,638 |          2,142 | 2,039 to 2,260 |            84 | 76 to 184 |
| Structural answer |     2,318 |            846 | 775 to 952     |            36 | 31 to 39  |
| Structural answer |     4,638 |          1,372 | 1,262 to 1,419 |            42 | 39 to 49  |

Seven runs each, both builds and both clones in turns, at load 25 to 32. The bridge is not planned while structural knowledge is not current, before and after.

Both together went from 2,122 to 118 ms at 2,318 documents (104 to 124 ms after), and from 3,514 to 125 ms at 4,638 (115 to 227 ms). The difference between the two sizes is now within the spread of the runs. Fourteen earlier runs of nearly the same code, without the old build between them, gave medians of 114 and 130 ms.

The question about earlier files, the ignore file, and unreadable state was added after these runs. Seven more rounds, in turns with the build of the table at load 19 to 27, gave 116 ms (91 to 130) at 2,318 documents and 126 ms (106 to 132) at 4,638; the build of the table gave 110 and 131 ms.

Reading and storing the registry is now part of the scan. In the same runs the scan's median was 1,995 ms where it was 1,855, and 2,285 where it was 2,234.

These are builds in a checkout. The time in an installed release is unknown.

## Limits

- Known defect, not accepted: the work is not strictly constant. Each document is still put in its group and given its line of a page, each page's first line is read, and each recorded path is matched with the names of its place. The medians differ by 7 to 16 ms for 2,320 documents.
- Known defect, not accepted: the scan looks at every file ([ADR-1163](1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md)), so its cost still follows the repository. `pli_60cdaa13866bfbabaf4ad207` holds the work that removes both.
- With nothing edited since the last write, the answer can be "current" only after comparing every file, so the whole plan is made: 665 ms at 2,318 documents against 745 ms before (five runs each). The recorded lifecycle (ADR-0356) answers a second question about the same revision.
- A repository whose README.md or AGENTS.md Lervo generated always makes the whole plan.
- After going back to a release before this one, a record that `concept-files` could not be stored may show as `stopped_preparation_unread`, since that release does not know the name.

## Alternatives

- **Patch the last plan with what changed.** Pages, collisions, and the bundle depend on all documents, so a patch needs the whole last result in memory or on disk, and one more thing to prove equal. The question needs none of those bytes.
- **Compare the snapshot ID and stop there.** A plan that is blocked or refused would then be reported as one that waits to be applied.
- **Drop the check of the pages' limits.** It is most of what still grows, but a policy limit that a page passes would be reported only when a plan is applied.

## Verification

- `packages/repository-knowledge/test/structural-currency.test.ts` compares each answer with the whole plan's, and says whether that plan was made for it: before the first write, after one, after edits, additions, removals, and moves, with a person's file, a link, or a folder in the place of a page, of each state file, and of a concept, with a pipe in the place of a page and of the inventory, with each file of Lervo's own unreadable, with an empty folder of the state that cannot be entered, with the record of a write that never ended, with a moved publication root, with a recorded path that is stale, outside the repository, or below a file, with an entrypoint that is absent or generated, and for each refusal.
- `packages/repository-knowledge/test/all-in-order.test.ts`: of several failures the first in the list is thrown, whichever ended first.
- `packages/repository-knowledge/test/concept-registry-reading.test.ts`: only a written file is opened again, one with the same size and time included; a held, a racy, and a changing file are not kept; the registry digest is that of a full reading.
- `packages/repository-knowledge/test/configured-scan-kept-files.test.ts`: all three plans and the lint give the same answer with what the scan hands on as without it, and a folder's answer is that of each path in it.
- `packages/repository-knowledge/test/generated-header-file.test.ts`, `packages/repository-knowledge/test/structural-navigation.test.ts`, and `packages/documents/test/document-layout.test.ts`: what counts as a generated page, links equal to resolved paths, and findings equal with and without operations.
- `apps/cli/test/terminal-knowledge-lifecycle-steps.test.ts`: the inspection hands the registry to each step and names the status of knowledge that is not current.
