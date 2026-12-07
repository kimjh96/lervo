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
| Repeated corrections               | A `problem` verdict or send-back on a path where the same worker was corrected before                                                                                                                     | Computed by the report from the same events before install                                                                           | At most half the baseline                                                                                   |
| Lessons used                       | Lesson texts acknowledged with `--applied-memory`, out of lesson texts delivered                                                                                                                          | 0 used, after 23 to 326 subject lines shown to each of 9 agents                                                                      | At least 25%; every agent that received 5 or more lesson texts used at least one                            |
| Delivery size                      | Memory characters per session start and per action                                                                                                                                                        | Up to 500 characters at start, of plan-ID subject lines, with no text                                                                | Within the 1,500-character start share and the per-action budget in every delivery, whatever the store size |
| Delivery cost                      | Wall time and CPU time (`process.cpuUsage`) that memory selection adds to a hook, recorded on each delivery event                                                                                         | Not recorded today; whole hook p95 is 814 ms for a tool hook, 3,878 ms for a prompt, 2,773 ms for `Stop` (1,962 hooks on 2026-12-05) | Memory selection at most 20 ms wall and 20 ms CPU at p95; whole hook p95 not above baseline by more than 5% |
| Store size over time               | Each agent's live entries and bytes, week by week                                                                                                                                                         | Juno: 79 live entries, 67,933 bytes in 3.5 days, none dormant                                                                        | Net weekly growth in week 4 at most a quarter of week 1, with no growth notice                              |
| Flatness                           | Delivery cost and size in week 4 against week 1                                                                                                                                                           | —                                                                                                                                    | Within 10%                                                                                                  |

The report runs 14 days after install for every measure but store size, and again at 28 days for all of them. Corrections need at least 30 works with a lesson; with fewer, the window extends until there are 30 and the report says so. A target missed is a finding to fix, not a reason to close.

## Simulated long use

Before install, a simulated six-month run drives the real capture, delivery, acknowledgement, and retirement code for 9 agents, day by day. Each agent ends about 15 pieces of work a day, mostly on subjects and paths it already has; some entries are contradicted later; and repository changes delete paths. A set of useful entries is acknowledged whenever delivered, and a set of useless ones never is. The run shows:

- each agent's live entries level off: growth over the last two months is a small fraction of the first two;
- every session start and every action delivery stays within its share on every simulated day, and memory selection stays within its wall and CPU targets at the largest store size;
- every useful entry is still live at the end, and every useless one is dormant with its reason;
- no superseded entry is still delivered;
- the growth notice names an agent in a variant where retirement is switched off, and none in the normal run.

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
