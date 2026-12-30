# ADR-1132: Judge a turn by the documents that name the file it changed

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-0552](0552-check-changes-against-the-canon-that-names-them.md) (a document that names only a folder governs no turn), [ADR-0874](../../knowledge/store/0874-count-a-selected-source-as-read-when-a-call-showed-its-lines.md) (the part that names the file counts for that file), [ADR-0852](../../knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (section 5: what governs a change, and what reads it)
Related: [ADR-1130](1130-say-where-a-document-speaks-of-a-file-and-name-two-at-most.md) (the place Lervo points at), [ADR-1023](1023-let-any-current-document-that-names-a-file-govern-it-wherever-it-stands.md), [ADR-1039](../../knowledge/store/delivery-evidence/1039-leave-a-source-shown-only-in-cut-lines-possibly-read.md)

## Context

When a turn ends, Lervo asks which selected documents govern the files it changed and which of them it had not read before the edit. Two parts of that question were wrong (`pli_8e099550`):

- **A folder is not the file.** A document that writes `apps/cli/` governed every file below it. Such a mention says where a command runs or a package stands. The notice before the edit already names only documents that name the file itself (ADR-1022), so the check blamed a turn for documents Lervo never told it to open.
- **The place is not the document's start.** A source counted as read only when a call showed three of its lines from where it begins, or from where the output begins. ADR-1130 tells an agent to open a document at one line. An agent that did so with `grep`, or among other output, had still "not read" it.

## Decision

- **What governs.** A selected source governs a changed path only when it names the path itself. Whether a changed file has any current document at all still counts a document of its folder, so a turn that asked nothing is still `no_query`.
- **What reads.** A source is read for a changed path when a call showed its text (ADR-0874), or the whole of one of its parts that write the path. A part is a paragraph, list item, or table row, and all of its counted lines must be shown. Every such part of the document counts, not only the first one, which is the one Lervo points at.
- **For that path only.** The part read for one file says nothing of another file the document names.
- **Not `loaded`.** The part is a step of its own. `terminal.turn.observed` keeps saying that a source was loaded only when its own text was shown.
- **What introduces is no part.** A heading, a part that ends with a colon, and one that only lists paths or links say nothing of the path themselves: the rule stands above or below them. Shown, they leave the read unknown.
- **Unknown stays unknown.** A part of which only the line with the path was shown, which is what a search prints, leaves the read unknown: the rule may stand on a line the agent never saw. So does a part shown cut short, or with no line long enough to compare, or after a point where the path may already have been written, leaves the read unknown.

`partsNaming` in `packages/repository-knowledge/src/document-place.ts` finds the parts, `apps/cli/src/terminal-turn-reads.ts` looks for them and for the sources in one pass, and `apps/cli/src/turn-governance-verdict.ts` decides.

## Measured

The governed turns of two days of `lervo` were rebuilt from the transcripts and judged by the old and the new code on the same input. These numbers show the count changing, not agents reading more:

| Selected governing sources | Turns with one | Sources known | Read before the edit | Sources unknown |
| -------------------------- | -------------- | ------------- | -------------------- | --------------- |
| 2026-12-28, old            | 56             | 280           | 74 (26%)             | 12              |
| without folders            | 50             | 130           | 62 (48%)             | 10              |
| with parts, new            | 50             | 122           | 61 (50%)             | 18              |
| 2026-12-29, old            | 72             | 373           | 89 (24%)             | 0               |
| without folders            | 52             | 169           | 72 (43%)             | 3               |
| with parts, new            | 52             | 143           | 66 (46%)             | 29              |

Turns with a proven miss fell from 52 to 25 and from 72 to 33. Parts moved 12 turns to unknown; in all 12 a command that may have written any path ran before the part was shown.

- **The denominator.** 86 and 119 turns were recorded with a governing source; 61 and 79 could be rebuilt with their changed files. The others changed files that no commit in a worktree standing today shows. The old code gave the recorded numbers again for 24 of 61 and 50 of 79 turns, because the changed files, the index, and the text of the documents are those found today. Both counts share that error.
- **How often a line is enough.** Of 2,953 pairs of a document and a file it names in `lervo`, one line is a whole part that says something in 2,743 (93%), every line of a wrapped part is needed in 11, and no part says anything itself in 199 (7%). In `axli`, whose documents wrap their lines, they are 372 (39%), 579 (60%), and 11 (1%) of 962. Counting a part from the line that names the path, as the first draft did, called a search a read there. Eleven of its turns could be judged; too few to say how often that matters.
- **Cost.** Reading one of these turns took, at p95, 305 ms without parts and 522 ms with them, and 237 ms and 262 ms, at medians of 61 and 75 ms, and 38 and 52 ms, in one round per day on a busy Mac.

## Rejected alternatives

- **Count the part as a read of the source.** `loaded` would say that a document was read of which one row was seen.
- **Count only the place Lervo points at.** An agent that opens a later, better place would be blamed.
- **Compare with the days before.** The kept hours hold only sums, so the seven-day count of health cannot be counted again.

## Limits

- For seven days after an upgrade, the health count mixes turns judged both ways. It must not be read as a change in what agents do.
- A part counts by its own words. A rule in the paragraph beside it is not looked for, and a list item of two paths joined by a word counts as saying something: 2 of the pairs in each repository hold fewer than eight letters beside their names.
- A document can govern a folder by a rule for all its files. Such a rule no longer shows as missed. It still reaches the agent through the query and the owner rules.

## Verification

- `apps/cli/test/turn-governance-verdict.test.ts`: a source of the folder alone, and parts of this file, another file, cut short, and late.
- `apps/cli/test/terminal-turn-reads.test.ts`: which output shows a part, that a search which prints only the line of the path leaves a wrapped part, a heading, and an introducing item unknown, and that `loaded` does not change.
- `apps/cli/test/terminal-knowledge-use-path.test.ts`: a turn through the real hooks, from the shown part to the recorded count.
- `packages/repository-knowledge/test/document-place.test.ts`: where parts begin and end.
