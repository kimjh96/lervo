# A turn that waits for what it started

Status: `planned`
As of: 2026-12-05

Part of [work records](../work-records.md) ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). Owner rule rule_0336b0ee lets an agent wait for its own checks with a background watch: it ends its turn while the watch runs, and the watch ends when the checks end. Rule 2 reads a turn that ends without a result as stopped work. So such a turn was called again ("Your last turn ended without a result"), and then went up to its requester.

The core already sees that a turn ended while commands or subagents it started still run. It held such an end in memory and judged it when that work ended, but by rule 2, so the wake counted as a step toward going up. It also lost the end on a restart, and nothing bounded the wait (pli_cd30d7e1).

## No agent action

The agent does nothing for this wait. Lervo records no tool, pull request, or check for it. An earlier design had the agent run `lervo work wait --pr <number>`. The owner rejected it: it named a tool Lervo must not depend on, and an agent that forgot the command still went up. It is removed.

This wait ends with the provider. Such work holds a session for 30 minutes at most; then the session rests, and after 10 minutes of rest its provider ends together with what it runs ([Lervo ADE sessions](../../execution/product-surfaces/ade-sessions.md), "When a session rests"). A wait longer than that, such as a two-hour measurement, is one the agent hands Lervo ([below](#a-wait-the-agent-hands-lervo)). An agent that does not hand it keeps this wait as before.

## When a turn waits

A turn waits when it ends normally while what it started still runs, as the provider reports it ([turns the core starts](../../execution/product-surfaces/ade-core-link/turns-the-core-starts.md)). The core then writes the wait in the same write as the turn's names, before the end is judged. It writes it only for a record that is the turn's agent's move as its worker, without a result, and that has had fewer than three waits. Otherwise the end is judged by rule 2 when that work ends, as before.

While the wait holds:

- Rule 2 does not judge the end. The record stays with the worker. Nobody is called, and nothing goes up.
- The turn's names are judged on the records as the wait leaves them, so a name the end would have called by going up is not backed.
- `lervo work list` and the turn's work lines show the record under "Waiting:" as "waits for what your last turn left running".

## How it ends

| What happens                                                                                 | Then                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What the turn started ends, and no new turn of the session began                             | The end is judged now. The worker is called once: "What your last turn left running has ended." `again` does not change, so the wake is not a step of rule 2                                                                                                                                       |
| What the turn started ends while a turn of the worker already runs                           | Each wait of that agent in that conversation ends. The record of the running turn is not called, because rule 2 judges that turn's end, which may wait again. Every other waiting record is woken once, and its call waits for the running turn to end (Bora, #1057)                               |
| A later turn's end for the record, or a failed, interrupted, or cut-off end                  | The wait ends, and rule 2 judges that end as before                                                                                                                                                                                                                                                |
| The deadline passes, 60 minutes after the end                                                | The time waited counts as a turn that brought nothing: the worker gets the record once more, or it goes one step up if it already had. The call says that what the turn left running did not end in time. When work under the record is open, or a call on it is still to come, the wait only ends |
| The record leaves the worker: a result, a question, a hand-over, a drop, or the owner's stop | The wait ends for good. A send-back or an answer that brings the record back finds no wait                                                                                                                                                                                                         |
| A later call on the record reaches the worker                                                | The wait ends. It was for the turn before, and rule 2 judges the new turn's end                                                                                                                                                                                                                    |

When what a session started ends, every wait of that agent in that conversation ends with it, not only the one of the end held last: a turn on the owner's words may have come between. The end the wait was for is judged once. When its wait ended already, by the deadline, a later call, or a later turn, the end of what it started changes nothing. A session's calls go out while the records hold its end's wait; they wait only for a held end the records do not hold as a wait, until what it started ends ([reach](reach.md)).

## Bounds

- One wait holds on a record. A new one replaces it.
- A record has at most three waits in all. This is the one count in work records: without it, a turn that always leaves something running could be woken forever. After the third, rule 2 judges every end when what it started ends.
- A wait lasts 60 minutes at most. Its deadline is the second timer beside a usage limit's reset time. The core sets one timer for the earliest of them, and each look at the records ends a wait whose deadline passed.

## A wait the agent hands Lervo

[ADR-0730](../../../decisions/coordination/work-records/0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md). The agent hands the turn's record a wait that outlives its session, and ends its turn:

- `lervo work wait [<item-id>] --run [--within <duration>] -- <program> [<argument>...]`: Lervo runs the program apart from the session, and the wait is met when it exits. A pull request's checks are the agent's own watch, such as `gh pr checks 1234 --watch`, run this way. Lervo reads only its exit.
- `lervo work wait [<item-id>] --until <time>`: the wait is met at that time, a timestamp or a duration such as `90m`.
- `lervo work wait [<item-id>] --landed <commit>`: the wait is met when the default branch holds that commit, as of the last fetch ([ADR-0737](../../../decisions/coordination/work-records/0737-judge-work-records-by-what-they-wait-for.md), section 7). Git must know the commit (`work_commit_unknown`, which says to fetch), the default branch must not hold it yet (`work_commit_landed`), and a ref of the default branch must answer for it (`work_default_branch_unknown`, for a repository with neither `refs/heads/main` nor `refs/remotes/origin/main`, where the wait could never be met). It goes alone: with `--run`, `--until`, `--within`, `--for`, or a program it is `work_usage`.

| Rule                  | What holds                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Whose                 | Only the caller's move as the record's worker, with no result (`work_not_yours`), checked before anything runs                                                                                                                                                                                                                                                                                                                                                |
| How long              | At most 24 hours. `--within` defaults to 24 hours; `--until` is 1 minute to 24 hours ahead; `--landed` is 24 hours                                                                                                                                                                                                                                                                                                                                            |
| While it holds        | Rule 2 judges no end of the worker's turn on the record. Nobody is called. The session rests, and its provider ends, as any resting session's does                                                                                                                                                                                                                                                                                                            |
| The core's own wait   | It neither replaces a handed wait nor ends it. A handed wait replaces any wait that holds, and does not count toward the three                                                                                                                                                                                                                                                                                                                                |
| A later call          | Starts a turn as usual; the handed wait still holds after it                                                                                                                                                                                                                                                                                                                                                                                                  |
| The worker's own call | A call made by the worker's own last change, such as ending the work the record waited for, is answered by a wait the worker hands at that revision or later: it is not delivered, and the wait's end calls the worker. A call another party's change made, a call that shows a result of the work under the record (always another party's: the worker's own work closes when it ends), a call made after the wait, and the core's own wait are not affected |
| The record leaves     | The wait ends for good. The core stops a program still running at its next look, and its end changes nothing                                                                                                                                                                                                                                                                                                                                                  |
| `lervo work list`     | "waits for the program you handed Lervo, until <time> at the latest", "waits until <time>, as you handed Lervo", or "waits for the default branch to hold <commit>, until <time> at the latest"                                                                                                                                                                                                                                                               |

**The runner.** `--run` starts a Lervo runner in its own process group, with `LERVO_BACKGROUND=1`, so the session host never ends it or its program ([programs Lervo runs behind a session](../../execution/product-surfaces/ade-core-link/turns-the-core-starts.md#programs-lervo-runs-behind-a-session)). The wait is written only once the runner says that the program runs. The runner keeps its files in a directory of the wait under the repository's Lervo state: `request.json`, `runner.json` (its process identity and start time), `output.log`, and `exit.json`, written before the record changes. At the deadline it ends the program's process group, `SIGTERM` and then `SIGKILL` 10 seconds later. When the program ends, it writes `exit.json` and then the wait's end, which calls the worker. At each look at the records the core sends `SIGTERM` to the runner of every wait the records no longer hold (its record left the worker, a new wait replaced it, or it was never written a minute after the runner started); the runner ends the program's group the same way, `SIGKILL` 10 seconds later. It takes every `SIGTERM`, since the core may look again within those 10 seconds. Only a runner known alive by number and start time, and without `exit.json`, is signalled. Each new run wait removes the directories that last changed more than 7 days before.

**How it ends.**

| What happens                                                                                   | `ended`   | What the worker reads                                                            |
| ---------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------- |
| The program exits, as `exit.json` says                                                         | `met`     | It ended, with its exit code or signal, and where its output is                  |
| The time comes                                                                                 | `met`     | The time it handed has come                                                      |
| A look finds the commit on the default branch, even a look after the deadline                  | `met`     | The default branch holds the commit now                                          |
| The deadline passes, and a ref of the default branch answered that it does not hold the commit | `timeout` | The default branch did not hold it in time, as of the last fetch                 |
| The deadline passes, and no ref of the default branch answered for the commit                  | `lost`    | Lervo could not see whether the default branch holds it; fetch or check its name |
| The runner ended the program at the deadline                                                   | `timeout` | It did not end within the time given, and Lervo ended it                         |
| The runner is gone without `exit.json`, or a minute past the deadline it is not done           | `lost`    | Lervo could not see how it ended; check what it did                              |

Each call is once, and `again` does not change, so the wake is no step of rule 2. The call comes even while work under the record is still open, because the worker asked for it; after that call, the open work holds the record as before (pli_d9c61bb4: on 2026-12-07 four such ends woke nobody). The core reads `exit.json` and the runner's liveness for each run wait at every look at the records, and arms its one timer for a time wait's time, a landed wait's deadline, and a run wait's deadline plus a minute. Only `exit.json`, the time itself, or Git's answer that the default branch holds the commit makes a wait `met` (rule_71ba2fb3). Git that gives no answer for a landed wait's commit is not taken as "not on the default branch": at the deadline that wait ends `lost`, not `timeout`.

**A landed wait.** At each look, before it ends waits that ran out, the core asks Git, with one `merge-base --is-ancestor` per held landed wait's commit and ref, whether `refs/heads/main` or `refs/remotes/origin/main` holds it. It runs no `git fetch` and adds no timer, so a merge made on the forge is seen at the first look after some fetch, as for the `landing` wait ([what a record waits for](observed-waits.md)). A look comes when the records change, when a turn ends, and at the timer. `merge-base` exits 0 when the ref holds the commit and 1 when it does not; any other exit, 128 for a commit Git cannot read or for a ref that is missing, is no answer. The commit is held when a ref answers 0, not held when no ref answers 0 and some ref answers 1, and unknown when no ref answers (pli_20e2ba47: in a repository whose working branch is `develop`, Git reads the commit and both refs exit 128). Every caller keeps unknown apart: a landed wait whose commit is unknown at the deadline ends `lost`, and before it the wait holds, since a fetch may still bring the commit or the ref. Nothing closes and no `landing` wait is met on an unknown commit.

## The event

`plan.work.waiting` is written by the core when a wait begins, and again with `ended` set when the end of what the turn started, the deadline, or a later turn's end ends it. When the record leaves the worker, or a later call on it reaches the worker, the fold ends the wait and nothing is written. A written end replaces one the fold inferred for the same wait.

| Field                    | Meaning                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `itemId`                 | The record                                                                                                               |
| `agentId`, `workspaceId` | The worker and its conversation                                                                                          |
| `since`, `until`         | When the turn's end arrived, and the deadline                                                                            |
| `ended`                  | `null` when it began; else `watch`, `timeout`, or `turn`; for a handed wait `met`, `timeout`, or `lost`                  |
| `on`                     | `run`, `time`, or `landed` for a handed wait, at its start and its end; absent for the core's own wait                   |
| `commit`                 | With `landed` only: the full commit it waits for the default branch to hold                                              |
| `exitCode`, `signal`     | With a `met` or `timeout` end of a `run` wait: the exit code, or the signal that ended the program; one of them is null  |
| `revision`               | When it began, the record's revision; when it ended, the revision its own change left, or `null` when it changed nothing |
| `occurredAt`             | When it was written                                                                                                      |

A call says why it came from the wait only when `revision` names its revision.

**Privacy.** IDs and times, and for a handed program its exit code or signal name. It holds no command, tool, URL, path, output, or text. The runner's files stay on the host and are never published.

**Failure meaning.**

- A wait that cannot be written fails the names write with it, and the end stays held in memory. It is judged by rule 2 when what the turn started ends, as before.
- An end that cannot be written at the deadline leaves the wait held and shown; the next look at the records tries again.
- A core that restarts while an end waited in memory loses that end. The wait still holds in the records, and its deadline ends it.
- A reader that does not know the event reads no wait, and judges by rule 2 as before. Events written by CLI 0.82.0 also carry `pullRequest`, which readers ignore.
- A handed wait whose start cannot be written stops its runner, and the command fails with `work_wait_unsaved`. A runner that cannot start leaves nothing written, and the command fails with `work_wait_not_started`.
- A runner's end that cannot be written leaves `exit.json`, and the core's next look writes it.
- A reader that does not know `on` reads a handed wait as the core's own until its deadline.

**Provider neutrality.** The event names no provider. What a turn left running is the adapter contract's report of background tasks; Claude Code gives it as `background_tasks_changed`. A provider that reports none starts no wait.

## Tests

- `packages/repository-knowledge/test/work-record-wait.test.ts`: the wait holds without agent action, the end of the work wakes the worker once, the deadline applies rule 2 and then nothing more, a later turn or call ends it, the record leaving ends it for good, and the bounds.
- `apps/cli/test/work-room.test.ts`: today's cases. Haru's turn waited for its watch twice and was woken twice without going up, and then the deadline judged it. Noel's watch notice started the next turn before the watch's end was told, and that turn waited too.
- `apps/cli/test/work-command.test.ts`: `lervo work wait --pr` is no option, and the list shows a turn that waits; a handed wait's commands, refusals, and a run wait's end in the real records.
- `packages/repository-knowledge/test/work-record-handed-wait.test.ts`: a handed wait through every turn end, its three ends, its bounds, what does not end it, and the worker's own call it answers while another party's call, a call that shows another party's result under the record, a later call, and the core's own wait are left as they were, and a new wait that answers the end of the last one, with or without work open under the record; a running turn of the worker knows its own change but not the end of a run or time wait it handed, nor the core's own wait that runs out or whose watched work ends, all of which Lervo writes in the worker's name, and it still knows its own change that calls it after such a wait ended (`knownToCalledTurn`, [reach](reach.md#a-call-reaches-the-turn-that-runs), pli_a023dbaf).
- `apps/cli/test/work-wait-runner.test.ts`: the runner with real programs, its deadline, the program's whole group ended at the deadline and on a stop, each fired only once the program has started, no deadline or stop listener left once the program has ended, its start apart from its starter, a stop that ends even a program ignoring `SIGTERM` and survives a second `SIGTERM`, and what the core reads of it.
- `apps/cli/test/work-room.test.ts`: the core starts the worker's turn when a handed wait ends, and writes an end the runner left unwritten.
- `packages/repository-knowledge/test/work-record-landed-wait.test.ts`: a landed wait holds and calls nobody, is met once with its commit, times out once at its deadline with no step of rule 2, and names one full commit while no other wait names one.
- `apps/cli/test/work-wait-landed.test.ts`: `--landed` in a real repository: a short name resolved to the full commit with a 24-hour deadline and shown in `lervo work list`, `work_commit_unknown`, `work_commit_landed`, and `work_default_branch_unknown` for a readable commit with no main ref, every combination refused with `work_usage`, the wait met at the first look after a merge brings the commit to main, and at the deadline `timeout` when main answers that it does not hold the commit, and `lost` when Git can no longer read the commit or no main ref is left.
- `apps/cli/test/work-landed.test.ts`: `onDefaultBranch` keeps a commit held, not held, or unknown: one ref answering 1 is not held though the other ref is missing, a commit Git cannot read or a malformed name is unknown, and a readable commit is unknown when neither main ref is there.
- `apps/cli/test/work-room.test.ts`: the core starts the worker's turn when the default branch holds the commit, also at a look past the deadline, and at the deadline when it never did.
