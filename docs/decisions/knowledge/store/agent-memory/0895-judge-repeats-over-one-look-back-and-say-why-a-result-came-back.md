# ADR-0895: Judge repeats over one look-back, and say why a result came back

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0885](0885-keep-why-a-review-sent-work-back-as-its-authors-lesson.md) (returns, evidence, and the repeat measure)
Amended by: [ADR-0896](0896-keep-a-failed-check-as-the-lesson-of-the-agent-that-pushed-it.md) (failed checks are kept), [ADR-1060](1060-count-a-repeat-when-the-same-mistake-returns-not-when-the-same-file-does.md) (decisions 1 to 3: a repeat is the same mistake)
Related: [ADR-0726](../0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md), [agent memory performance](../../../../specifications/knowledge/knowledge-store/agent-memory-performance.md#how-the-report-counts), [agent memory capture](../../../../specifications/knowledge/knowledge-store/agent-memory-capture.md#what-a-review-sent-back), pli_744874952e21e2d1277e1db0, pli_e7c5e7356c4db0a7ec5f8064

## Context

**The target could be met by doing nothing.** The repeat target was half of 67.8%, a share that looked back over every record kept. It rises as records grow, and with one 24-hour look-back it had already gone from 67.2% to 45.1% before ADR-0885's lessons were installed. It also counted a work as repeated when any one of its files repeated, so works with more files met it more easily.

**Some reasons still left no lesson.** What sent work back, on this Mac's lervo store:

| Kind                            | Count                                                      | Lesson before this decision                |
| ------------------------------- | ---------------------------------------------------------- | ------------------------------------------ |
| `problem` verdict               | 240 since 2026-12-15T14:00Z                                | Yes, from ADR-0885                         |
| Result returned with no verdict | 27 on work that is not a review, words kept for 15         | None: the command took no reason           |
| Owner's correction of one agent | 0 of the 240 entries of the one agent read; others unknown | An entry on no file, so no edit brought it |
| Failed pull request check       | 373 runs on 88 branches, 2026-12-15 to 12-22               | None                                       |

## Decision

1. **One look-back for both windows.** An earlier correction counts within 24 hours before the work's first one. Both windows use the same named constant.
2. **The share of files is judged.** Each corrected work gives the share of its files that repeat, and the measure is their mean. Works count the same whatever their size. The older count of works stays in the report and judges nothing.
3. **A new baseline.** The window is the seven days before v0.105.3 was installed, the last release without ADR-0885's lessons. It reads 21.7% over 110 corrected works, so the target is at most 10.8%, judged with at least 30 corrected works in each window.
4. **A return says why.** `lervo work return` of a result needs `--reason`, unless it names a `--commit`. The reason goes with the record to its next holder and becomes the worker's lesson by ADR-0885's rules.
5. **A lesson names the work it is about.** A review's lesson has the reviewed record as evidence, beside the review, so the effect of earlier entries on that work can be read.
6. **An owner's correction is on files.** They are those the owner's words or the stored text name, else those the answered agent turn names. The answered turn's files only say where to bring the entry, so it is marked (`pathsFrom`) and does not rest when they are gone (ADR-0726 decision 4); an entry on files the owner or the text named still does. When the files cannot be listed, the notice says that no edit brings the entry.

**Failed checks are left out.** Lervo does not read pull request checks, so keeping their failures needs a reader of an external system with its own contract. [ADR-0896](0896-keep-a-failed-check-as-the-lesson-of-the-agent-that-pushed-it.md) adds it.

## Consequences

- A sender must write a reason to return a result. A script that returns results without one is refused before anything changes.
- 21.7% is not comparable with the 67.8% or 85.6% reported before.
- In the seven days before the baseline window, 2026-12-08T14:19Z to 12-15T14:19Z, the same measure read 38.4% (63 corrected works). It fell without ADR-0885's lessons, so a later fall alone does not prove that lessons caused it. The report shows work with and without a lesson beside it.

## Verification

Tests cover the look-back, the share, the required reason and its refusals, the lesson of a return, the files of an owner's correction, and that it outlives the answered turn's files but not a file the owner named. On the installed build, over the 7 days from 2026-12-23T00:17Z, 281 of 400 judged corrections repeated an earlier mistake (70.2%), against 138 of 196 (70.4%) before: a difference of -0.2 points, with a 95% range from -8.0 to +7.6, so no fall was found ([ADR-1060](1060-count-a-repeat-when-the-same-mistake-returns-not-when-the-same-file-does.md)). 15 more corrections could not be judged. One model judged both windows. `lervo agent memory report` gives the file-based share this decision set: 257 of 1,227 results whose file already had a lesson were sent back again (20.9%), against 677 of 2,553 before a lesson (26.5%). The 10.8% of this decision is missed, and so is the 13.2% the report asks for, half of the share before a lesson. [ADR-0885](0885-keep-why-a-review-sent-work-back-as-its-authors-lesson.md) says where the lessons of the repeats stopped.
