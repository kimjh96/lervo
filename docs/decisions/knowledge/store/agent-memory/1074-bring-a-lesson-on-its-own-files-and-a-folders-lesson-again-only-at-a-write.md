# ADR-1074: Bring a lesson on its own files, and a folder's lesson again only at a write

Status: `accepted`
Accepted: 2026-12-28 by the acting product owner (pli_9c916e85)
Decision date: 2026-12-28
Amends: [ADR-0726](../0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (which files a large change's lesson is delivered on, how often a text comes, and the size budget of a tool call's memory), [ADR-0885](0885-keep-why-a-review-sent-work-back-as-its-authors-lesson.md) (which lessons come first in a call's room, and where a file a reason names is looked for), [ADR-0896](0896-keep-a-failed-check-as-the-lesson-of-the-agent-that-pushed-it.md) (a failed check's lesson is also on the places its log names with a line)

## Context

The owner asked on 2026-12-28 why context fills and compacts faster, and to fix the cause without losing what works. Between 2026-12-21 and 12-28 the memory text beside tool calls grew from about 59 to 596 tokens per request.

A lesson holds at most 16 paths. A lesson from a larger change kept the folders of its files instead, so it came with every file in them: a change of 40 files under `apps/cli/src/` made its lesson one on the 1,171 files there. On 12-28, in one agent's deliveries, 73% of the memory text (1,248,746 characters) matched only a folder above the file and 20% the file itself. Each compaction also empties the delivered set, so the same folder lessons came back with the next look: 88 to 90% of the text on 12-25 to 12-28 had already reached the same session.

Two other parts of the growth are not this decision's. Command results per request rose with the change of model on 12-22: all seven sessions that held both models show 2.2 to 4.1 times the characters per command, and Lervo's own commands are under 10% of the results. Reading again after compaction follows how often a session compacts, which [ADR-1055](../../../execution/providers/resource-limits/1055-leave-a-hosted-sessions-compaction-window-to-its-provider.md) and pli_3e3aa759 own: on 12-28, 6% of what a session read was already in the same context, both under Claude's own limit and under the old one, while 29% and 49% had been read before an earlier compaction.

## Decision

1. **A lesson keeps its files.** `scope.files` holds the exact files, 1 to 512, when they are more than `scope.paths` holds. The files then decide what the lesson is delivered on; the folders in `paths` stay for a CLI that does not know the field. A change of more than 512 files keeps its folders alone, and the command that keeps the lesson says so.
2. **Older lessons get theirs once.** The knowledge resident reads the commit each review or check lesson rests on and adds its files. A lesson whose commit Git no longer holds, or whose files do not cover its folders, stays as it was: nothing is narrowed on a guess. When Git holds a commit but gives no answer, the other lessons are still written, the step fails with its reason (`lesson_files` in the step record), and the next cycle tries again.

   A reason work was sent back for also gets the files it names that stand on the base branch, and so does every other part of the same reason. What a reviewer asks for is often a file the fix then makes, which neither the judged change nor its commit holds: without this, 7 of the 136 sent-back lessons filled on 2026-12-28 no longer came on such a file inside their own folders. The files named count toward the 512. A new reason looks there too, in the sender's checkout, after the change and the judged commit; a file found only there joins the whole change, since it is where the fix went and not all the reason is about.

   A failed check's lesson gets the files its log names with a line (`path:line`) that stand in the commit, also outside its change. A log names the place that failed that way, and a tool it ran without one ([ADR-0896](0896-keep-a-failed-check-as-the-lesson-of-the-agent-that-pushed-it.md)). A new lesson from a check keeps the same places. Without this a filled lesson no longer came on the test that failed when the change had not touched that test. What a log names without a line adds nothing: in the lessons read on 2026-12-28 those were check scripts and review documents, and seldom a file such as `README.md`.

   The filling keeps the version of its rules, so a store an earlier version filled is filled once more, and a lesson that lost its failing test gets it back.

3. **An agent's own lesson on a folder comes with the first look inside it, once per session.** After a compaction another read does not bring it again; a write there does. A changed text counts as new. What a review or a check said, and a lesson on the very file, still come again at the next look after a compaction.
4. **The closest comes first.** In a call's room, lessons on the file itself go before those on a folder above it, and among each what was judged goes first.
5. **A lesson on the called file has 3,000 characters, a folder's lesson 1,500.** A file often carries several lessons. While folder lessons came with every file, they had often come before the file was opened; once each comes on its own files, they come together, and 1,500 characters did not hold them. A folder's lessons are taken only while the whole text stays within the 1,500 of ADR-0726. No text is ever cut to fit; one that does not fit waits for a later call.

   **A commit also brings the lessons on what it takes**, and so do files a look at the checkout found. Until now those brought rules only, so a file written by a program could be committed before its lesson came. Such a step stands for many files, so its folder lessons share the 3,000. Every room is within what the provider still takes whole. The size budget ADR-0726 set for `tool_call` is 3,000 for all of these.
6. **A held call carries rules alone, and its lessons come with the first call that runs.** The rules of every step of a call are chosen first and take their room first; the memory follows only when none of them denies the call, in the room the whole answer has left. A held call can use up every rule for editing, after which nothing would look at the checkout again, so the session keeps that a look found files on a held call (`lessonsDue`), and the next call looks at once. Without this, a lesson on a file an earlier command wrote rode on the denial of a commit, or never came after the denial of a program Lervo does not read.

No text is cut.

## Alternatives

- **Raise the bound of 16 paths.** An installed CLI refuses an entry with more, so the lesson would vanish there until every process is upgraded.
- **Bring folder lessons only at a proven write.** On the three days replayed below it lost 2 of 42, 2 of 93, and 6 of 72 lessons that agents said had changed their work.
- **Never repeat a text after a compaction.** The summary does not promise to keep it, and repeated mistakes are the outcome lessons exist for.
- **Resolve an agent's own folder lessons to files as well.** An agent may name a folder on purpose. It lost 8 of 93 used lessons on 12-27 and 6 of 72 on 12-28.

## Consequences

The deliveries of three days were replayed from the recorded tool calls, once with the selection on `main` before this change and once with this one as committed in 7f7c726f0b, on the lessons as the backfill left them in a copy of the store (154 got their files, 3 stayed on folders because the commit holds none of a folder's files). Adding the files a reason names to 7 of them changed none of the counts below. 12-28 ends at 12:46 UTC, when the lessons were copied. Sessions whose agent is unknown are left out.

| Measured, before → after                                      | 12-26 (8 sessions)           | 12-27 (12 sessions)          | 12-28 (16 sessions)          |
| ------------------------------------------------------------- | ---------------------------- | ---------------------------- | ---------------------------- |
| Memory characters                                             | 1,567,491 → 1,287,645 (−18%) | 8,834,836 → 5,586,125 (−37%) | 5,161,891 → 2,935,685 (−43%) |
| Lessons an agent said had changed its work, given before that | 42 → 42 of 51                | 94 → 95 of 113               | 75 → 75 of 91                |
| Lessons on a committed file itself, in context at the commit  | 190 → 291 of 347             | 2,336 → 2,926 of 4,455       | 1,298 → 1,481 of 2,882       |
| The same, just before the commit's own look                   | 190 → 191                    | 2,336 → 2,097                | 1,298 → 1,061                |
| All lessons on a committed file or its folders, at the commit | 342 → 378 of 521             | 6,020 → 4,614 of 9,115       | 3,139 → 2,189 of 5,259       |
| The same, given to the session at any time before the commit  | 508 → 492                    | 8,304 → 7,770                | 4,455 → 3,831                |

A pair of a committed file and a lesson counts once per commit.

- **What it costs.** The last three rows fall on 12-27 and 12-28, and the last one on 12-26 too: a folder's lesson is in the context of fewer commits, and fewer lessons on the file itself are there until the commit's own look brings them. On 12-28 one lesson no longer came before the agent said it had changed its work, and another newly did.
- **What the replay leaves out.** It gives the rules no room, so a commit whose rules fill the answer brings fewer lessons than counted here, and it does not play a held call and its repeat apart. The hook tests cover those.
- **Where a lesson on a written file still waits.** While no rule for editing is awaited, neither a read nor a program Lervo does not read looks at the checkout ([ADR-1067](../call-acts/1067-hold-a-program-lervo-does-not-read-until-the-rules-for-written-files-are-whole.md)), so the lesson comes with the next commit Lervo reads. A commit made inside such a program goes without it, as before this change.
- **Why 3,000.** With 1,500 characters the lessons on the file itself at the commit fell on 12-28, to 1,238. With 3,000 they rise on all three days for 2 to 3% more characters; 6,000 would bring 1,823 there for 5% more again.
- **Time.** Choosing the lessons of one step took 4.5, 5.8, and 5.3 ms at the 95th percentile of the three days in the replay, against 4.2, 5.4, and 5.0 ms before; the target is 20 ms.
- **What the filling still misses.** A file a reason names that stands only on an unmerged branch is not found, and the filling runs once per checkout, so it is not looked for again.
- A replay cannot show whether an agent follows a lesson; it shows only what would have reached it.

- The seven-day measure of [ADR-0895](0895-judge-repeats-over-one-look-back-and-say-why-a-result-came-back.md) still reads `scope.paths`, so its baseline does not move with this change.
- An older CLI keeps `scope.files` when it reads an entry and delivers on the folders, as before. When two writers' texts are kept beside each other, the shared version falls back to folders.

## Verification

- Tests: 56 files that name a changed module or contract, 770 tests passed, 0 failed, before decision 6 was added; with it, 62 files that name a changed CLI module or the hooks, 662 passed, 0 failed. They cover the closeness of a call to a lesson, the texts remembered through a compaction, the room of each step, and the backfill's refusals and retries. With the files a reason names added, 88 files that name a changed module or a sent-back reason, 1,227 passed, 0 failed.
- Seeded defects: 64. The tests catch 61 and the type check 1. The other 2 leave the answer the same: one only reads lessons it then does not give, and one drops a value the session still holds. Another 32 in the code of decision 6, and 22 in the search for the files a reason names, are all caught by the tests.
- The backfill, run on a copy of this project's store and a clone of its repository: 158 of 161 lessons on folders got their files and 3 kept their folders, in 7 seconds, once per checkout. The five lessons a review had found no longer coming on a file their own text names came on it again, 5 of 5.

Not measured: the installed product. The day after a release holds this, the characters per request, the used lessons, and the share of repeated mistakes are read again under pli_97886bde.
