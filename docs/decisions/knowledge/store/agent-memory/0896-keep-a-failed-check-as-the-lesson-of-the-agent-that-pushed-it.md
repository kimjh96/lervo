# ADR-0896: Keep a failed check as the lesson of the agent that pushed it

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0895](0895-judge-repeats-over-one-look-back-and-say-why-a-result-came-back.md) (failed checks were left out), [ADR-0700](../../../coordination/work-records/0700-call-agents-only-when-work-changes.md) (what may read GitHub), [ADR-0701](../0701-take-agent-memory-from-work-records-not-from-reading-turns.md) (decision 6: an entry's text may also be the words of a failed check, still written by no AI)
Amended by: [ADR-1074](1074-bring-a-lesson-on-its-own-files-and-a-folders-lesson-again-only-at-a-write.md) (a place the log names with a line)
Related: [ADR-0885](0885-keep-why-a-review-sent-work-back-as-its-authors-lesson.md), [ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md), [agent memory capture](../../../../specifications/knowledge/knowledge-store/agent-memory-capture.md#what-a-failed-check-said), pli_768641c0b8dc74c18d2df540

## Context

A pull request check that fails says what was wrong and where. The agent that pushed the commit fixes it, and nothing keeps it: the next session edits the same file without knowing. ADR-0895 counted 373 failed workflow runs on 88 branches from 2026-12-15 to 12-22 and left them out, since Lervo had no reader for them. That count is of runs, not of lessons: it includes runs that only repeat another run's failure, runs a later attempt passed, and branches no agent pushed.

## Decision

1. **A push is queued, not watched.** When a turn ends, Lervo already looks at the commits it pushed. It now also queues each of them with the agent and the branch. A push that cannot be queued keeps the turn's marker, so the next turn end tries again.
2. **A commit is read once its checks are settled.** That is when a later push replaced it, the default branch holds it, or a day passed, and never within ten minutes of the push. The knowledge resident reads it in the background, oldest first, and starts reads for one minute a cycle. A commit whose checks still run is read again after an hour, or after as long again as it had waited when that is longer, and at the latest when the day passed.
3. **Only a failure that stood counts.** A cancelled or skipped run judged nothing. A failure that a later run of the same check passed is left out. A run is of the same check when the same workflow ran the same job, in any attempt or for any event. Two checks that only share a name are not, and when the workflow is unknown the failure stays.
4. **A report is not a cause.** A check that ran no job, only posted a result, is left out when a job failed, so one still open does not hold the commit back then. A job that started after another job of its group failed, and that names no file of the change, is named in that job's lesson. One that started after a cancelled job of its attempt ended, names no file, and followed no failure teaches nothing: it repeats the cancellation. When its reason could not be read, whether it names a file is unknown, so it stays, as unread.
5. **The lesson is in the check's own words:** its name, the commit, and the end of its reason. It is on the files that the reason names, among those the change or the next push touched, and on those the next push touched. When the reason names none and the next push left the change's files alone, it is on the whole change. A file neither touched is used only when the log names it with a line (`path:line`) and it stands in the commit: that is the place that failed ([ADR-1074](1074-bring-a-lesson-on-its-own-files-and-a-folders-lesson-again-only-at-a-write.md)). Named without a line it is not used, because a log also names the tools it ran.
6. **It is delivered as a review's reason is,** before an edit of its files: after what a review sent back, and before other memory.
7. **GitHub is behind a port** (`CheckForge`: the runs of a commit, and the reason of one run). One adapter runs `gh`. The rest names no forge. A read that fails gives a fixed code, never what `gh` printed: `forge_unsupported`, `forge_tool_missing`, `forge_signed_out`, `forge_refused` (the account may not see the repository), `forge_rate_limited`, `forge_gone` (such as deleted logs), `forge_rejected` (any other refused request), or `forge_unanswered`.
8. **Unread is said.** While a commit's checks cannot be read, the step counts as failed and `agent_memory_step_failed` shows it. The commit is tried again after an hour, and given up, with a count, after seven days or past 1,024 waiting commits. A reason that holds for every commit (`forge_tool_missing`, `forge_signed_out`, `forge_rate_limited`) ends that cycle's reads, also when it was met while reading a reason: it says nothing of the commit, so the commit stays queued however old it is. When no remote is on a GitHub host `gh` knows (`forge_unsupported`), the waiting commits are let go with a count, and the step does not fail.

**What this keeps of ADR-0700.** No agent is called, no record moves, and nothing waits for a check. A check that fails later is still new work. Only a lesson is written.

## Consequences

- A host where `gh` is not signed in shows `forge_signed_out` after an agent pushes there, even for a repository that is not on GitHub: `gh` asks for the sign-in before it looks at the remote.
- `gh` gives the same answer for a repository on another forge and for one on a GitHub Enterprise host it is not signed in to. Lervo does not guess from the host name, so it lets the commits of both go, and their failed checks give no lesson. After `gh auth login` for that host, later pushes are read; the commits let go are not.
- A real failure that names no file is lost when its job started after a cancelled job of the same attempt. Its commit shows only the cancellation, and nothing in the runs tells the two apart.
- A test that broke outside the change and its fix is among the lesson's files when the log names it with a line, and otherwise only in the lesson's text.
- A job that only followed another keeps its name in the lesson, not its reason.
- A merge conflict names no file, so its lesson is on the files, or the directories, of the whole change.
- Knowing the workflow and the attempt costs one more GitHub read for a commit with a failure, and one for each failing workflow run that was run again. Sixteen real failed commits took 1.1 to 24.0 seconds each to list on 2026-12-23, three at a time; the slowest had 334 runs. One of them went unanswered once and was read the next time.
- Of those sixteen, twelve had failed only after a cancellation and give no lesson; the other four give five lessons.

## Verification

Tests cover the queue and its bounds, when a commit is due, reruns, namesakes, cancelled runs, reports and followers, the files of a lesson, the `gh` adapter, the resident's step with its unread failure, and the order before an edit. The installed count of seven days is at the end of this section. Whether the same failure returns less is unknown.

**Changed on 2026-12-27.** Decision 2 allowed four commits a cycle, and decision 8 gave up past 256. On the installed build, the 24 hours from 2026-12-26 03:27 UTC had 26 cycles with this step in the Lervo repository, so at most 104 reads, and that day had 239 pushes. 236 commits waited unread, and 2 of 29 branch commits with a failed run had left a lesson. A sample of 24 waiting commits took a median of 0.69 seconds and at most 1.28 seconds to list its checks; 10 of them had a failed run, whose reasons take longer to read. A limit on time bounds the cycle as the count did, without falling behind when commits are quick to read. On the installed build the queue does not stay empty: see the count below.

**Changed again on 2026-12-27.** Two gaps were found in review of the change above.

- A commit more than a day old whose reason met the request limit was written as "could not be read" and left the queue, against decision 8. `readFailures` in `packages/repository-knowledge-runtime/src/agent-memory-failed-checks.ts` now lets a reason that holds for every commit through, so the commit waits.
- A commit left with only a report nobody closes was read every hour for a day. A simulation repeated one real day of 239 pushes for five days, with 51 of them never closing and a cycle every 55 minutes. Waiting twice as long each time took the reads from 3,370 to 1,933 and the median cycle's reads from 51 to 27 seconds, and left the same 65 commits at the end of days two to five. Doubling the wait delays a lesson by at most as long as its checks had already run, and never past the day. The bounds of the queue in `packages/repository-knowledge-runtime/src/agent-memory-pushed-heads.ts` do not change.

`packages/repository-knowledge-runtime/test/agent-memory-failed-checks.test.ts` covers both, and each reason that does or does not end a cycle's reads.

**Counted on the installed build, 2026-12-23 05:40 UTC to 2026-12-30 05:40 UTC (CLI 0.105.7 to 0.111.5).** In the Lervo repository, 535 failed workflow runs fell on 275 commits, 140 of them on 116 branches that agents pushed.

- An agent can read only its own lessons, so commits were matched with lessons for one agent. 27 of its commits had a failed run, and 2 of these passed when run again. Of the other 25, by 2026-12-31 09:00 UTC, 18 had left a lesson, 4 still waited unread, and 3 had left none. In two of those three the failure came after an earlier run had passed; why they left no lesson was not looked into. For the commits of the other agents the share is unknown.
- All 31 lessons that agent got in the seven days name a file and a reason.
- Lessons of failed checks on 90 subjects reached 6 agents: 183 deliveries were loaded, 47 more went to sessions that never confirmed them, and 8 were acknowledged as used.
- A lesson came late. From the failed run to the lesson, the median was 13.8 hours over 7 lessons for the failures of 2026-12-24 to 12-27 and 9.4 hours over 5 lessons for those of 12-27 to 12-29. Four lessons that joined an earlier one are left out of both. The one lesson so far from the failures after 2026-12-29 07:14 UTC took 42 hours. The step had not run between that time and 2026-12-30 14:00 UTC, because full cycles gave their turn to waiting repositories before they reached it. In the 24 hours before 2026-12-31 09:00 UTC it ran 6 times, and the queue went from 321 to 342 commits.
