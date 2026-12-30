# ADR-0885: Keep why a review sent work back as its author's lesson

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0726](../0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (what a `problem` verdict leaves in memory), [ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (why lessons miss where they apply)
Amended by: [ADR-0895](0895-judge-repeats-over-one-look-back-and-say-why-a-result-came-back.md) (returns, evidence, and the repeat measure), [ADR-1074](1074-bring-a-lesson-on-its-own-files-and-a-folders-lesson-again-only-at-a-write.md) (lessons on the file itself come before a folder's, and a named file is also looked for where the sender stands)
Related: [agent memory capture](../../../../specifications/knowledge/knowledge-store/agent-memory-capture.md#what-a-review-sent-back), [ADR-0701](../0701-take-agent-memory-from-work-records-not-from-reading-turns.md), pli_34cf6939707a412bbeb7ffe1

## Context

A reviewer who sends work back writes what is wrong, where, and what to change. That reason reaches the author once, in the call that returns the work. No later session gets it.

**Cause.** ADR-0726 removed the `feedback` entry of a `problem` verdict: the verdict is in the work's state, and the author's own `--learned` keeps the lesson. The work's state is shown while the work is open, not at the next edit of the same files, and `--learned` keeps only what the author chose to write. The code that built the entry stayed, without a caller, and its text left the reason out.

**How long a reason is.** The kept words of this Mac's work, up to 30 days and every repository, held 435 distinct `--problem` reasons on 2026-12-22. The median is 987 characters and the 90th percentile 1,781. An entry holds 600, so 53 of them fit in one. What to change often stands at the end.

**How often a correction repeats.** The memory report counts a corrected work as repeated when its worker was corrected before on one of its files, at any earlier time. It read 67.8% (82 of 121) for 2026-12-03 to 12-05 and 85.6% (131 of 153) from 2026-12-15. Work records begin at 2026-12-03T03:03Z, so the first window could look back at most two days and the last one 19. With the same look-back for both, over 12-03 to 12-06 and 12-15 to 12-22:

| Look-back | 12-03 to 12-06    | 12-15 to 12-22     |
| --------- | ----------------- | ------------------ |
| 24 hours  | 86 of 128 (67.2%) | 69 of 153 (45.1%)  |
| 48 hours  | 88 of 128 (68.8%) | 91 of 153 (59.5%)  |
| 72 hours  | 89 of 128 (69.5%) | 96 of 153 (62.7%)  |
| Any       | 89 of 128 (69.5%) | 131 of 153 (85.6%) |

The rise to 85.6% therefore comes from the growing history, not from more repeats. The share is still high. The later works also changed fewer files (16.0 against 28.7 for each corrected work), which lowers the chance of a shared file, so the fall is not proof that lessons work.

## Decision

1. **The reason is the author's lesson, in the reviewer's words.** `lervo work done --problem` writes it as `feedback` for the reviewed record's worker, or for the agent that asked when the review names no record. No AI call is made. The reviewer gets no entry.
2. **It is kept in parts, not cut.** A reason longer than one entry becomes up to four entries, split where a sentence ends, each saying its place, such as `(2/3)`. Four parts held 414 of the 435 reasons whole; three held 357. The last part says how many characters were not kept.
3. **It is on the files it is about.** Those are the files the reason names by path or by the end of one: in the whole reviewed change, compared with the default branch, else in the repository at the judged commit. A reason often blames a file the change did not touch. Outside the change a name counts only when it has a slash or a dot and is a file's whole path or an end only one file has, so a shared `index.ts` or a plain word names nothing there. The lesson is on the whole change only when the reason names no file.
4. **It comes first before an edit of those files.** Memory shares 1,500 characters with rules at each action, so the newest review's parts go ahead of other entries, and what does not fit comes at the next edit. A session start names such a lesson only when the session's work touches its files.
5. **What was not kept is said.** The verdict stands when the lesson cannot be written or has no files, and the command says which. It also says when Git could not compare the change, so that only the last commit's files counted, or could not list the repository's files.

The review's record and commit are evidence, not anchors: an anchor would mark the lesson stale as soon as the review closes. The retirement rules of ADR-0726 apply as to any entry.

## Consequences

- A reviewer's words become memory without the author choosing them. The author can supersede an entry, and one shown in 10 sessions without use goes to rest.
- `lervo work return` carried no reason in the command, so it left no lesson. ADR-0895 gives it `--reason`.
- The report's repeat measure looked back without a bound, so its share was not evidence of a rise or a fall. ADR-0895 gives both windows one look-back.

## Verification

Tests cover the parts, the files, the author, the order before an edit, the start, and the notes. On the installed build, over the 7 days from 2026-12-23T00:17Z, 281 of 400 judged corrections repeated an earlier mistake (70.2%), against 138 of 196 (70.4%) before: a difference of -0.2 points, with a 95% range from -8.0 to +7.6, so no fall was found ([ADR-1060](1060-count-a-repeat-when-the-same-mistake-returns-not-when-the-same-file-does.md)). 15 more corrections could not be judged. One model judged both windows. The lesson was seldom what was missing. Of the 281 repeats, 259 had it delivered in full before the result was handed in: 86 only before that work began, 68 during it without being named as used, and 105 during it and named as used. Of the other 22, 13 were never delivered, 6 were kept only after the result, and 3 had none. Whether a lesson came before the wrong line was written, and whether one named as used was applied, is not known.
