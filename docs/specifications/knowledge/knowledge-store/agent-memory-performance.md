# Agent memory performance

Status: `proposed`
As of: 2026-12-26

This page holds the measures, baselines, and targets that decide whether [ADR-0726](../../../decisions/knowledge/store/0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) worked. The baselines come from the owner's Mac on 2026-12-05.

Merged is not done. ADR-0693 shipped a store, delivery, and a usage count, and its usage count read `used: 0` for days without anyone looking. ADR-0726 is done only when a report on real agent turns after install meets every target below (pli_3590b35e). Until then its work stays open.

## Continuity: the acceptance

The owner's purpose is the acceptance: each hired agent's own context and knowledge carry over naturally across sessions and keep building (pli_f9cbb952). The measures below support it; they do not replace it.

A **continuity probe** takes one entry that a real agent recorded in an earlier session, with the evidence of how it found it out or why it decided it, and a later new session of the same agent that meets real work needing it. The probe passes when the new session's transcript shows all of:

- the entry was delivered to that session (a delivery event names its memory ID);
- the session acted on it: it acknowledged the entry, and what it did matches the entry;
- it did not find the same thing out again: it did not repeat the discovery steps in the entry's evidence, nor ask to be told;
- nobody explained it again: neither the prompt that started the work nor any later message in the session restates it.

Targets:

- **One week after install:** at least 10 probes across at least 3 agents, at least 8 of them passing.
- **Four weeks after install:** the same again, and at least 4 of the 10 probes use entries recorded in the first week, so what was kept still carries after weeks.
- A failed probe is reported with its transcript and cause, and fixed, never left out of the count.

A **resume probe** compacts or restarts a real agent in the middle of a multi-step task, such as after a push and before the merge. It passes when the agent's next turn, with no message restating the task, starts with the next step: its first action matches the checkpoint or the workstream's next action, it does not ask what to do, and it does not redo a finished step. Targets: 5 of 5 compaction probes and at least 4 of 5 restart probes, across at least 2 agents, after install and again at four weeks.

A restarted session starts its next turn only when a message arrives, so what that message says decides whether the restart counts. Lervo's own call of work the agent already held ("Lervo gives you this work again") counts: it names the record and its finished-when, which every turn carries, but not the step. A new instruction or review request from another agent does not count, because it tells the agent what to do next. A session's first turn is not a restart.

### Resume probes after install

Juno judged these on 2026-12-07 from the transcripts on the owner's Mac. 0.91.0 was installed at 2026-12-07 05:55:33Z (`repositories_upgraded` in the host's follow log). The transcripts stay on the Mac and are not copied here.

Compaction: 9 of 9 pass, across 9 agents. The sample is each agent's last compaction on 2026-12-07.

| Time (Z) | Agent | Step before                                                               | First action after                                         |
| -------- | ----- | ------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 15:09    | Yuna  | Waiting for a result                                                      | Checks the v0.93.0 result, the summary's next step         |
| 17:09    | Sena  | Checking CI                                                               | `work done`, then the verdict on #1420                     |
| 18:22    | Haru  | `workstream update` had run                                               | The freshness check its output asked for; no second update |
| 18:48    | Bora  | Reading the diff of #1432                                                 | Reads `runAgentMemoryStep` and the test diff               |
| 18:53    | Mira  | Report                                                                    | `work list`, `work next`                                   |
| 18:55    | Juno  | Push                                                                      | Writes the PR body                                         |
| 18:56    | Noel  | Summary step 1: read `delivery.md` and `owner-rule-turn-rejudge-cycle.ts` | Reads them                                                 |
| 18:56    | Orin  | Mutation script                                                           | Sees mutation M1 did not apply and reads the real line     |
| 18:58    | Eren  | Status-line check                                                         | Sees the failed `cd` and runs `head` again                 |

Restart: 28 of 28 pass, across 7 agents (Haru, Mira, Noel, Sena, Juno, Eren, Bora), so the after-install restart target is met. The four-week check judges the restarts after these.

The sample is every restart between install and 19:06Z: each `SessionStart` hook with source `resume` in the agents' transcripts, one per conversation and minute. There were 91. Every one of the 28 below began with Lervo's call; the other 63 are counted under "Not counted".

| Time (Z) | Agent                                   | Step before                                                                              | First action after                                                                                                           |
| -------- | --------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 05:56    | Haru                                    | Waiting on three work waits; the session had hit its usage limit                         | Reads the three waits' output, then #1345 and the CLI tag                                                                    |
| 06:54    | Haru                                    | Said it would check CI on the new commit bcd95547e when the wait ended, then merge #1367 | Checks #1367's CI on bcd95547e, then writes the run into the body to merge                                                   |
| 07:59    | Mira                                    | The glass tokens waited on the capture permission                                        | Checks the installed ADE and whether capture works; it still does not, so it waits with `--for`                              |
| 08:19    | Noel                                    | Said its next step was #1373; Lervo called pli_936081fd, whose timed wait had come due   | Looks the record up in `work list`, then searches its own transcript for what it had found on it (four calls) before working |
| 09:47    | Haru                                    | Waiting for #1384's CI                                                                   | Reads the wait's output, finds a failed ADE check, reads its log                                                             |
| 10:02    | Sena                                    | Waiting for #1371's CI                                                                   | Reads the wait's output, checks whether main moved, merges #1371                                                             |
| 10:41    | Juno (#1381 sub-conversation)           | Waiting for CI on 4f359292d                                                              | Reads the wait's output, then `gh pr checks 1381`                                                                            |
| 10:49    | Sena                                    | pli_445e0669 closes after the release installs                                           | Reads the release wait's output, then waits with `--for` on the release record                                               |
| 11:03    | Sena                                    | Waiting for the release candidate                                                        | Reads the wait's output, checks the candidate holds main and the four commits, merges 0.92.0                                 |
| 11:21    | Juno (ADR-0726 report sub-conversation) | Asked Bora to review #1393 again                                                         | Reads the wait's output and the checks of #1393                                                                              |
| 11:36    | Sena                                    | Recheck convergence after the next share write                                           | Runs `knowledge convergence status`, then reads the host log                                                                 |
| 11:42    | Noel                                    | Waiting on reviews; pli_dc65484a paused behind #1390                                     | Checks its pull requests and the record's link to #1390, then reads #1388's failed log                                       |
| 11:42    | Haru                                    | Waiting while #1384 was not merged                                                       | Reads the wait's output (#1387 merged), merges main into its branch, pushes                                                  |
| 11:48    | Eren                                    | Waiting for the required checks of #1393                                                 | Reads the wait's output, finds a failed test shard, reads its log                                                            |
| 12:41    | Juno (#1381 sub-conversation)           | Waiting for CI                                                                           | Reads the wait's output, checks the body's Code quality item, returns pli_f9f933ad                                           |
| 14:17    | Sena                                    | Waiting for the release run                                                              | Reads the failed wait's output, then the failed CLI release matrix run                                                       |
| 14:32    | Juno (#1381 sub-conversation)           | Waiting for CI on #1381                                                                  | Reads the wait's output and its failures, then `work list`                                                                   |
| 14:38    | Mira                                    | Waiting for #1409's CI                                                                   | Reads the failed wait's output, then the failed shard's log                                                                  |
| 14:40    | Sena                                    | Waiting for the release matrix re-run                                                    | Reads the wait's output; the re-run failed again, so it reads each job's result                                              |
| 14:52    | Sena                                    | Waiting for the release run                                                              | Reads the wait's success, merges #1397, then waits for the tag                                                               |
| 15:08    | Mira                                    | Waiting for #1409's CI                                                                   | Reads the wait's output, then replaces the body's blocked lines with the runs                                                |
| 15:17    | Sena                                    | pli_23d28884 after its child work                                                        | Reads how the knowledge host service builds `PATH`, then the installed plist                                                 |
| 15:31    | Noel                                    | pli_068f83c0 waited behind pli_6d12ef78                                                  | Checks how the two relate, then reads the open-turn marker code                                                              |
| 15:37    | Juno                                    | #1408 fixes pli_44084ca8 and was in review                                               | Checks #1408's review state; tries `work show`, which does not exist, then `work list`                                       |
| 16:51    | Sena                                    | Recheck the held debt at 16:51Z                                                          | Checks that #1369 is installed, then reads the held debt by reason                                                           |
| 17:30    | Haru                                    | Waiting until 17:30Z for a release with 4661c00d1                                        | Checks the tags and the installed version, then the open release pull requests                                               |
| 17:43    | Bora                                    | Recheck the debt by reason once #1369 ships                                              | Checks that v0.93.0 holds #1369, then reads the debt by reason                                                               |
| 18:43    | Haru                                    | Waiting for #1427's checks                                                               | Reads the wait's output, then the body's unchecked items before merging                                                      |

08:19 Noel passes, at a cost. Its first action is the called record, not #1373, which matches the step Lervo's call named. But the restored state did not say what Noel had found on pli_936081fd before, so it read that back from its own transcript. That is the gap ADR-0726's memory is meant to close, and the four-week check looks for it again.

Not counted, with the reason:

- 63 restarts began with a message from another agent: an instruction, review request, verdict, or result. Among them: 05:56 Sena, 05:56 Juno, 05:56 Noel, 06:00 Mira, 06:04 Bora, 06:06 Eren, 11:21 Bora, and 12:15 Eren.
- A session's first turn starts with source `startup`, not `resume`, so it is not among the 91.
- 05:34, 05:38, and 05:46 (Noel, Mira, Eren): before install.

The first probe is already chosen. On 2026-12-05, Juno found that verdicts and send-backs are `plan.work.changed` events, with `cause` set to `problem` or `returned`, in `.lervo/data/events.sqlite`. Juno then queried them read-only for the baseline below. A later Juno session that builds `lervo agent memory report` should use that without searching again.

## Supporting measures

`lervo agent memory report --since <time>` computes every measure from the event store (`plan.work.changed`, delivery events), the knowledge store, and `git`, so the same command gives the baseline and the result.

| Measure                            | Definition                                                                                                                                                                                                | Baseline before install                                                                                                              | Target after install                                                                                                      |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Corrections on paths with a lesson | Committed work, not a review, that got a `problem` verdict or was sent back, on paths where the worker held a lesson delivered before its result, compared with the same paths before that lesson existed | 27.2% of all committed work that is not a review (97 of 356, 2026-12-03 to 05)                                                       | At most half the rate on the same paths before their lesson, over at least 30 works with a lesson                         |
| Corrections without a lesson       | The same rate on work whose paths had no delivered lesson                                                                                                                                                 | 27.2%                                                                                                                                | Reported beside the first, so a fall that is not memory's shows as a fall in both                                         |
| Repeated mistakes                  | The share of judged corrections whose reason names a mistake the same agent was corrected for on another work in the 30 days before                                                                       | 69.4% of 196 judged corrections, 2026-12-15T14:19Z to 12-22T14:19Z                                                                   | At most half the baseline: 34.7%                                                                                          |
| Lessons used                       | Lesson texts acknowledged with `--applied-memory`, out of lesson texts delivered                                                                                                                          | 0 used, after 23 to 326 subject lines shown to each of 9 agents                                                                      | At least 25%; every agent that received 5 or more lesson texts used at least one                                          |
| Delivery size                      | Memory characters per session start and per action                                                                                                                                                        | Up to 500 characters at start, of plan-ID subject lines, with no text                                                                | Within the 1,500-character start share and the 3,000 characters of a tool call in every delivery, whatever the store size |
| Delivery cost                      | Wall time and CPU time (`process.cpuUsage`) that memory selection adds to a hook, recorded on the first delivery a tool hook records after its calls chose                                                | Not recorded today; whole hook p95 is 814 ms for a tool hook, 3,878 ms for a prompt, 2,773 ms for `Stop` (1,962 hooks on 2026-12-05) | Memory selection at most 20 ms wall and 20 ms CPU at p95; whole hook p95 not above baseline by more than 5%               |
| Store size over time               | Each agent's live entries and bytes, week by week                                                                                                                                                         | Juno: 79 live entries, 67,933 bytes in 3.5 days, none dormant                                                                        | Net weekly growth in week 4 at most a quarter of week 1, with no growth notice                                            |
| Flatness                           | Delivery cost and size in week 4 against week 1                                                                                                                                                           | —                                                                                                                                    | Within 10%                                                                                                                |

### How the report counts

`lervo agent memory report --since <time> [--until <time>] [--judge]` measures the window `[since, until)`; `--until` defaults to now. `--judge` first asks a provider about the corrections that have no verdict yet; without it the report calls no model.

- **A committed work** is a work record, not a review, whose first change with a result commit falls in the window. Changes from an older copy of a record are skipped, as the ledger skips them.
- **Corrected** means a `plan.work.changed` event with `cause` `problem` or `returned` on that record before `until`.
- **Failed checks** are not corrections here: a lesson from one ([ADR-0896](../../../decisions/knowledge/store/agent-memory/0896-keep-a-failed-check-as-the-lesson-of-the-agent-that-pushed-it.md)) counts as a lesson, and the failure itself changes no rate.
- **A work's paths** are the files its result commits changed, a merge's against its first parent, as Git reports them. A work with any commit this clone does not have is counted in the overall rate and reported as unread, never as a work with or without a lesson.
- **A lesson** is a memory entry with scope paths whose text reached a session of its own agent before the work's first result, in a delivery event that names that agent. A delivery of the entry to another agent does not count. A work is **with a lesson** when one of its paths matches one of those scope globs.
- **Before the lesson** counts works by any worker, from any time, on the paths of the lessons held in the window, whose first result came before the lesson was said.
- **Repeated** counts corrections, by the time each was made ([ADR-1060](../../../decisions/knowledge/store/agent-memory/1060-count-a-repeat-when-the-same-mistake-returns-not-when-the-same-file-does.md)). A correction is one time a work that is not a review was sent back by someone other than its worker. It repeats when its reason names the same specific mistake as one of the 10 newest different reasons its agent was given on other works in the 30 days before (`REPEATED_MISTAKE_LOOK_BACK_MS`). The same defect of the same change is not a repeat.
- **Who judges a repeat.** `packages/repository-knowledge/src/repeated-mistake-contract.ts` holds the question and reads the answer, `packages/repository-knowledge-runtime/src/repeated-mistake-questions.ts` finds what is open, and `apps/cli/src/repeated-mistake-judging.ts` asks the provider's strong model, two calls at once, in sessions without tools. A run ends after 30 minutes or when four calls in a row fail. It then prints `repeated_mistake_judging_incomplete` with its counts, and the same command goes on with the rest. Verdicts are kept for 90 days in `.lervo/state/knowledge/repeated-mistakes.json` (`apps/cli/src/repeated-mistake-verdicts.ts`). A file that does not read stops the report with `repeated_mistake_verdicts_invalid`.
- **What is not known of a repeat** is shown beside the share: corrections with no kept words, with no verdict, and with an unclear answer, and the share if none or all of them repeated. `apps/cli/src/sent-back-reason.ts` finds the words, which are kept for 30 days.
- **Repeated** is judged against the seven days before v0.105.3 was installed. That baseline is a value in `apps/cli/src/repeated-mistake-baseline.ts` with the judge and the question that gave it, because its words expire. Only verdicts of the same judge and question are counted.
- **Lessons used** counts delivery and acknowledgement events in the window only. Its denominator is every lesson text delivered, one per entry per session. A text in a session that never acknowledged counts as delivered and not used, because use is claimed only when an acknowledgement names the entry. Texts are counted by the agent whose session received them.
- **A target is judged** only with at least 30 works with a lesson and 30 works on the same paths before the lessons, 30 judged corrections in the window and in the baseline window, or 30 delivered texts, and only when at least one agent received 5 texts. With fewer, the line says why it is not judged, in text and in JSON. When the corrections without an answer could turn the repeat target either way, its verdict is `undecided`. It never says `met` on data it does not have.

The other correction baselines are from `2026-12-03T00:00Z` to `2026-12-05T10:15Z`: `--since 2026-12-03 --until 2026-12-05T10:15Z` gives 97 of 356 corrected. It read 121 of 504 while the report still counted reviews as work.

The first reading after lessons began reaching agents, `--since 2026-12-06T04:00Z` run at 2026-12-07T08:08Z, already has 77 works with a lesson, past the 30 the rate needs. It misses the target: 36 of those 77 were corrected (46.8%), against 183 of 651 (28.1%) on the same paths before their lessons and 34 of 102 (33.3%) without a lesson; 54 of the 70 corrected works (77.1%) repeat an earlier correction of the same worker on the same files, against 82 of 121 (67.8%) in the baseline window, so repeats did not fall to half. Those two shares looked back over every record kept, and counted files, not mistakes, so they are not comparable with each other or with the table (ADR-0895, ADR-1060). Lessons used miss too: 28 of 379 delivered texts were used (7.4%) against the 25% target, and two of the 9 agents that received 5 or more texts never acknowledged one (18 and 96 texts). It is a finding to explain and fix: a lesson may be delivered on the paths where work is corrected most, which this measure cannot tell from a lesson that does not help. The 14-day report decides, with the cause named first (pli_1ebb0b64).

The report computes the correction measures and lessons used, and ends each line with its target from the table and whether it is met, judged only when there are enough works or texts to judge. From schema 24, each delivery records the characters of the memory it gave and the wall and CPU time its hook spent reading and choosing memory ([knowledge store events](events.md#knowledgedeliveryrecorded)), and the report judges the four other measures from them and from the store:

- **Delivery size** reads `memoryCharacters` on every delivery in the window that carries memory: a session start against the 1,500-character start share, a prompt against the 1,500-character action budget, and a tool call against the 3,000 characters the lessons on a called file have (`AGENT_MEMORY_CALL_CHARACTERS`). A record does not tell whether a text came for the file or for its folder, so a folder's lessons over their own 1,500 characters are not seen here (`packages/repository-knowledge/src/agent-memory-delivery-targets.ts`, [ADR-1074](../../../decisions/knowledge/store/agent-memory/1074-bring-a-lesson-on-its-own-files-and-a-folders-lesson-again-only-at-a-write.md)). One delivery over its budget misses the target, however few there are; within budget is judged only over at least 30 deliveries with memory.
- **Delivery cost** sums `memorySelection` over the deliveries of one hook (one session and turn digest); a tool hook records its deliveries after every call has chosen, so the first delivery it records after that carries the selection time of all its calls, and a delivery it records before reading memory (a carried rule part, the launch's rules, an enforcement notice) carries none. It judges the p95 (nearest rank) of wall and of CPU time over at least 30 timed hooks against 20 ms each. Only tool hooks are timed. The clocks are the process's own, and a session start or prompt chooses memory beside other hook work that runs concurrently, which they would count as selection time; a tool hook chooses alone in its process. A prompt-only delivery reads no session memory, since a prompt's recall is its own path. A tool hook that read memory and recorded no delivery is not timed. CPU time is the hook process's on all its threads, the V8 compiler and garbage collector threads and the file-read pool included, so it can exceed wall time; a Git child process the reads wait on counts in wall time only. A served tool hook never chooses beside the context server's warming: it waits at most five seconds for warming in flight and is refused past that before it reads memory, and the launcher then decides a claim in its own process, which never warms ([resident context socket](../../execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md)). On the Mac from 2026-12-04T01:33Z to 2026-12-07T12:07Z, 1 of 370 context server exits named `warming`, and it was a prompt's. What wall time can still hold is other processes' load on the host, such as another session's hook or a lane; CPU time does not.
- **Store size** counts each agent's live entries (not at rest, at agent level) and their stored bytes at `--since` and at the end of each full week after it, replaying the store's versions. A memory version is dated when its entry was said, so each week's end replays every version dated before it. Week 4's net growth in bytes must be at most a quarter of week 1's (none, if week 1 shrank), and any `agent_memory_growing` notice in the window misses the target on its own.
- **Flatness** compares week 4 with week 1, counted from `--since`, for memory characters per delivery and wall and CPU time per hook: each week 4 p95 must be at most 10% above week 1's, with at least 30 samples in each week. Under four full weeks it is not judged.

Whole hook p95 against its baseline stays not measured by this report, in text and in JSON: no event records how long a whole hook ran, and how the 814 ms baseline was taken is unknown. `lervo terminal hook-times` reports each UTC day of whole hook times from the context server, with the tool hook p95 judged against the owner's 200 ms target ([hook times](../../execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md#hook-times)); it times served hooks from launcher version 11 only, and reports every count as a lower bound with no judgment while a server file is unreadable. Until a writer selects schema 24, deliveries carry neither field, and the four measures say not judged.

The report runs 14 days after install for every measure but store size, and again at 28 days for all of them. Corrections need at least 30 works with a lesson; with fewer, the window extends until there are 30 and the report says so. A target missed is a finding to fix, not a reason to close.

## Simulated long use

Before install, a simulated six-month run drives the real capture, delivery, acknowledgement, and retirement code for 9 agents, day by day (`apps/cli/test/memory-six-month-simulation.test.ts`, and `apps/cli/test/memory-six-month-growth.test.ts` for the variant without retirement). Each agent works mostly on subjects and paths it already has, some entries are reversed by later decisions, and commits on `main` delete areas of the repository and add new ones. Lessons in some areas are acknowledged whenever their text is delivered; lessons in the others never are. The test asserts:

- each agent's live entries level off: across the 9 agents, live entries added from week 18 to week 26 are at most a quarter of the entries live in week 8;
- every session start and every action delivery stays within its share on every simulated day;
- memory selection's CPU time stays within its 20 ms p95 target in the last simulated month;
- every useful entry in a live area is live at the end. A useless one is dormant with reason `unused` once its text has reached the 10 sessions an unused entry is given; one recorded too late to reach them is still live. An entry whose area was deleted is dormant as `unused` or `paths_gone`;
- no entry is delivered after a later decision reversed it;
- a lesson on another file of an area reaches that area's lesson only by naming it with `--learned-subject`, as the refusal says, and the run counts at least one such lesson (pli_c82764ba);
- the growth notice names no agent in the normal run, and names at least one in a variant where retirement is switched off.

CI runs it at 1 session of 3 works a day per agent. `LERVO_MEMORY_SIMULATION=full` runs the specification's rate, 3 sessions of 5 works a day, and `LERVO_MEMORY_SIMULATION_REPORT=<file>` writes the numbers below. A seed repeats a run exactly.

Measured with seed 7 on the owner's Mac, 2026-12-07; the times at the CI rate again on 2026-12-08, after pli_95283bb6:

| Measure                                             | CI rate       | Full rate      |
| --------------------------------------------------- | ------------- | -------------- |
| Store versions after six months                     | 1,488         | 5,985          |
| Deliveries that carried memory                      | 1,780         | 6,491          |
| Live entries of the 9 agents in weeks 8, 18, and 26 | 44, 49, 51    | 45, 48, 41     |
| Live entries per agent in the last 8 weeks          | 3 to 7        | 2 to 7         |
| Largest start and action delivery, in characters    | 1,500 and 695 | 1,500 and 695  |
| Entries a later decision reversed                   | 108           | 108            |
| Growth notices in the normal run                    | 0             | 0              |
| Memory selection CPU time, p95 by month             | 2.2 to 4.4 ms | 5.3 to 7.1 ms  |
| Memory selection wall time, p95 by month            | 1.7 to 4.7 ms | 26 to 64 ms    |
| Whole session-start hook wall time, p95 by month    | 11 to 18 ms   | not measured   |
| A fresh process's first read of the store           | 27 to 99 ms   | 61 to 1,058 ms |

The times at the CI rate are the range of three runs after pli_95283bb6. The counts at the CI rate are the same in every run, before and after it. The full rate ran once, before it, with the growth check below. Its first reads of the store do not grow with it: 1,058 and 871 ms at 4,004 and 4,967 versions came while the host's load average was near 50, and 223 ms at 5,913 versions after it fell.

**Hook cost (pli_95283bb6).** Before it, memory selection's wall time missed the 20 ms target: 28 to 45 ms at the CI rate and 26 to 64 ms at the full rate. The context server opens the store for every hook it serves, and the store's ledger fold and parsed entries were kept per open store, so each hook read and verified the store's whole history again. The simulation hid this, because it kept one store open for the whole run. Two smaller costs came with it. `readSessionMemory` listed and verified the whole team to read one agent's role. A session that sets `GIT_EDITOR`, as provider sessions do, disabled the reuse of the checkout's coordinates, so each call spawned `git`. The fixes:

- The fold and the entries are kept per store directory across opens, at most 16 stores, and the fold is checked against the store's ledger before it is used (`knowledge-store-memo.ts`).
- A fold more than 256 events past the last one kept is also written beside the store, so a new process starts from it ([the Git hook gate](#the-git-hook-gate)).
- The role is read alone (`readAgentRoleId`).
- Git variables that repository discovery never reads, such as editors, pagers, and identity, no longer disable reuse.

The simulation now opens and closes the store in every hook, as the context server does, and reads a fresh process's first read in a child process. On the same host and seed, before the fix and in three runs after it, by month:

| Measure, p95 by month at the CI rate   | Before      | After         |
| -------------------------------------- | ----------- | ------------- |
| Memory selection wall time             | 26 to 39 ms | 1.7 to 4.7 ms |
| Memory selection CPU time              | 11 to 26 ms | 2.2 to 4.4 ms |
| Session start's memory selection, wall | 26 to 44 ms | 2.0 to 4.6 ms |
| Whole session-start hook, wall         | 42 to 96 ms | 11 to 18 ms   |
| The test file's run (both tests)       | 606 s       | 147 s         |

Before the fix, the CPU assertion failed at 25.1 ms in the last month; after it, every assertion passes. The test reports wall time but does not assert it, because it moves with the host's load. A fresh process then still folded the store from the start, 27 to 99 ms here, as a command or a hook the context server did not serve does; [a fresh process's first read](#a-fresh-processs-first-read) names each part of that cost, and [the Git hook gate](#the-git-hook-gate) how a new process now starts from a kept fold.

**Linked worktrees (pli_6c6bca77).** Coordinates were reused only for plain checkouts. Agents work in linked worktrees, so each hook the context server served there spawned `git rev-parse` twice: once to find the coordination home and once to find the terminal's evidence root. Both now use one implementation (`coordination-git-coordinates.ts`). It also reuses a linked worktree's coordinates while these inputs are unchanged (`coordination-git-checkout-inputs.ts`):

- the worktree's `.git` file and the `commondir` file of the directory it names, both exact;
- the real Git and common directories they lead to, owned by the user;
- the shared `config` and the worktree's `config.worktree`;
- a HEAD that Git accepts.

Git's answer is kept only when it names the directories those inputs lead to. The terminal's lookup still finds the repository from the path alone, without `GIT_DIR`, `GIT_WORK_TREE`, or `GIT_COMMON_DIR`. Each of the two lookups keeps its own answer. A fresh process asked Git again until [the answer was kept for the next process](#gits-answer-for-the-next-process).

The same 160 replayed tool calls were profiled in a linked worktree on 2026-12-18, with this change, without it, and with it again, at load 14 to 16:

| Measure                                     | Without     | With (two runs)      |
| ------------------------------------------- | ----------- | -------------------- |
| Sampled time in those two Git processes     | 1,381 ms    | none                 |
| Sampled time resolving the terminal's roots | 784 ms      | 29 and 43 ms         |
| Total sampled time of the run               | 21.7 s      | 12.9 and 30.5 s      |
| Call latency, p50 and p95                   | 111, 247 ms | 56, 174; 114, 614 ms |

The latencies follow the whole run's sampled time, which moved with the host's load, so they do not isolate this change. The Git processes left on this path belong to the knowledge store view, knowledge proposals, and the Git hook installer: 66 and 179 sampled ms in the two runs with the change.

**Rule bodies for a digest (pli_34cf6939).** On the installed 0.102.14, memory selection was 18.6 ms at p50 and 52.1 ms at p95 wall over 748 timed tool hooks, against the 20 ms target. To mark entries the check against canon has not settled, `readSessionMemory` read every owner rule with its full text and profile from content-addressed storage, only to compare the rule set's digest, which the store's ledger already keeps. It now reads that digest alone (`readKnowledgeRuleSetDigest`): from the ledger when the store holds the rules, and from the rule files, as delivery reads them, while the repository holds them. `lervo agent memory` reads it the same way. Measured on a copy of the owner's store (2,017 entries, 376 reaching Noel) on 2026-12-20, 40 warm calls after 5, alternated twice at the same load:

| Measure, 40 warm calls | Before (two runs) | After (two runs) |
| ---------------------- | ----------------- | ---------------- |
| CPU time, p50          | 31.3, 26.2 ms     | 12.5, 13.7 ms    |
| CPU time, p95          | 38.9, 38.7 ms     | 17.4, 20.4 ms    |
| Wall time, p50         | 67.3, 28.9 ms     | 19.6, 53.2 ms    |
| Wall time, p95         | 158.2, 67.3 ms    | 68.7, 132.3 ms   |

The wall times moved with the host's load across runs, so they do not isolate this change; the installed product's p95 decides the target. Reading the agent's role (3 to 10 ms) and opening the project's storage for plan anchors (5 to 7 ms) are the largest warm steps left.

**Path globs of every kept memory (pli_254eda89).** A tool call compares its paths with the scope of every entry the agent keeps, and each comparison compiled a regular expression, so the call slowed with every memory kept. `knowledgeGlobMatch` now compares the text before the first wildcard first and compiles only a glob that can still match; 3,000,000 random glob and path pairs gave the same answers as before. One path against globs made from this repository's files, 120 runs each on 2026-12-23:

| Globs compared | Before, p50 and p95 | After, p50 and p95 |
| -------------- | ------------------- | ------------------ |
| 1,000          | 10.2, 42.0 ms       | 0.2, 2.3 ms        |
| 5,000          | 37.7, 105.6 ms      | 0.8, 1.2 ms        |
| 20,000         | 273.5, 706.6 ms     | 3.0, 7.6 ms        |

**State of entries a call does not select (pli_34cf6939).** On the installed 0.105.20, 6,326 timed tool hooks on 2026-12-25 took 13.4 ms at p50 and 38.6 ms at p95 wall. `readSessionMemory` read the agent's role, opened the project's store for the plan ledger, and hashed each entry for its check against canon, for every entry that reaches the agent, before the call chose among them. On the owner's store that was 459 of 3,703 entries for Haru. 131 of them had a plan anchor, so every call opened the project's store, and none of those 131 had a scope a tool call can match.

A tool call now asks first which entries it selects, by scope and by what the session was given, and reads the rest of the state for those alone. A call that selects none stops there. The role is read only when a selected entry is a role's lesson, and the project's store is opened only when a selected entry has a plan anchor. A session start still reads the state of every entry, because it ranks them all. The sorted list of entries is also kept while the store's ledger has not moved. The same calls selected the same text before and after. Measured on the owner's store on 2026-12-26 at load 25 to 29, with 40 warm calls after 5 in each run and the two versions alternated three times:

| Measure, 40 warm calls       | Before (three runs) | After (three runs) |
| ---------------------------- | ------------------- | ------------------ |
| Selects none, wall p50       | 12.3, 16.8, 16.9 ms | 3.1, 2.6, 2.8 ms   |
| Selects none, wall p95       | 21.4, 36.9, 35.2 ms | 4.0, 3.6, 4.6 ms   |
| Selects none, CPU p95        | 15.5, 16.7, 16.0 ms | 4.0, 3.9, 3.8 ms   |
| Selects 16 entries, wall p50 | 16.8, 18.0, 18.2 ms | 4.9, 4.6, 4.1 ms   |
| Selects 16 entries, wall p95 | 29.4, 33.1, 59.9 ms | 6.3, 9.2, 5.9 ms   |
| Selects 16 entries, CPU p95  | 15.2, 15.8, 16.3 ms | 5.5, 5.4, 5.0 ms   |

This is one agent and one store. The first read of a fresh process is not changed.

**Entries that cannot reach the agent (pli_bb37af07).** That change made the installed selection slower, not faster. In the 24 hours before 0.106.2, the first release with it, 9,226 timed tool hooks had a p95 of 37.1 ms wall; in the 24 hours after, 8,216 had 73.3 ms, and the rise starts in the hour of the install. The measurement above gave each call one path, and it missed this: selecting first meant matching the call's paths with the entries of every agent in the store, 4,332 of them, where the earlier code matched only the 521 that reach Haru. The match runs per path and entry, so a command that names many files paid most.

A read now keeps the entries that can reach the agent before it matches a path: its own, the repository's, a role's, and those a handoff gave the session. Identity alone tells that. The selected text was the same in all three versions. Measured on the owner's store on 2026-12-27 at load 25 to 31, with 40 warm calls after 5 in each run and the versions alternated, wall p50 by run:

| Paths in the call | 0.106.1             | 0.106.2 to 0.106.6  | Now              |
| ----------------- | ------------------- | ------------------- | ---------------- |
| 1                 | 10.7, 16.7, 17.7 ms | 5.6, 6.1, 6.2 ms    | 3.0, 3.3, 5.5 ms |
| 4                 | 13.2, 14.5, 18.8 ms | 8.6, 9.2, 10.7 ms   | 3.2, 3.2, 4.0 ms |
| 16                | 11.9, 13.4, 17.6 ms | 12.1, 17.3, 17.7 ms | 2.3, 4.4, 5.3 ms |
| 40                | 16.5, 17.0 ms       | 29.4, 110.4 ms      | 6.5, 8.1 ms      |
| 100               | 21.7, 43.9 ms       | 61.4, 163.4 ms      | 11.6, 12.2 ms    |

The p95 of single runs swung with the load, from 4 to 94 ms for the new code, so this table proves no p95. How many paths real calls name is not recorded, so how much of the installed rise this explains is unknown. The match still grows with the entries that reach the agent. The installed product's p95 decides the target, and it is not measured for this change yet.

**Lessons kept beside an earlier text.** At the CI rate, 53 of 1,099 lessons were kept beside an earlier text of the same subject, and the agent's next record merged each of them. In every one, the session's work read none of the paths in the earlier text's scope, so no hook gave it that text, while the lesson's subject, named from the work's directory, was the same. The store keeps both rather than replace a text the session never saw (ADR-0726 decision 5), so this is the intended behavior (pli_6e248d61). The test asserts that a session never got the text of a lesson it kept beside, and that its work read none of that text's paths.

The run found three defects, fixed with it:

- The growth check named three agents in the normal run, 11 notices in all, while their live entries stayed between 4 and 6. It looked only at direction, so a level memory whose lessons were rewritten at different lengths rose four weeks in a row by chance; agent 4 went from 4,006 to 4,488 bytes with 6 entries. A growing week must now also be above every earlier week ([entry lifecycle](agent-memory-entries.md)).
- With that fixed, the full rate still named agents 7 and 8 in the week of 2027-02-01, their fifth. No week had been dropped yet, so the five weeks compared began with the week their memory first filled in from empty. The five weeks are now judged only after a week before them; a real growth is named one week later.
- The test required every useless entry to be dormant. One recorded in week 25 had reached only 4 sessions by the end, and is live by design, so the test now counts the sessions its text reached.

## A fresh process's first read

A command, or a hook the context server did not serve, starts with no fold in memory, so its first read folds and verifies the store's whole ledger and reads every memory entry from content-addressed storage (pli_85f9a6da). This was profiled on the owner's store on the owner's Mac, 2026-12-08: version 1,471 to 1,477, about 2,425 items, 841 to 845 memory entries, and about 2,700 ledger events among 32,234 in the store. Each figure is the median of 10 to 12 fresh processes; the parts were timed in separate runs, so they add up only roughly.

| Part of the first read                    | Median        | Kept or changed                              |
| ----------------------------------------- | ------------- | -------------------------------------------- |
| Importing the CLI's packages              | 348 ms        | outside this read; see below                 |
| Opening the store                         | 9 to 10 ms    | kept                                         |
| Reading the ledger                        | 56 to 60 ms   | changed: neighbours read in the page's query |
| - SQLite's queries for the ledger's pages | 13 ms         | kept                                         |
| - Decoding each event                     | 34 ms         | kept: proof of each event                    |
| - of which, checking the event's schema   | 17 ms         | kept; about 10 ms of it is first-use setup   |
| - of which, recomputing the event's hash  | 13 ms         | kept                                         |
| - of which, parsing JSON                  | 2 ms          | kept                                         |
| - Reading each event's stored neighbours  | 11 ms         | changed                                      |
| - Folding the events                      | 4 ms          | kept                                         |
| Reading memory entries                    | 41 to 42 ms   | kept: each entry's bytes are hashed          |
| - Parsing the entries                     | 4 ms          | kept                                         |
| A second read in the same process         | 0.5 to 0.6 ms | kept fold, checked against the ledger        |

**What changed.** The ledger is read as a page of five event types, which skips sequences, so ADR-0602 checks every event against the stored events before and after it. That check ran two queries per event, about 5,400 trips between JavaScript and SQLite for one read. The filtered pages of `list` and `listNewestFirst` now join each event's neighbours in the page's own statement (`stored-neighbours.ts`); the check and its errors are unchanged, and the neighbours now come from the page's snapshot. Before and after, alternated over 12 fresh processes each on the same store:

| Measure, 12 fresh processes | Before          | After           |
| --------------------------- | --------------- | --------------- |
| Reading the ledger, median  | 55.6 ms         | 49.4 ms         |
| Reading the ledger, range   | 54.7 to 72.6 ms | 48.8 to 50.4 ms |
| Reading memory entries      | 40.8 ms         | 39.4 ms         |
| Opening the store           | 8.7 ms          | 8.7 ms          |

Both read the same version, items, and memory entries, with none unreadable. `stored-neighbours.test.ts` rejects a broken neighbour before or after a page event, or a missing one, through every filtered reader, and checks that SQLite finds each neighbour through the sequence index.

**What is needed, and why.** The rest proves what a process reads, and none of it can be skipped without trusting bytes no check has seen in this process:

- The schema check and the hash of each event are ADR-0602's proof at use. The schema check's first call compiles its validators: about 10 ms of its 17 ms, which later decoding in the same process does not pay again.
- Reading memory entries is 841 reads, each hashed against its address. Reading them 4 to 32 at a time took 17 to 33 ms against 16 to 37 ms one by one in the same runs, so the cost is the reads and their hashes, not their order.
- A fold saved to disk between processes skips most of the ledger read. It was first left out, because the per-directory fold kept by a long-lived process (pli_95283bb6) serves every hook the context server answers. A Git hook is not one of them: every commit and push starts a new process, and under load that process ran past the hook's watchdog. [The Git hook gate](#the-git-hook-gate) describes the fold now kept beside the store and how a process checks it before use.

Importing the CLI's packages, 314 to 415 ms, costs a fresh process far more than this read and is not part of it; it is measured with the released CLI's process costs (pli_97862789).

### Git's answer for the next process

A command is one short process, so it asked Git twice, for its worktree and for the main checkout, although neither answer had changed. This was the largest single cost found in one `lervo agent memory recall` of the installed 0.111.8 on 2026-12-31 that could go without loading other code. The CPU column is the cheapest of nine runs; the last column is the median of 24 profiles at a load of about 40, so it includes waiting for a processor and for the disk. The two were measured apart, and the steps do not match exactly:

| Step                                                  | CPU time | Elapsed, load 40 |
| ----------------------------------------------------- | -------- | ---------------- |
| Start Node                                            | 30 ms    | not in a profile |
| Load and run the command's files, 79 of them and 2 MB | 79 ms    | 331 ms           |
| Two Git processes                                     | 26 ms    | 42 ms            |
| Find the repository, the conversation, and the caller | 38 ms    | not told apart   |
| Open the store, read the rows, and search             | 27 ms    | 50 ms            |
| Record the read                                       | 14 ms    | 11 ms            |
| Waiting with nothing to run                           | none     | 130 ms           |

Git's answer is now kept in the checkout's Git directory, for exactly the inputs a process already compared ([workspace lifecycle](../../execution/agent-workspaces/workspace-lifecycle.md)). Release 0.111.9 holds this change and 0.111.8 does not. On 2026-12-31 both installed releases ran each command in turns on the owner's Mac, each with a home of its own and a clone of the store, 30 rounds at a load average of 26 to 33 on 10 cores. The answers were equal in every round. Median / p95 of the whole process:

| Command               | Wall, 0.111.8 | Wall, 0.111.9 | CPU, 0.111.8 | CPU, 0.111.9 |
| --------------------- | ------------- | ------------- | ------------ | ------------ |
| `agent memory recall` | 228 / 364 ms  | 191 / 321 ms  | 227 / 243 ms | 196 / 212 ms |
| `agent memory show`   | 217 / 374 ms  | 177 / 322 ms  | 211 / 228 ms | 182 / 199 ms |
| `work list`           | 370 / 536 ms  | 310 / 421 ms  | 339 / 365 ms | 308 / 338 ms |
| `knowledge rules`     | 306 / 474 ms  | 254 / 439 ms  | 341 / 375 ms | 282 / 305 ms |

A shorter run a few minutes later, 16 rounds at a load average of 34 to 47, was slower with both releases: for 0.111.9 the median was 603 ms for `recall`, 451 ms for `show`, 1,077 ms for `work list`, and 1,146 ms for `knowledge rules`, and the slowest run of all but `show` took longer than 1 s. So these commands do not always meet the target of 1 s. [A day of four installed commands](#a-day-of-four-installed-commands) shows how often they miss it.

The releases differ in other changes too, so the table alone does not say how much each one saved. Two builds of the change's first commit and the revision before it, which differed in nothing else, ran the same way earlier that day. The median CPU time fell by 35 ms for `recall`, 38 ms for `show`, 27 ms for `work list`, and 11 ms for `knowledge rules`. A change of the repository's shared `config`, such as a new branch that tracks another, makes each checkout ask Git once more; that file changed twice in 25 minutes of work by several agents.

Two other costs were tried on copies of 0.111.8 and stay:

- **All of the command's files in one.** It saved about 30 ms of CPU time (224 to 194 ms, 28 rounds). It would put another 2 MB into the package for each command built that way, beside the shared files of [ADR-1102](../../../decisions/distribution/runtime-bundle/1102-load-only-the-running-commands-code-from-a-split-runtime.md).
- **The event writer coordinate's validators, 788 KB that `recall` never uses, and the hash of the role contracts, both loaded at the start.** Without them the CPU time fell by about 6 ms (226 to 220 ms, 40 rounds).

These two were measured on copies, not on an installed release. [An index of words for recall](#an-index-of-words-for-recall) compares the installed `recall` with its target of 1 s.

### A day of four installed commands

Every 10 minutes from 2026-12-31 20:32 to 2027-01-01 15:57, each of four commands of the installed 0.111.9 ran twice, as a whole process, on the owner's Mac with 10 cores. They ran in a home of their own with a clone of the store taken at the start, so they do not show the live store's growth in that day. The load average was 8 to 135, with a median of 47, while several agents worked. Each command ran 230 times:

| Command               | Wall, median / p95 / max  | Over 1 s   | CPU, median / p95 |
| --------------------- | ------------------------- | ---------- | ----------------- |
| `agent memory recall` | 838 / 3,648 / 6,271 ms    | 107 of 230 | 233 / 332 ms      |
| `agent memory show`   | 726 / 2,854 / 6,672 ms    | 95 of 230  | 211 / 274 ms      |
| `work list`           | 1,505 / 5,091 / 12,830 ms | 158 of 230 | 371 / 526 ms      |
| `knowledge rules`     | 1,461 / 5,677 / 11,524 ms | 151 of 230 | 356 / 478 ms      |

None of the four meets the target of 1 s. The time over 1 s, by the load average when the command started, as wall p95 and runs over 1 s:

| Load average | `recall`            | `show`              | `work list`         | `knowledge rules`   |
| ------------ | ------------------- | ------------------- | ------------------- | ------------------- |
| Under 40     | 1,231 ms, 6 of 72   | 1,160 ms, 4 of 72   | 1,915 ms, 27 of 72  | 1,753 ms, 20 of 74  |
| 40 to 60     | 3,251 ms, 61 of 113 | 2,669 ms, 55 of 114 | 4,352 ms, 87 of 111 | 4,069 ms, 86 of 108 |
| 60 or more   | 4,542 ms, 40 of 45  | 3,999 ms, 36 of 44  | 7,413 ms, 44 of 47  | 10,474 ms, 45 of 48 |

- All four get slower as the load average rises: the rank correlation of the two is 0.73 to 0.78.
- Most of the time is waiting. Over its 230 runs, the CPU time of each command and its own children was 18 to 20% of its wall time, and in the runs over 1 s the median share was 14 to 18%. The rest holds the wait for a processor, for the disk, and for locks, and also work that another process did for the command. These samples do not tell them apart; `pli_8c593a98234a086642e897a7` does.
- `work list` and `knowledge rules` take 1.5 to 1.6 times the CPU time of `recall`, and missed the target in about two of three runs. `pli_9e69a871543df74222ba2864` holds their CPU time.
- The run was planned for 23.5 hours. From 16:07 every command failed with `event_writer_schema_newer`, because a newer release had been installed and the repository had moved to an event schema that 0.111.9 does not read. Those 56 runs are left out. At 17:11 the program was ended from outside.

## One agent's entries in a new process

`lervo agent memory show` and `recall` each start a process that needs one agent's entries. It opened every agent's current texts to find them, so its cost grew with what all agents had written (pli_dd8c5c87). In the installed 0.109.0, `show` took 1.46 to 2.82 s in 5 runs on 2026-12-29, over the target of 1 s. It now opens the asking agent's texts alone. The change measured here kept a file of which agent each item belongs to; [rows](#one-agents-rows-instead-of-the-ledger) have since replaced it.

Measured on 2026-12-29 from source, on copies of two of the owner's stores on the owner's Mac, 10 cores, at a load average of 21 to 27. Each agent was read once by each code, the two in alternation, with nothing kept in memory between reads. The times leave out starting the process and reading the ledger. All 40 answers were the same:

| Read, median / max | Store of 5,146 entries, 11 agents | Store of 3,346 entries, 9 agents |
| ------------------ | --------------------------------- | -------------------------------- |
| `show`, before     | 1,613 / 2,807 ms                  | 1,097 / 2,295 ms                 |
| `show`, after      | 176 / 311 ms                      | 186 / 352 ms                     |
| `recall`, before   | 1,906 / 2,334 ms                  | 1,663 / 2,977 ms                 |
| `recall`, after    | 297 / 787 ms                      | 265 / 405 ms                     |

The first read after an install has no owners yet and opens every text once: 1,078 and 1,151 ms. The file was 345 and 224 KB. What still grows with the whole store is reading that file and the kept ledger fold, not the texts.

**The whole command (pli_c5bdf349).** The installed 0.111.1 holds that change and still missed the target of 1 s. On 2026-12-29 on the same Mac, 20 runs of each at a load average of 25 to 33 gave a p95 of 1,852 ms for `show` and 1,496 ms for `recall`; 20 more at a load near 20 gave 1,117 and 1,096 ms. Three causes were in the command itself:

- `show <subject>` opened all of the agent's texts, about 660, to show one. It now opens the item of that subject.
- `recall` and `show` waited for each text before asking for the next. They now ask for up to 64 at once.
- The start of the command ran the same `git rev-parse` twice, once for each way of naming how Git finds a repository, and verified every agent's role to learn that one agent is registered. With none of the variables that tell the two ways apart set, they now share one answer, and the registry is read without verifying roles.

Measured the same day with two builds of the CLI that differ only in this change, in turns on the live store, 20 runs of each, at a load average of 21 to 33. The whole process, median / p95. Eight calls of `show` and `recall`, with and without `--json`, gave the same bytes from both builds:

| Command          | Wall time, before | Wall time, after | CPU time, before | CPU time, after |
| ---------------- | ----------------- | ---------------- | ---------------- | --------------- |
| `show <subject>` | 1,358 / 2,469 ms  | 723 / 1,311 ms   | 740 / 785 ms     | 393 / 420 ms    |
| `recall`         | 1,414 / 2,285 ms  | 1,074 / 1,727 ms | 776 / 847 ms     | 514 / 540 ms    |

At this load the p95 is still over 1 s. The largest part left is loading the CLI's modules, about 200 ms of CPU time that every `lervo` command spends (`lervo --version` takes 231 ms in all, and an empty Node process 29). On 2026-12-29 the installed 0.111.3, which holds this change, ran in turn with 0.111.1, 20 runs of each at a load average of 40 to 34. Median and p95 were 507 and 2,125 ms for `show`, against 1,141 and 5,177, and 639 and 2,680 ms for `recall`, against 1,350 and 5,311. The target was not met at that load.

### One agent's rows instead of the ledger

Both commands still parsed the kept fold of the whole ledger, 7.5 MB, and the file of every item's agent, 368 KB. They now read [rows](agent-memory-entries.md#show-and-recall) of the asking agent ([ADR-1116](../../../decisions/knowledge/store/ledger/1116-keep-one-agents-part-of-the-knowledge-ledger-as-rows.md)).

Measured on 2026-12-30 from source, on two copies of the owner's store on the owner's Mac, 10 cores, at a load average of 45 to 54. One copy is the store as it was, with 7,534 versions. The other holds each version twice, the second time as another agent's with its own text, so the asking agent's 686 entries are the same in both. Old and new code read in turn, 15 new processes each. The times leave out starting the process, loading its modules, and opening the store. Within each copy, all answers were the same. Median / largest:

| Read               | CPU, before  | CPU, after   | Wall, before     | Wall, after    |
| ------------------ | ------------ | ------------ | ---------------- | -------------- |
| `show <subject>`   | 56 / 119 ms  | 10 / 16 ms   | 295 / 1,028 ms   | 19 / 254 ms    |
| the same, doubled  | 101 / 139 ms | 9 / 12 ms    | 422 / 1,200 ms   | 14 / 219 ms    |
| `show`, all titles | 131 / 198 ms | 81 / 116 ms  | 494 / 1,097 ms   | 260 / 641 ms   |
| the same, doubled  | 185 / 259 ms | 84 / 110 ms  | 631 / 1,729 ms   | 248 / 422 ms   |
| `recall`           | 181 / 281 ms | 134 / 168 ms | 577 / 1,198 ms   | 451 / 1,139 ms |
| the same, doubled  | 247 / 372 ms | 134 / 197 ms | 1,043 / 2,005 ms | 485 / 1,633 ms |

Doubling what other agents wrote raised the CPU time of the old reads by 36% to 79%, and that of the new ones by no more than 4%. What is left in the last four rows is reading the agent's own texts. The first read makes the rows from the kept fold and opens every agent's texts once to learn whose they are. It took 820 ms of CPU time on the first copy and 1,468 ms on the doubled one, each measured once. The old code's first read of the doubled copy, which made its file of agents the same way, took 1,415 ms. The rows took 2.8 and 5.7 MB on disk. The table's new code is an earlier form of the rows.

The next form checked every row of the asking agent also for one subject. The landed form reads one subject's own rows and those that only a text says are the agent's. The two read in turn on 2026-12-30, 15 new processes each, at a load average of 39 to 47, with the same answers. Median / largest:

| `show <subject>`                   | CPU, all rows checked | CPU, landed    | Wall, all rows checked | Wall, landed    |
| ---------------------------------- | --------------------- | -------------- | ---------------------- | --------------- |
| The store as it was                | 16.2 / 17.7 ms        | 10.4 / 12.2 ms | 61.2 / 364.3 ms        | 22.1 / 200.8 ms |
| Doubled                            | 16.2 / 17.8 ms        | 9.8 / 12.4 ms  | 38.5 / 60.7 ms         | 26.5 / 238.1 ms |
| Ten times the agent's own 686 rows | not measured          | 11.7 / 14.9 ms | not measured           | 21.3 / 258.6 ms |

The rows of the last line were added straight to the file. `show` of all titles took a median of 89 and 82 ms of CPU time in the landed form, against 78 and 71 ms in the one before, 7 runs each; a run a little earlier gave 71 and 73 against 75 and 82, so the two are not told apart. `recall` was not measured again: the form before the landed one took 126 and 130 ms.

**The installed commands.** Release 0.111.5 holds the rows and 0.111.4 does not. On 2026-12-30 both installed releases ran in turns on the owner's Mac against the live store, whole process, with equal answers in all 90 rounds. Median / p95:

| Load average | Rounds | `show <subject>`, 0.111.4 | `show <subject>`, 0.111.5 | `recall`, 0.111.4 | `recall`, 0.111.5 |
| ------------ | ------ | ------------------------- | ------------------------- | ----------------- | ----------------- |
| 23 to 31     | 30     | 385 / 902 ms              | 258 / 562 ms              | 499 / 1,260 ms    | 427 / 1,040 ms    |
| 31 to 39     | 40     | 385 / 809 ms              | 284 / 511 ms              | 528 / 1,055 ms    | 466 / 1,104 ms    |
| 39 to 43     | 20     | 436 / 1,231 ms            | 364 / 589 ms              | 635 / 1,021 ms    | 525 / 1,000 ms    |

In these three sets `show` met the target of 1 s, and `recall` missed it in two of them. Neither meets it [over a day of work](#a-day-of-four-installed-commands). Its CPU time in the first set was 359 / 436 ms, against 218 / 260 ms for `show`. The largest part that only `recall` has is opening and searching every current text of the asking agent and up to 512 replaced ones. In one profile that step lasted about 207 ms from start to end, with about 39 ms of CPU time on the main thread. It grew with what the agent had written, until [recall read an index of words](#an-index-of-words-for-recall).

### An index of words for recall

`recall` still opened every current text of the asking agent and up to 512 replaced ones to search them. It now reads an index from each word to the agent's texts, and opens only those it returns ([ADR-1135](../../../decisions/knowledge/store/ledger/1135-search-an-agents-memory-by-an-index-of-its-words.md)).

Measured on 2026-12-30 from built code, on two copies of the owner's store on the owner's Mac, 10 cores. One is the store as it was, in which the agent has 873 versions. In the other each of them stands again nine times, under a subject and with a text of its own, 7,917 current texts in all. Old and new code read in turn, a new process each, with seven queries: rare words, a path, a word nobody wrote, and a sentence with common words. The times leave out starting the process, loading its modules, and opening the store. Median / p95:

| Copy                        | Reads of each | Texts opened, before | after   | CPU, before    | CPU, after | Wall, before     | Wall, after |
| --------------------------- | ------------- | -------------------- | ------- | -------------- | ---------- | ---------------- | ----------- |
| The store as it was         | 21            | 873                  | 0 to 10 | 135 / 153 ms   | 16 / 24 ms | 227 / 416 ms     | 20 / 44 ms  |
| Ten times the agent's texts | 14            | 7,917                | 0 to 10 | 922 / 1,042 ms | 18 / 65 ms | 2,127 / 2,900 ms | 27 / 305 ms |

The load average at the end of each was 40 and 51. The results were the same in all 35 pairs. In the second copy the old code also said each time that 727 replaced texts were past its limit. The new code opened those in its first three recalls, and then nothing was left to look at.

The first recall of an agent opens its texts once to learn their words. On the copy of the store as it was, with the rows made again as after an upgrade, it took 1.7 s of CPU time and 3.2 s in all. In the larger copy it took 4.8 and 9.9 s. Each was measured once.

**The installed command.** Release 0.111.8 holds the index and 0.111.7 does not. On 2026-12-31 both installed releases ran `recall` in turns on the owner's Mac, whole process, with four queries: a phrase, a path, a word nobody wrote, and a sentence. Each release had a home of its own with a clone of the store: in one shared home each rewrote the other's hook runtime at every turn, which took about 110 ms of CPU time. In every round 0.111.8 also ran against the live store. Each set has 44 rounds. Wall time, median / p95:

| Load average | 0.111.7, clone   | 0.111.8, clone | 0.111.8, live store |
| ------------ | ---------------- | -------------- | ------------------- |
| 39 to 47     | 576 / 1,198 ms   | 406 / 745 ms   | 371 / 847 ms        |
| 41 to 54     | 1,398 / 2,390 ms | 784 / 1,583 ms | 766 / 1,392 ms      |
| 40 to 81     | 1,055 / 2,268 ms | 516 / 1,425 ms | 583 / 1,232 ms      |

The median CPU time was 375 to 411 ms with 0.111.7 and 224 to 246 ms with 0.111.8, on the clone and on the live store alike. Both releases gave equal answers in all 132 rounds. `recall` met the target of 1 s in the first set and missed it in the other two.

Release 0.111.9 also keeps [Git's answer for the next process](#gits-answer-for-the-next-process). Later the same day it ran in turns with 0.111.8 in the same way, again 44 rounds a set. The first three sets were taken within two minutes, and an independent review took the other three 3 to 9 minutes later:

| Started | Load average | 0.111.8, clone | 0.111.9, clone | 0.111.9, live store |
| ------- | ------------ | -------------- | -------------- | ------------------- |
| 20:19   | 39 to 50     | 230 / 336 ms   | 194 / 288 ms   | 191 / 224 ms        |
| 20:20   | 35 to 39     | 262 / 401 ms   | 204 / 312 ms   | 198 / 317 ms        |
| 20:20   | 32 to 36     | 234 / 333 ms   | 194 / 246 ms   | 194 / 260 ms        |
| 20:24   | 23 to 31     | 618 / 958 ms   | 567 / 915 ms   | 553 / 998 ms        |
| 20:28   | 31 to 36     | 507 / 811 ms   | 411 / 799 ms   | 378 / 723 ms        |
| 20:30   | 29 to 32     | 393 / 663 ms   | 345 / 623 ms   | 303 / 590 ms        |

The median CPU time was 220 to 242 ms with 0.111.8 and 189 to 210 ms with 0.111.9. The answers were equal in all 264 rounds. On the live store the p95 of 0.111.9 was 224 to 998 ms, so each of the six sets is within the target of 1 s, one of them by 2 ms. Three of its 264 runs there took longer than 1 s, the slowest 1,326 ms. At a similar load average the p95 differed up to threefold, and the slowest set had the lowest load average, so within these 11 minutes the load average did not predict the wall time. Over a day the times do rise with it ([by load average](#a-day-of-four-installed-commands)). What made the host slower in the later sets is unknown.

The p95 of 0.111.8 was within the target in these sets too, although it had missed it in two of the three sets above. So the new release takes less time in the same rounds, but these sets do not show that it is what brought the p95 under 1 s. They cover 11 minutes of one evening. Over a day of work `recall` misses the target by far: its p95 was 3,648 ms ([A day of four installed commands](#a-day-of-four-installed-commands)).

The first recall after the rows were removed from the clone took 7.8 to 9.6 s in all and 2.3 to 2.5 s of CPU time, over 5 runs. It makes the rows of the whole store and learns the asking agent's words. The load average was 81 just after. The recall after it gave the same answer each time.

## The Git hook gate

Lervo's Git hooks run `lervo knowledge gate` in a new process at every commit and push, under a 2-second watchdog. Past it, the hook lets the action run and records `failed_open` (pli_6867c925). On a loaded host the gate often ran past it. A profile of that process put about 30% of its time in compiling the CLI, 24% in folding the ledger from its first event, and 23% in loading every event validator. Three changes address the first two and a defect found while measuring them:

- **A kept fold.** When a read folds more than 256 events past the last kept fold, the store writes the fold to `ledger/fold-<code>.json` in its directory (`knowledge-store-fold-file.ts`), one file for each code identity ([ADR-0969](../../../decisions/knowledge/store/ledger/0969-keep-each-codes-knowledge-ledger-fold-in-its-own-file.md), [ADR-1017](../../../decisions/knowledge/store/ledger/1017-name-the-knowledge-ledger-fold-by-its-rules.md)). The file holds the fold, the sequence and hash of its last event, and the identity of the code that made it. A new process starts from that fold and folds only later events. Before using it, the process reads the fold's last event from the store and compares its hash, as it does for a fold kept in memory. Each event's hash chains every earlier one, so a store with another history, a shorter one, or a restored copy fails the comparison and is folded from the start. ADR-0602 proves each event at use. The process that made the fold proved the events in it, and this process proves the event that anchors it again. The code identity is a digest of the bundled code of the modules whose rules make a fold, set when the bundle is built, together with the version of the file's form. Bundles and releases with the same rules share a fold, and code with other rules never reads it: its first read folds from the start and keeps a new file. Code that runs from its modules' own files has no digest and is known by their path, size, inode, and modification time. A process that keeps its fold removes the folds other codes last wrote 24 hours or more before. The file is a rebuildable projection: a process ignores it when it is unreadable, malformed, or written by other code, and a failed write changes nothing. A refused write is noted in `ledger-fold-unkept.json` in the store's directory, with its reason, the fold's bytes or the file system's code, and the event the fold had read to; a kept fold removes the note. Until then every new process folds the store's whole ledger again, so the operating attention report names it as the knowledge lifecycle issue `knowledge_store_fold_<reason>`, or `knowledge_store_fold_unknown` when the note does not read (`knowledge-store-fold-attention.ts`, pli_6fd8ab2c).
- **A compile cache.** The CLI's entry enables Node's module compile cache before it loads the rest, so a new process reuses V8's compiled code. V8 rejects a cache entry whose source differs, and `NODE_DISABLE_COMPILE_CACHE=1` turns the cache off.
- **Staged paths with less than a second left.** The commit's freshness check (ADR-0716) lists the staged paths with `git`, within the time left before the gate's own bound. That time comes from `performance.now()`, so it is almost never a whole number of milliseconds, and `execFile` refuses a timeout that is not one. Whenever less than a second was left, which is whenever the gate spent more than half a second before the check, the listing failed before `git` started, and the commit was recorded as `staged_paths_unavailable`. The time left is now rounded down before it reaches `git`.

Measured on a copy of the owner's store on the owner's Mac on 2026-12-09, with the same build, while the load average stayed near 30 on 10 cores. CPU time is user plus system time of the whole `lervo knowledge gate --action commit` process:

| Condition                                | Runs | CPU time       |
| ---------------------------------------- | ---- | -------------- |
| No kept fold, compile cache off (before) | 3    | 0.97 to 1.01 s |
| Compile cache only                       | 2    | 0.84 to 0.85 s |
| Kept fold and compile cache (after)      | 3    | 0.58 to 0.61 s |

Wall time in the same runs was 4.0 to 4.8 s before and 1.8 to 3.4 s after, moving with the host's load, so at this load the gate still often runs past its watchdog. The kept fold for this store is 2.9 MB. In a profile of the gate after both changes, folding the events after the kept fold took 9 ms. Loading every schema's validator was the largest part left in that build. Each validator is now a member of its own, loaded on first use ([ADR-0844](../../../decisions/execution/verification/0844-load-each-schema-validator-on-first-use.md)), so a gate loads 4 of 233: the project manifest's, the event reader capabilities', the event's, and the check record's. `apps/cli/test/knowledge-gate-bundle.test.ts` runs the built gate with no other validator beside it, and runs it over a ledger whose first event no longer reads, which only a fold from the start would meet.

On 2026-12-23, 251 of the 256 stored unchecked changes were `deadline_exceeded`, 224 of them at the commit (pli_a46381fb). At least 142 of those 224 had no time left when the freshness check began: the gate had spent it. Three causes were in the gate before the check, and each is removed where it arose:

- **A write lock at every open.** Opening the event database took `BEGIN IMMEDIATE` even when nothing had to change, so a gate waited for whatever another process was writing. A current database now opens without it ([event database opening](../../execution/context-quality/recording-storage-reuse.md)).
- **Every workspace ever made.** Finding the checkout's roots read all 469 conversation workspace records, 454 of them `removed`, which is a final state. The records' directory now keeps the IDs of settled records in `.settled-records.json`, and the lookup of a live workspace skips them. The file is a rebuildable projection: when it is missing or unreadable, every record is read once and the file is written again. A record's new state becomes visible only after its event is written and is never put back, so a listing cannot keep a `removed` state that a failed transition then undid.
- **The record before the check.** The gate recorded its decision, which waits for the store's writer, and only then checked the documents. It now checks first and records after, also when an earlier gate left records to write and when the gate could not decide.

Measured on 2026-12-23 on a copy of the owner's records on the owner's Mac, before and after the first two changes in alternation, at a load average of 33 to 35 on 10 cores:

| Condition                                                 | Runs of each | Before            | After            |
| --------------------------------------------------------- | ------------ | ----------------- | ---------------- |
| One gate at a time, CPU time, median                      | 24           | 515 ms            | 445 ms           |
| One gate at a time, wall time, median / p90               | 24           | 624 / 754 ms      | 549 / 784 ms     |
| Eight gates at once, wall time, median / p90              | 48           | 1,546 / 1,711 ms  | 1,082 / 1,539 ms |
| Another process holds the store's lock for 3 s, wall time | 3            | 3,053 to 3,090 ms | 349 to 816 ms    |

The p90 of one gate at a time did not improve. These runs carried no hook claim, so they wrote no record, and the third change is held by a test, not by this table. The check itself was the fourth cause.

- **The whole relation web for one commit.** The check read every edge, document, and tracked file of the stored relation web, and the whole file of stored suspicions, whatever the commit changed. It now reads only the rows that touch the changed paths and their directories ([the part one commit reads](../../../specs/repository-knowledge-compilation/relation-web.md#the-part-one-commit-reads)), and the stored suspicions only when the commit has a suspicion.

Measured on 2026-12-23 on a copy of the owner's stored web (about 17,200 edges and 2,068 documents) with the paths of real commits, a new process for each check, the two builds in alternation, at a load average of 30 to 32 on 10 cores. Times are of the check alone, under its unchanged 500 ms bound:

| Condition                                | Runs of each | Before             | After             |
| ---------------------------------------- | ------------ | ------------------ | ----------------- |
| One check at a time, median / p90 / max  | 24           | 127 / 181 / 427 ms | 56 / 85 / 184 ms  |
| Eight checks at once, median / p90 / max | 40           | 305 / 539 / 616 ms | 74 / 160 / 199 ms |
| Eight checks at once, left unchecked     | 40           | 8                  | 0                 |

In the first ten checks of each condition, reading the web took 65 to 94 ms before and 9 to 23 ms after one at a time, and 156 to 216 ms before and 13 to 95 ms after with eight at once. An earlier run of the same comparison, at a load average that rose from 30 to 37, was slower on both sides: with eight checks at once, 35 of 40 were left unchecked before and 4 of 40 after. So a busy enough host can still run a check out of time. Each such miss now names the step that ran out, and the turn's end or the resident check covers it later ([change-time checks](../document-freshness/change-time-checks.md)). The turn-end check's own refresh still reads the whole web.

On 2026-12-25, with those changes installed, 70 document checks at about 219 commits still ended as `deadline_exceeded` in 14.5 hours, 67 of them with no time left at their start. The fifth cause was the kept fold itself.

- **One fold file for every bundle.** The CLI, the Git hook gate, and the terminal hook runtime are bundles with different code identities, and all kept their fold in `ledger/fold.json`. Each replaced the others' fold, so a gate that found another's fold read the whole store again. Each code now keeps its own file ([ADR-0969](../../../decisions/knowledge/store/ledger/0969-keep-each-codes-knowledge-ledger-fold-in-its-own-file.md)).

Measured on 2026-12-25 on a copy of the owner's store on the owner's Mac. Two copies of the CLI build, so two code identities, ran the commit gate in turn. The build with the change and the build of the same commit without it alternated, at a load average of 12 to 20 on 10 cores:

| `lervo knowledge gate --action commit`       | Runs of each | Before                   | After                |
| -------------------------------------------- | ------------ | ------------------------ | -------------------- |
| Wall time of the process, median / p95 / max | 44           | 1,009 / 1,880 / 2,150 ms | 298 / 553 / 1,100 ms |
| CPU time of the process, median              | 44           | 782 ms                   | 332 ms               |

These runs carried no hook claim. In the comparison every gate before the change met another code's fold. How often that happens in daily work, and so how many of the 67 it explains, is unknown until a day in an installed release is counted.

Counted in one project's store, Lervo's own, on the owner's Mac from 2026-12-25T19:58Z to 2026-12-26T20:05Z, with CLI 0.106.0 to 0.106.4 installed. All three columns count that project alone. A check is one check ID at the Git hook:

| Git-hook checks                         | 2026-12-24 | 2026-12-25, before 0.106.0 | The day counted |
| --------------------------------------- | ---------- | -------------------------- | --------------- |
| No decision within the hook's 2 seconds | 23 of 478  | 110 of 617                 | 23 of 832       |
| Share                                   | 4.8%       | 17.8%                      | 2.8%            |

- Of the 23, 19 finished late (18 `allowed`, 1 `held`), 2 failed with `check_failed` during a load average of 38 to 42, and 2 have no later result in the store. Whether those 2 finished, and why the 2 failed, is unknown.
- For 21 of the 23, the provider's tool hook had decided the same action in time, so 2 of 832 actions had no check in time by ADR-0855's measure.
- The goal of under 1% of Git-hook checks is not met. A profile of the installed gate at a load average near 22 took 175 to 238 ms up to its decision, with no single large part: 45 to 50 ms loading modules, about 35 ms reading the ledger, and about 2 ms on validators.
- Two recorded times show part of where the 19 late gates spent their time. A late result carries the time the gate's own code began, once its modules were loaded, and the hook's `deadline` line carries the time the hook gave up, cut to whole seconds. The hook gives up at least 2 seconds after it starts the gate, so from the hook's start of the gate to the gate's own code took at least 1 second less the time between the two records. That is at least 0.3 seconds for 14 of the 19. For one of them it is at least 1.56 seconds, and for another at least 2.51, so that gate had passed the watchdog before its check began. For the other 5 the two times show less than 0.1 seconds or nothing.
- The two times do not show when each gate finished, what it waited on after it began, or why its start was slow. Those are unknown.
- A second project on this Mac had 129 Git-hook checks in the same period, 5 of them with no decision in time (3.9%). Together that is 28 of 961 (2.9%). Three other stores could not be read, so their checks are unknown.

On 2026-12-26, each of 5 installs in Lervo's own project was followed by one gate that folded the store from the start, and 2 of those 5 ran past the hook's 2 seconds. The sixth cause was the name of the kept fold.

- **A new fold for every install.** A code was known by its bundle's file, so each install, and each of its three bundles, folded the store from the start although the rules that make a fold were the same. A code is now known by those rules ([ADR-1017](../../../decisions/knowledge/store/ledger/1017-name-the-knowledge-ledger-fold-by-its-rules.md)).

Measured on 2026-12-27 on a copy of the owner's store on the owner's Mac, 10 cores. The build with the change and the same build with the old name took turns. Each run copied the build to new files, as an install does, and ran the gate twice. The time is from the process's start to the moment before the document check. The second set ran beside 8 processes that only used CPU time:

| Gate after an install, median / max | Runs of each | Load average | Before           | After          |
| ----------------------------------- | ------------ | ------------ | ---------------- | -------------- |
| First gate                          | 12           | 12 to 14     | 695 / 932 ms     | 530 / 651 ms   |
| Second gate                         | 12           | 12 to 14     | 174 / 253 ms     | 161 / 397 ms   |
| First gate, loaded                  | 10           | 12 to 28     | 2,046 / 7,630 ms | 686 / 3,072 ms |
| Second gate, loaded                 | 10           | 14 to 28     | 603 / 2,255 ms   | 582 / 2,441 ms |

The first gate folded the store from the start in 22 of 22 runs before and in 0 of 22 after. In the loaded set, 8 of 10 first gates before and 2 of 10 after had already passed the gate's own bound of 1.5 seconds. The second gate is the same work in both builds, and 3 and 2 of 10 passed the bound there, so load alone still makes a gate late. The installed effect is not measured yet.

## Two live sessions of one agent

ADR-0726 decision 5 says two live sessions of one agent that write the same subject at once both keep their text, and the next write merges them with nothing lost (#1243). This was measured on real data, not a simulation: the knowledge store's `knowledge.version.published` events on the owner's Mac from 2026-12-06 to 07, with each version's content read from the store. Sessions are named by their digests, as entries name them.

**The run.** Noel's lesson `memory_49af8e376e902ef19ec42223`, on subject `packages/repository-knowledge-runtime`:

- v657, 08:30:29Z, hash `68f2d7716961`: Noel's session `76425dc55a39` wrote that an exchange-wait writer must say unknown (`null`), not none (`[]`), when it cannot name the waiting records.
- v886, 17:54:32Z, hash `d0a905d0ce8b`: Noel's other session `323b1b7bbd8d`, live at the same time, wrote at `lervo work done --learned` from an earlier base that a confirmed violation is identified by rule, kind, and position. Its base had moved, so the store kept v657's text beside it in `unmerged`. This is the unmerged version.
- v889, 17:54:59Z, hash `18f3379c6845`: 27 seconds later, the second session read the two texts in its command's reply and wrote them as one with `lervo agent memory record`. Both texts are in v889 word for word, and `unmerged` is empty. This is the merge.

Orin's `memory_387ece8c292a9eb42a69c02d` (`apps/ade/scripts`) went the same way: v598 at 05:45Z kept beside v742 at 13:39:09Z, merged by v743 38 seconds later.

**What was lost.** Across the two days, 22 unmerged versions arose on 16 items of 6 agents (Eren, Orin, Mira, Noel, Bora, Haru). Of the 16 writes that followed them:

- 7 merged every text. All were `lervo agent memory record` by the session that had just read the texts, within about a minute.
- 1 (v800) had its base move again, kept both again, and was merged at v801.
- 8 lost the text kept beside. Each was a lesson at `lervo work done --learned` on other work, written from a version its session had been shown: v683, v713, v738, v773, v799, v914, v958, and v966. At v914 on 19:10:44Z, Orin's lesson on #1341 replaced `review/adr-0738-turn-judge` (v908, two texts). Orin restored it by hand at v915.

So both texts were kept every time, but "nothing lost" failed in 8 of 16 cases. The cause was that a `--learned` write replaced the whole version, including texts it had been asked to merge with a different command. Since this fix, a lesson replaces only its own text and carries the other texts it was shown, and only `lervo agent memory record` merges ([concurrent writers](agent-memory-capture.md#concurrent-writers)). The fix is pinned by a test of the same shape as the run: a `lervo work done --learned` on a version its session was shown keeps the other session's text.

The run also showed that one session was named by two digests. In the run above, v886 names `323b1b7bbd8d` and v889 names `ebd8c5ce07ff`, but both came from one session: `--learned` hashed the provider with the session ID, while `lervo agent memory record` and the store's delivery events hash the session ID alone. Entries now use the store's form ([entry shape](agent-memory-entries.md)). A report that counts sessions by digest must join older entries by both forms.

The six versions still unmerged when this was measured on 2026-12-07 are delivered with both texts until their agents merge them.
