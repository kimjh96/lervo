# ADR-0899: Never rerun a held head beside its other verification

Status: `accepted`
Decision date: 2026-12-23
Amended by: [ADR-1033](../run-recovery/1033-start-a-run-without-waiting-for-the-one-it-replaces.md) (Context: the two workflows share no concurrency group; a newer run's plan job cancels the older one)
Amended by: [ADR-0971](0971-rerun-a-few-held-heads-at-a-time.md) (decisions 1 and 2: a hold asks for no rerun and no longer reads the head's other runs), [ADR-1047](../merge-admission/1047-land-passed-pull-requests-together-through-one-verified-landing.md) (decision 4: the next sweep leaves a head that passed before to a landing)
Amends: [ADR-0786](0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md), decisions 2 and 3; [ADR-0802](0802-let-a-hold-name-its-run-and-sweep-ended-runs-instead-of-waiting-on-a-runner.md), decision 3; [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The merge a pull request run verifies"
Related: [ADR-0783](0783-let-a-pull-request-run-a-base-change-cancelled-give-way-to-its-hold.md), [ADR-0828](0828-verify-a-pull-request-on-its-current-base-and-hold-base-changes-no-event-reported.md), `pli_692576103b97d3bb1e172864`

## Context

Two workflows can verify one pull request head: `code-quality.yml`, and `code-quality-base-change.yml` after its base changed. They share a concurrency group with `cancel-in-progress`, so a rerun of one cancels the other when it is queued or running.

- **What happened.** On 2026-12-22 the base of #2069 changed to `main`. Its head 367999ee9 then had Code quality run 51143073043 and base-change run 51157959794. By 22:16Z each had reached attempt 4, and no attempt after the base change gave a passing or failing verdict on the code: they were cancelled in turns.
- **The hold saw one workflow.** A push to `main` listed only the head's `code-quality.yml` runs. It found 51143073043 ended and reran it at 21:01:34Z and 21:48:02Z, while 51157959794 was running.
- **The sweep saw one run.** The cancelled run opened the hold again and named itself. The sweep read only that named run, found it ended, and reran it at 21:07:19Z and 21:55:36Z, while the other one was running.

## Decision

1. **A hold reruns nothing beside a run that verifies the head.** When the head's newest Code quality run has ended, `holdOne` also reads the head's runs of both workflows. If one is queued or running, it asks for no rerun. It still opens the hold and names the Code quality run, with the outcome `sweep`.
2. **A failed read does not stop the hold.** When `holdOne` cannot read those runs, it treats the head as one with an active run: no rerun, and the hold opens with the outcome `sweep`. Otherwise one failed call would leave this head and every later one unheld, and their older passes would admit the merge. The next sweep reads the runs again before it reruns anything.
3. **A sweep reruns nothing beside one either.** Before it reruns the run a hold names, it makes the same read. If another run is queued or running, the head's outcome is `running` and the hold stays open.
4. **The active run settles the hold.** Its settle step completes every hold its tested base covers, or opens the newest one again naming itself. If it ends without doing either, as when it is cancelled while queued, the next sweep reruns the run the hold names.
5. **One head's failure does not stop the others.** `holdOne` tries its reads and the hold again after an HTTP 5xx or a network failure, three times in all. It asks for a rerun only once, because the sweep covers a refused one. When a call still fails, `hold` names the pull request and its head in an error line, gives it the outcome `error`, and goes on with the other heads, the base changes, and the sweep. The job then fails. That head is not held: it keeps its older check until the job runs again or a later push selects it. The list of open pull requests is tried again the same way.
6. **A spent budget stops the holds and names what it left.** No call is left for any head then, so `hold` names every affected head it did not hold and the job fails. Those heads keep their older check until the job runs again with budget.
7. **A title edit's run counts while it is active.** Its jobs are skipped within seconds, and a queued one cannot be told from a base change in the run list. Waiting for it costs at most one sweep.

## Consequences

- **A push to `main` no longer takes a verdict away.** One of the two runs goes on to its verdict. If its base lacks the newer `main`, it runs again after it ends, not before.
- **The cost follows the open holds.** A hold of an ended run and a sweep's rerun each read at most two more run lists. A head without an open hold costs nothing more.
- **A failed job can leave a head unheld.** Its older pass still admits the merge, as before this decision, but the job now fails with the head's name. The added reads and new tries count against the job's hourly budget (ADR-0718).
- **A short race remains.** A base change that starts between the read and the rerun request can still be cancelled, or cancel the rerun. The cancelled run opens the hold again, and the next sweep waits for the other one.
- **A failed Code quality job stays.** GitHub requires the check from every suite (ADR-0783). A head whose own Code quality job failed or was cancelled before this decision can stay blocked after its base-change run passes, and then needs a push or a rerun of that run.

## Verification

- `scripts/quality/test/ci-main-moved.test.mjs` replays #2069 with its two run ids. A push asks for no rerun while the base-change run is queued or running, opens the hold naming 51143073043, and reruns it once both ended. A sweep reruns neither workflow's named run while the other is queued or running, and reruns it once both ended.
- A push that affects two heads, with the read of decision 2 failing by HTTP 502 for one head, holds both heads and reruns the other one. Without decision 2 this test fails.
- With one head's run list, job list, or hold failing by HTTP 502 on every try, the other head is held and the failed one is named. When the call fails once, both are held, and each rerun is asked for once.
- With a budget that ends after each possible number of calls, every affected head is either held or named once the affected heads are known.
- The hold step's process exits with 1 when a head could not be read.
- Without the read in `holdOne`, the first test fails; without it in the sweep, the second does.
- Observed once on GitHub, on 2026-12-25, with probe pull request #2322 (head f3709f9c2). Its base changed to `main` right after push fdbf683b7, which touched a path it changes. The push's hold run 51691170074 found Code quality run 51677098604 ended and base-change run 51691179427 active. The hold opened with the outcome `sweep` and asked for no rerun, and the sweep in the same run left the head `running`. The base-change run passed on its first attempt, and the Code quality run was still at attempt 1 when it ended.
- Not shown on GitHub: the reverse case, where the Code quality run is active and the base-change run has ended, and a sweep that reruns the named run after a cancelled one. The tests cover both.
