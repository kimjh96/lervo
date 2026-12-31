# ADR-1074: Bring a lesson on its own files, and a folder's lesson again only at a write

Status: `accepted`
Accepted: 2026-12-28 by the acting product owner (pli_9c916e85)
Decision date: 2026-12-28
Amends: [ADR-0726](../0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (which files a large change's lesson is delivered on, how often a text comes, and the size budget of a tool call's memory), [ADR-0885](0885-keep-why-a-review-sent-work-back-as-its-authors-lesson.md) (which lessons come first in a call's room, and where a file a reason names is looked for), [ADR-0896](0896-keep-a-failed-check-as-the-lesson-of-the-agent-that-pushed-it.md) (a failed check's lesson is also on the places its log names with a line), [ADR-1071](1071-judge-a-lesson-again-when-its-ground-changes.md) (which files the lines a lesson rests on are read in), [ADR-0693](../0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (how often an entry's text comes in one session), [ADR-0886](../call-acts/0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md) (a look after a held call that left lessons due)

## Context

The owner asked on 2026-12-28 why context fills and compacts faster, and to fix the cause without losing what works. Between 2026-12-21 and 12-28 the memory text beside tool calls grew from about 59 to 596 tokens per request.

A lesson holds at most 16 paths. A lesson from a larger change kept the folders of its files instead, so it came with every file in them: a change of 40 files under `apps/cli/src/` made its lesson one on the 1,171 files there. On 12-28, in one agent's deliveries, 73% of the memory text (1,248,746 characters) matched only a folder above the file and 20% the file itself. Each compaction also empties the delivered set, so the same folder lessons came back with the next look: 88 to 90% of the text on 12-25 to 12-28 had already reached the same session.

Two other parts of the growth are not this decision's. Command results per request rose with the change of model on 12-22: all seven sessions that held both models show 2.2 to 4.1 times the characters per command, and Lervo's own commands are under 10% of the results. Reading again after compaction follows how often a session compacts, which [ADR-1055](../../../execution/providers/resource-limits/1055-leave-a-hosted-sessions-compaction-window-to-its-provider.md) and pli_3e3aa759 own: on 12-28, 6% of what a session read was already in the same context, both under Claude's own limit and under the old one, while 29% and 49% had been read before an earlier compaction.

## Decision

1. **A lesson keeps its files.** `scope.files` holds the exact files, 1 to 512, when they are more than `scope.paths` holds. The files then decide what the lesson is delivered on; the folders in `paths` stay for a CLI that does not know the field. A change of more than 512 files keeps its folders alone, and the command that keeps the lesson says so.
2. **Older lessons get theirs once.** The knowledge resident reads the commit each review or check lesson rests on and adds its files. A lesson whose commit Git no longer holds, or whose files do not cover its folders, stays as it was: nothing is narrowed on a guess. When Git holds a commit but gives no answer, the other lessons are still written, the step fails with its reason (`lesson_files` in the step record), and the next cycle tries again.

   A reason work was sent back for also gets the files it names that stand on the base branch, and so does every other part of the same reason. What a reviewer asks for is often a file the fix then makes, which neither the judged change nor its commit holds: without this, 7 of the 136 sent-back lessons filled on 2026-12-28 no longer came on such a file inside their own folders. The files named count toward the 512. A new reason looks there too, in the sender's checkout, after the change and the judged commit; a file found only there joins the whole change, since it is where the fix went and not all the reason is about.

   A failed check's lesson gets the files its log names with a line (`path:line`) that stand in the commit, also outside its change. A log names the place that failed that way, and mostly names a tool it only ran without one ([ADR-0896](0896-keep-a-failed-check-as-the-lesson-of-the-agent-that-pushed-it.md)). Of the 31 lessons this filled again on 2026-12-28, 19 got the failed test alone, 8 a source file of the stack, and 4 the check or build script that threw. A new lesson from a check keeps the same places. Without this a filled lesson no longer came on the test that failed when the change had not touched that test. What a log names without a line adds nothing: in the lessons read on 2026-12-28 those were check scripts and review documents, and seldom a file such as `README.md`.

   The filling keeps the version of its rules, so a store an earlier version filled is filled once more, and a lesson that lost its failing test gets it back.

3. **An agent's own lesson on a folder comes with the first look inside it, once per session.** After a compaction another read does not bring it again; a write there does. A changed text counts as new. What a review or a check said, and a lesson on the very file, still come again at the next look after a compaction.
4. **The closest comes first.** In a call's room, lessons on the file itself go before those on a folder above it, and among each what was judged goes first.
5. **A lesson on the called file has 3,000 characters, a folder's lesson 1,500.** A file often carries several lessons. While folder lessons came with every file, they had often come before the file was opened; once each comes on its own files, they come together, and 1,500 characters did not hold them. A folder's lessons are taken only while the whole text stays within the 1,500 of ADR-0726. No text is ever cut to fit; one that does not fit waits for a later call.

   **A commit also brings the lessons on what it takes**, and so do files a look at the checkout found. Until now those brought rules only, so a file written by a program could be committed before its lesson came. Such a step stands for many files, so its folder lessons share the 3,000. Every room is within what the provider still takes whole. A session start is no call: its rules and lessons together keep the room the start leaves them, 2,000 characters at most. The size budget ADR-0726 set for `tool_call` is 3,000 for all of these.

6. **A lesson rests on its files.** The upkeep of ADR-1071 asks about a lesson again when a line of its files moved. It read `scope.paths`, and a folder has no lines, so a lesson from a large change was never asked about for its lines. It now reads `scope.files` where a lesson has them, and a lesson that just got its files is compared with the lines of the time it was written. A question shows six files at most, so those whose lines moved come first.

7. **A held call carries rules alone, and its lessons come with the first call that runs.** The rules of every step of a call are chosen first and take their room first; the memory follows only when none of them denies the call, in the room the whole answer has left. A held call can use up every rule for editing, after which nothing would look at the checkout again, so the session keeps that a look found files on a held call (`lessonsDue`), and the next call looks at once. Without this, a lesson on a file an earlier command wrote rode on the denial of a commit, or never came after the denial of a program Lervo does not read.

No text is cut.

## Alternatives

- **Raise the bound of 16 paths.** An installed CLI refuses an entry with more, so the lesson would vanish there until every process is upgraded.
- **Bring folder lessons only at a proven write.** On the three days replayed below it lost 2 of 42, 2 of 93, and 6 of 72 lessons that agents said had changed their work.
- **Never repeat a text after a compaction.** The summary does not promise to keep it, and repeated mistakes are the outcome lessons exist for.
- **Keep 1,500 characters for a file a call opens.** Fewer lessons were then in context at a write and at a read than in 0.109.0; see the consequences.
- **Resolve an agent's own folder lessons to files as well.** An agent may name a folder on purpose. It lost 8 of 93 used lessons on 12-27 and 6 of 72 on 12-28.

## Consequences

Two measures were taken against the release before this change, 0.109.0.

**The real hooks of both builds** ran the same 484 recorded calls of 8 sessions on equal copies of the store, once each. A pair is one lesson and one file the call names. The Mac was loaded, so both builds had 14 seconds for a hook instead of 3.

| Measured                                              | 0.109.0    | This change    |
| ----------------------------------------------------- | ---------- | -------------- |
| Lessons on the written file, in context at the write  | 386 of 661 | 477 of 661     |
| Lessons on the read file, in context at the read      | 384 of 702 | 538 of 702     |
| Lessons on a committed file, in context at the commit | 36 of 151  | 127 of 151     |
| Commits with at least one of those lessons            | 16 of 31   | 31 of 31       |
| Owner rules missing at a call                         | 0          | 0              |
| Characters beside the calls                           | 610,289    | 542,177 (−11%) |
| Refused calls                                         | 27         | 25             |

**The deliveries of three days** were replayed from the recorded tool calls, with the selection on `main` before this change and with this one, on the lessons as the filling leaves them. 12-28 ends at 12:46 UTC, when the lessons were copied. Sessions whose agent is unknown are left out.

| Measured, before → after                                      | 12-26 (6 sessions)      | 12-27 (10 sessions)          | 12-28 (14 sessions)          |
| ------------------------------------------------------------- | ----------------------- | ---------------------------- | ---------------------------- |
| Memory characters                                             | 485,643 → 450,655 (−7%) | 7,165,075 → 5,607,781 (−22%) | 4,253,942 → 3,072,491 (−28%) |
| Lessons on the written file, in context at a possible write   | 1,344 → 1,604 of 1,726  | 10,822 → 14,739 of 18,139    | 5,207 → 7,410 of 11,246      |
| Lessons on the read file, in context at the read              | 969 → 1,083 of 1,130    | 15,918 → 19,119 of 24,273    | 6,428 → 7,956 of 11,287      |
| Lessons an agent said had changed its work, given before that | 25 → 25 of 30           | 75 → 76 of 91                | 59 → 61 of 71                |
| Lessons on a committed file itself, in context at the commit  | 80 → 133 of 148         | 1,778 → 2,601 of 3,647       | 927 → 1,255 of 2,268         |
| The same, just before the commit's own look                   | 80 → 97                 | 1,778 → 2,136                | 927 → 1,008                  |
| All lessons on a committed file or its folders, at the commit | 112 → 162 of 184        | 4,964 → 4,246 of 7,759       | 2,457 → 1,933 of 4,282       |
| The same, given to the session at any time before the commit  | 178 → 183               | 7,007 → 6,924                | 3,542 → 3,433                |

- **What it costs.** The last two rows fall on 12-27 and 12-28: a folder's lesson is in the context of fewer commits.
- **A file with many lessons gets only what one call holds.** In one of the 8 sessions the lessons in context at a write fell from 52 to 33. Its two files have 10 and 26 lessons; 0.109.0 had spread those over many earlier calls on other files, and one call holds 2 to 4 of them. A later call on the file brings the next ones.
- **What the replay leaves out.** It gives the rules no room, so a commit whose rules fill the answer brings fewer lessons than counted here, and it does not play a held call and its repeat apart. The hook tests cover those.
- **Where a lesson on a written file still waits.** While no rule for editing is awaited, neither a read nor a program Lervo does not read looks at the checkout ([ADR-1067](../call-acts/1067-hold-a-program-lervo-does-not-read-until-the-rules-for-written-files-are-whole.md)), so the lesson comes with the next commit Lervo reads. A commit made inside such a program goes without it, as before this change.
- **Why 3,000, and why for a read and a write too.** With 1,500 characters for the called file, 0.109.0 had 33 pairs more at a write and 25 more at a read in an independent run of the hooks: the lessons that used to come early with other files' calls now waited together for one room. Replayed over the three days, 1,500 left the lessons on a committed file just before its commit at 1,625 of the former 1,778 on 12-27 and at 728 of 927 on 12-28. With 2,000 they still fell on 12-28, to 856; with 2,500 they rose by 17; with 3,000 they rise on all three days. 6,000 would bring 15% more of them on 12-27 and 22% more on 12-28 for 14% and 20% more characters.
- **Time.** Choosing the lessons of one step took 13.0, 16.5, and 17.3 ms at the 95th percentile of the three days in the replay, against 11.9, 15.4, and 15.9 ms before, on a loaded Mac; the target is 20 ms. The whole hook took 3,111 ms at the median and 5,896 ms at the 95th percentile, against 3,151 and 5,926 ms before, under the same load.
- **More questions about old lessons.** Of the 154 lessons with files in a copy of 4,980, 60 had a line that moved since they were written, so they become due once: 1,053 → 1,113 in all, whether or not a session was given them. Ten merges later 11 more were due without this decision's files and 14 with them. A first look took 11.8 s against 10.1 s, one after ten merges 2.4 s against 1.9 s, and one with nothing landed under 0.1 s, each run once on a loaded Mac. Choosing what one question shows took 210 ms at the median and 272 ms at most.
- **Memory of the first look.** Its peak grew by about 110 MB, from 128 to 239 MB above the start, in one run on that copy. It happens once per checkout and version of the rules.
- **Lessons already judged.** The filling changes what a lesson names, so one judged "keep" under [ADR-1071](1071-judge-a-lesson-again-when-its-ground-changes.md) before it was filled is asked about once more, without the seven days between two questions. A lesson an agent brought back from rest loses that mark and may be judged again; it still rests only after two answers. This is read from the code, not run.
- **What the filling still misses.** A file a reason names that stands only on an unmerged branch is not found, and the filling runs once per checkout and version of its rules, so it is not looked for again until those change.
- A replay cannot show whether an agent follows a lesson; it shows only what would have reached it.

- The seven-day measure of [ADR-0895](0895-judge-repeats-over-one-look-back-and-say-why-a-result-came-back.md) still reads `scope.paths`, so its baseline does not move with this change.
- An older CLI keeps `scope.files` when it reads an entry and delivers on the folders, as before. When two writers' texts are kept beside each other, the shared version falls back to folders.

## Verification

- Tests: 106 files that name a changed module, a lesson, or the hooks, 1,664 tests passed, 0 failed, with the called file's room and the places a check's log names; two more tests were added after it.
- Seeded defects: 34 in the code of those two parts. The tests caught 32, and the two added tests catch the others. Of 118 seeded in the earlier parts, the tests catch 115 and the type check 1; the other 2 leave the answer the same.
- The filling, run on a copy of this project's store and a clone of its repository: 194 lessons on folders got their files and 3 kept their folders. A store the first version of the rules had filled got the missing places in 31 lessons and then held the same scopes as one filled once, 5,054 of 5,054. A second run changed nothing.

Not measured: the installed product. The day after a release holds this, the characters per request, the used lessons, and the share of repeated mistakes are read again under pli_97886bde, and files that carry many lessons are counted apart there.
