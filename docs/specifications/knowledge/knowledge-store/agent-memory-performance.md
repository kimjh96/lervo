# Agent memory performance

Status: `proposed`
As of: 2026-12-07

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

The first probe is already chosen. On 2026-12-05, Juno found that verdicts and send-backs are `plan.work.changed` events, with `cause` set to `problem` or `returned`, in `.lervo/data/events.sqlite`. Juno then queried them read-only for the baseline below. A later Juno session that builds `lervo agent memory report` should use that without searching again.

## Supporting measures

`lervo agent memory report --since <time>` computes every measure from the event store (`plan.work.changed`, delivery events), the knowledge store, and `git`, so the same command gives the baseline and the result.

| Measure                            | Definition                                                                                                                                                                                                | Baseline before install                                                                                                              | Target after install                                                                                        |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Corrections on paths with a lesson | Committed work, not a review, that got a `problem` verdict or was sent back, on paths where the worker held a lesson delivered before its result, compared with the same paths before that lesson existed | 24.0% of all committed work (121 of 504, 2026-12-03 to 05: 69 problem verdicts, 64 send-backs)                                       | At most half the rate on the same paths before their lesson, over at least 30 works with a lesson           |
| Corrections without a lesson       | The same rate on work whose paths had no delivered lesson                                                                                                                                                 | 24.0%                                                                                                                                | Reported beside the first, so a fall that is not memory's shows as a fall in both                           |
| Repeated corrections               | A `problem` verdict or send-back on a path where the same worker was corrected before                                                                                                                     | 82 of 121 corrected works (67.8%), from the report over the baseline window                                                          | At most half the baseline                                                                                   |
| Lessons used                       | Lesson texts acknowledged with `--applied-memory`, out of lesson texts delivered                                                                                                                          | 0 used, after 23 to 326 subject lines shown to each of 9 agents                                                                      | At least 25%; every agent that received 5 or more lesson texts used at least one                            |
| Delivery size                      | Memory characters per session start and per action                                                                                                                                                        | Up to 500 characters at start, of plan-ID subject lines, with no text                                                                | Within the 1,500-character start share and the per-action budget in every delivery, whatever the store size |
| Delivery cost                      | Wall time and CPU time (`process.cpuUsage`) that memory selection adds to a hook, recorded on a tool hook's first delivery event                                                                          | Not recorded today; whole hook p95 is 814 ms for a tool hook, 3,878 ms for a prompt, 2,773 ms for `Stop` (1,962 hooks on 2026-12-05) | Memory selection at most 20 ms wall and 20 ms CPU at p95; whole hook p95 not above baseline by more than 5% |
| Store size over time               | Each agent's live entries and bytes, week by week                                                                                                                                                         | Juno: 79 live entries, 67,933 bytes in 3.5 days, none dormant                                                                        | Net weekly growth in week 4 at most a quarter of week 1, with no growth notice                              |
| Flatness                           | Delivery cost and size in week 4 against week 1                                                                                                                                                           | —                                                                                                                                    | Within 10%                                                                                                  |

### How the report counts

`lervo agent memory report --since <time> [--until <time>]` measures the window `[since, until)`; `--until` defaults to now.

- **A committed work** is a work record, not a review, whose first change with a result commit falls in the window. Changes from an older copy of a record are skipped, as the ledger skips them.
- **Corrected** means a `plan.work.changed` event with `cause` `problem` or `returned` on that record before `until`.
- **A work's paths** are the files its result commits changed, a merge's against its first parent, as Git reports them. A work with any commit this clone does not have is counted in the overall rate and reported as unread, never as a work with or without a lesson.
- **A lesson** is a memory entry with scope paths whose text reached a session of its own agent before the work's first result, in a delivery event that names that agent. A delivery of the entry to another agent does not count. A work is **with a lesson** when one of its paths matches one of those scope globs.
- **Before the lesson** counts works by any worker, from any time, on the paths of the lessons held in the window, whose first result came before the lesson was said.
- **Repeated** counts corrected works in the window whose worker had an earlier corrected work that changed one of the same files.
- **Repeated** is judged against the same count over the baseline window, which the report computes from the same records each time it runs.
- **Lessons used** counts delivery and acknowledgement events in the window only. Its denominator is every lesson text delivered, one per entry per session. A text in a session that never acknowledged counts as delivered and not used, because use is claimed only when an acknowledgement names the entry. Texts are counted by the agent whose session received them.
- **A target is judged** only with at least 30 works with a lesson and 30 works on the same paths before the lessons, 30 corrected works in the window and in the baseline window, or 30 delivered texts, and only when at least one agent received 5 texts. With fewer, the line says why it is not judged, in text and in JSON. It never says `met` on data it does not have.

The baseline window is `2026-12-03T00:00Z` to `2026-12-05T10:15Z`: `--since 2026-12-03 --until 2026-12-05T10:15Z` gives 121 of 504 corrected.

The first reading after lessons began reaching agents, `--since 2026-12-06T04:00Z` run at 2026-12-07T08:08Z, already has 77 works with a lesson, past the 30 the rate needs. It misses the target: 36 of those 77 were corrected (46.8%), against 183 of 651 (28.1%) on the same paths before their lessons and 34 of 102 (33.3%) without a lesson; 54 of the 70 corrected works (77.1%) repeat an earlier correction of the same worker on the same files, against 82 of 121 (67.8%) in the baseline window, so repeats did not fall to half. Lessons used miss too: 28 of 379 delivered texts were used (7.4%) against the 25% target, and two of the 9 agents that received 5 or more texts never acknowledged one (18 and 96 texts). It is a finding to explain and fix: a lesson may be delivered on the paths where work is corrected most, which this measure cannot tell from a lesson that does not help. The 14-day report decides, with the cause named first (pli_1ebb0b64).

The report computes the correction measures and lessons used, and ends each line with its target from the table and whether it is met, judged only when there are enough works or texts to judge. From schema 24, each delivery records the characters of the memory it gave and the wall and CPU time its hook spent reading and choosing memory ([knowledge store events](events.md#knowledgedeliveryrecorded)), and the report judges the four other measures from them and from the store:

- **Delivery size** reads `memoryCharacters` on every delivery in the window that carries memory: a session start against the 1,500-character start share, and a tool call or a prompt against the 1,500-character action budget. One delivery over its budget misses the target, however few there are; within budget is judged only over at least 30 deliveries with memory.
- **Delivery cost** sums `memorySelection` over the deliveries of one hook (one session and turn digest); a tool hook records its deliveries after every call has chosen, so its first delivery carries the selection time of all its calls. It judges the p95 (nearest rank) of wall and of CPU time over at least 30 timed hooks against 20 ms each. Only tool hooks are timed. The clocks are the process's own, and a session start or prompt chooses memory beside other hook work that runs concurrently, which they would count as selection time; a tool hook chooses alone in its process. A prompt-only delivery reads no session memory, since a prompt's recall is its own path. A tool hook that read memory and recorded no delivery is not timed. CPU time is the hook process's on all its threads, the V8 compiler and garbage collector threads and the file-read pool included, so it can exceed wall time; a Git child process the reads wait on counts in wall time only.
- **Store size** counts each agent's live entries (not at rest, at agent level) and their stored bytes at `--since` and at the end of each full week after it, replaying the store's versions. A memory version is dated when its entry was said, so each week's end replays every version dated before it. Week 4's net growth in bytes must be at most a quarter of week 1's (none, if week 1 shrank), and any `agent_memory_growing` notice in the window misses the target on its own.
- **Flatness** compares week 4 with week 1, counted from `--since`, for memory characters per delivery and wall and CPU time per hook: each week 4 p95 must be at most 10% above week 1's, with at least 30 samples in each week. Under four full weeks it is not judged.

Whole hook p95 against its baseline stays not measured, in text and in JSON: no event records how long a whole hook ran. Until a writer selects schema 24, deliveries carry neither field, and the four measures say not judged.

The report runs 14 days after install for every measure but store size, and again at 28 days for all of them. Corrections need at least 30 works with a lesson; with fewer, the window extends until there are 30 and the report says so. A target missed is a finding to fix, not a reason to close.

## Simulated long use

Before install, a simulated six-month run drives the real capture, delivery, acknowledgement, and retirement code for 9 agents, day by day (`apps/cli/test/memory-six-month-simulation.test.ts`). Each agent works mostly on subjects and paths it already has, some entries are reversed by later decisions, and commits on `main` delete areas of the repository and add new ones. Lessons in some areas are acknowledged whenever their text is delivered; lessons in the others never are. The test asserts:

- each agent's live entries level off: across the 9 agents, live entries added from week 18 to week 26 are at most a quarter of the entries live in week 8;
- every session start and every action delivery stays within its share on every simulated day;
- memory selection's CPU time stays within its 20 ms p95 target in the last simulated month;
- every useful entry in a live area is live at the end. A useless one is dormant with reason `unused` once its text has reached the 10 sessions an unused entry is given; one recorded too late to reach them is still live. An entry whose area was deleted is dormant as `unused` or `paths_gone`;
- no entry is delivered after a later decision reversed it;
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

Before the fix, the CPU assertion failed at 25.1 ms in the last month; after it, every assertion passes. The test reports wall time but does not assert it, because it moves with the host's load. A fresh process still folds the store from the start, 27 to 99 ms here, as a command or a hook the context server did not serve does; [a fresh process's first read](#a-fresh-processs-first-read) names each part of that cost.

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
- A fold saved to disk between processes would skip the ledger read, but it is a second copy of the store's state with its own way to go stale, and a process would still need to verify it against the ledger before trusting it. It is not built; the per-directory fold kept by a long-lived process (pli_95283bb6) already serves every hook the context server answers.

Importing the CLI's packages, 314 to 415 ms, costs a fresh process far more than this read and is not part of it; it is measured with the released CLI's process costs (pli_97862789).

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
