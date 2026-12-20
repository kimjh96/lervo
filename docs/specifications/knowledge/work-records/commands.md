# Work commands

Status: `planned`
As of: 2026-12-05

An agent changes [work records](../work-records.md) with `lervo work` ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). It says the rest in its message. Until the repository's event writer selects schema 22, a change is refused with `work_inactive`.

```text
lervo work list
lervo work assign --to <agent-id> --title <text> --done-when <text> [--parent <item-id>] [--after <item-id>]... [--reviews <item-id>] [--in <workspace-id>]
lervo work assign <item-id> --to <agent-id> [--in <workspace-id>]
lervo work done [<item-id>] [--commit <sha> [--branch <name>]] [--approve | --problem <reason>] [--rule-kept <rule-id>]... [--rule-violated <rule-id>]...
lervo work ask [<item-id>] [--to <agent-id|owner>] [--title <text>] [--done-when <text>]
lervo work return <item-id> [--commit <sha> [--branch <name>]]
lervo work drop <item-id> [--aside]
lervo work wait [<item-id>] --run [--within <duration>] -- <program> [<argument>...]
lervo work wait [<item-id>] --until <time>
lervo work wait [<item-id>] --landed <commit>
lervo work installed [<item-id>] --check <check-id> -- <lervo argument>...
```

Each also takes `--root <path>` and `--json`, before the `--` of `wait --run`; `installed` takes no `--json`, since the installed CLI's own output is on stdout.

**Refusals.** Every refused command exits with 1. With `--json`, stdout holds exactly one JSON object, `{"schemaVersion": 1, "status": "failed", "error": {"code": ..., "message": ...}}`, and stderr stays empty. Its `code` is stable, and a refusal from the records may add `itemId` and `involves`. A command line the action does not take is `work_usage`: an unknown option, an option without its value, a `--title` or `--done-when` that is not one line of 1 to 240 characters, or a malformed ID. Without `--json`, the message goes to stderr, followed by the usage for `work_usage`. Every refusal leaves through one writer, so a new one gets the same shape. Before this, `work_usage` printed plain text even with `--json`, and scripts that read stdout missed the refusal (pli_2c43deb9). `lervo workspace start` and `lervo workspace open` refuse their own command lines the same way, with `launch_intent_invalid`; as text, that message is followed by their usage.

**Notices.** With `--json`, stderr stays empty on success and on refusal alike. What a text caller is told on stderr goes into the answer instead (pli_b8a1cd3b):

- **The worktree warning.** In a linked worktree whose main checkout is not registered and keeps no Lervo store, a command warns that the worktree keeps its own evidence, which is deleted with it. A successful answer carries it in `warnings`, a list of lines. A refusal changed nothing, so it leaves the warning out.
- **A memory not kept.** When `done` makes a memory that cannot be written ([ADR-0701](../../../decisions/knowledge/store/0701-take-agent-memory-from-work-records-not-from-reading-turns.md)), the change still stands. The answer carries `"memory": {"kept": false, "reason": "<code>"}`; as text, stderr says `Lervo kept no agent memory of this change (<code>).`

Each field appears only when it has something to say.

- **Who acts.** The agent and the conversation of the provider session the command runs in, as its hosted launch record names them. `LERVO_AGENT_ID` must name the same agent. Anything else is refused with `agent_not_caller`. Launch records that do not read are refused with `launch_records_unreadable`.
- **The session that really ran it.** Each change's event carries the session of the nearest process above the command that Lervo launched, as terminal events name it. An environment can name another session of the same user; the event then shows which one ran. It refuses nothing. When no such process is found, the event names no session.
- **The turn.** Which record a turn is for comes from the ledger, by the session. Without `<item-id>`, `done` and `ask` mean that record.
- **`list`** shows only the caller's own: its move, what it waits for, what waits for the owner, and what it gave away. To the owner's delegate it also shows what else the owner holds and did not stop ([ADR-0765](../../../decisions/coordination/work-records/0765-let-the-owners-delegate-act-on-what-the-owner-holds.md)); when the project's agents do not read, it lists the rest and warns.
- **For the owner.** `done`, `return`, `drop`, and `assign <item-id>` on a record the owner holds read the project's agents to tell whether the caller is the owner's delegate. Agents that do not read are refused with `agent_registry_unreadable`, and nothing changes; a record the owner does not hold never reads them.
- **`assign`** gives new work, or hands over the record it names. `--to` is an active teammate (`work_worker_unknown`). `--in` is another conversation of the project on this host (`work_conversation_unknown`); without it, the caller's own. New work goes under `--parent`, or under the caller's record that `--reviews` or `--after` names; otherwise it is a record of its own ([where new work goes](../work-records.md)). The turn's record never decides it.
- **A verdict's rules.** `done --approve` and `done --problem` take `--rule-kept` and `--rule-violated`, naming the owner rules with a `review` point that the verdict judged; an approval names no violated rule. Each is recorded for the day's rule report once the verdict is written ([ADR-0785](../../../decisions/knowledge/store/0785-count-review-ci-and-work-record-results-in-the-daily-owner-rule-report.md)). Rules in force that cannot be read are refused with `work_rule_unreadable`, and a rule not in force with a `review` point with `work_rule_not_reviewed`; nothing changes.
- **`ask`** without `--to` asks the next one above the caller. `--to owner` by the record's worker makes a question record that the owner's answer closes, so work assigned `--after` it starts by itself ([reach](reach.md)); `--title` and `--done-when` name it and are taken only with `--to owner`.
- **`return`** answers a question, sends a result back, or takes up what waited for the owner.
- **`wait`** hands the record a wait that outlives the caller's session: a program Lervo runs apart from it, a time, or a commit the default branch is to hold ([waits](waits.md#a-wait-the-agent-hands-lervo), ADR-0730, ADR-0737). Without `<item-id>` it means the turn's record. It refuses `work_not_yours` before anything runs, `work_wait_not_started` when the program cannot start, and `work_wait_unsaved` when the wait cannot be written, which stops the program. Its answer, with `--json`, is `{"action": "wait", "wait": {"itemId", "on", "since", "until", "output", "commit"}}`, where `output` is the program's output file, or null otherwise, and `commit` is the full commit of `--landed`, or null otherwise. `--landed` refuses `work_commit_unknown` for a commit Git does not know, `work_commit_landed` for one the default branch holds already, and `work_default_branch_unknown` when neither `refs/heads/main` nor `refs/remotes/origin/main` answers for it. With `--for <item-id>` it adds a record the caller's record is not linked to to its `after` list (cause `waits_for`), so the record has the `record` wait until that record ends ([what a record waits for](observed-waits.md)). `--for` goes alone; it refuses `work_not_yours` and `work_circle`.
- **An owner question.** While a record waits for the owner's answer, the agent that asked runs `done`, `return`, and `drop` on it from any of its conversations, as the session that asked ([the asker takes its question back](reach.md#the-asker-takes-its-question-back)).

## Commits

The rules trust the commit they are given, so the commands check it first.

- **`done --commit` and `return --commit`** must name a commit of this repository (`work_commit_unknown`), and `--branch` a branch that holds it (`work_branch_without_commit`). An approval of a result that has a commit must name the commit.
- **`return`** reads the commit of the result it sends back. When the worker fixed something and its result names no commit, the one sending it back names the fix with `--commit`; that commit is read instead, also when the result names another. A named commit is the sender's fix, so it is read in the sender's worktree as well as in its author's below: a review made without `--reviews` has the reviewer as its worker, whose worktree holds none of the reviewee's fix, and that fix was dropped (pli_db455d08). A named commit that holds nothing new is refused with `work_commit_not_new` and the reason, never dropped (pli_5e9065ab); the sender commits the fix, or sends the result back without `--commit`. Without a new commit, a second send-back goes one step up. That holds also when rule 2 brought the record up to the sender because its worker's turns ended twice with nothing: those turns brought nothing new, and sending the record down again would repeat two empty turns a round without end, so the party above decides. A send-back that names the worker's new commit still reaches the worker (pli_d3efbea2). Nothing is above the owner, so a send-back made for the owner reaches the worker, even from a sender whose earlier send-back went up to the owner; a hand-over made for the owner reaches its new worker the same way. Before, such a move left the record with the owner and still reported a change (pli_bd3de1ae). Only the owner's delegate makes it: a sender whose own repeat sent the record up to the owner, and that is not the delegate, is refused with `work_with_owner` and nothing moves, so the repeat stays stopped at the owner (pli_99a0979b). A result counts as new only when its commit holds a file's content that its worker committed itself, in its own worktree, since it took the work, and that no earlier result holds. A review's result is sent back for a fix of the reviewed work, so its commit is read in the worktree of that work's worker, the reviewee, since the review was given (pli_32684804). Two rounds of a problem and its fix then stay between reviewer and reviewee. The earlier results are the commits of results given before and the commits named when a result was sent back. A commit an earlier result's commit already holds is not new. Neither is another's commit, an empty one, a merge Git made by itself, a new message, a change taken back, or one made again. A rebase keeps what was the worker's own. A merge the worker commits itself brings only the content it wrote there: a file whose merged content differs from each side, as `git diff-tree --cc` shows it, such as a resolved conflict. What Git merged on its own, and a side the worker kept whole, bring nothing. On 2026-12-06 a merge of `main` that resolved a conflict on #1312 was refused as not new, and the send-back went up instead of to the reviewer (pli_4b5dfd7e).
- **`ask` and handing over** count as tried again with something new only when the worker's own worktree committed such a content since the last try. The `HEAD` reflog says who made a commit. It keeps whole seconds, so one in the same second does not count.
- **Being new and being ground differ.** Work may end on a commit that was there before, such as one another agent made.
- **What Git cannot read** is not new.
- **A record that changed while Git was asked** is read again, five times at most, and is then refused with `work_changed`.

## Role checks

A `done` that wrote a change judges the checks of the worker's role ([ADR-0846](../../../decisions/coordination/work-records/0846-judge-the-worker-roles-checks-on-work-done.md)): for a result, the record's worker on the result's commit; for a verdict, the reviewed work's worker on the commit the verdict names, else the reviewed result's commit. Each check is `passed`, `failed`, or `unknown`, with a reason code and the evidence it was judged on.

- **`installed_app` is read from installed runs** ([ADR-0851](../../../decisions/coordination/work-records/0851-record-installed-cli-runs-as-evidence-for-work.md)). `lervo work installed [<item-id>] --check <check-id> -- <lervo argument>...` runs the installed release with those arguments and records the run for the work, or for the work a review reviews, under the check it names. The record keeps the check, the release tag, the revision it was built from, and how the run ended.
  - Nothing runs when the CLI has no matching install marker (`work_installed_unknown`), or when `--check` names no `installed_app` check of the worker's role (`work_installed_check_unknown`, naming the checks the role has). A role that does not read is `work_installed_role_unreadable`.
  - Each check reads only the runs recorded under its own ID. The latest of them whose revision holds the judged commit decides: `installed_run_passed` or `installed_run_failed`. No commit, no run for the check, and no run of a release holding the commit are `unknown`: `installed_run_no_commit`, `installed_run_unrecorded`, and `installed_run_before_commit`. The detail counts runs recorded for other checks.
  - Before, every `installed_app` check of a role took the verdict of the work's latest run, whatever it ran: a `--version` run passed a check about the ADE, and a later unrelated failure failed a passed check (Bora on #1886).
- **Every other category has no reader yet**, so `tests` and the rest are `role_check_unread`. Nothing here asks a forge ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)).
- **An agent the project does not know** is `role_check_agent_unknown`, and a role that does not read is `role_check_role_unreadable`.

The judgment follows the change as text and is `roleChecks` in the JSON answer, absent when nothing was judged. It is not written to the record, and a failed or unknown check does not refuse the move.

## What a turn is shown

A terminal turn of an agent's session is always told how much of its own work it has in that conversation, and nothing when it has none. The line is near the top of the context, so no cut leaves it out. The records follow while they fit, six of each at most, and work that waits for other work says so.

A turn the owner's message started is also told what waits for the owner that the agent may take up again. The records say so: the core wrote the owner's message and the session before it gave the message to the agent. No text is read for it.

The owner's delegate of [ADR-0765](../../../decisions/coordination/work-records/0765-let-the-owners-delegate-act-on-what-the-owner-holds.md) is also told what the owner holds and did not stop, with the three commands that act on it ([ADR-0768](../../../decisions/coordination/work-records/0768-call-the-owners-delegate-on-what-the-owner-holds.md)). The project's agents are read only while the owner holds such a record; a registry that does not read gives one line with `owner_delegate_unreadable`.

A session that is no agent's is told none. Records that cannot be read give one line with `work_unchecked`, never an empty list. A turn whose context could not be made says that no work is shown, and names `lervo work list`.
