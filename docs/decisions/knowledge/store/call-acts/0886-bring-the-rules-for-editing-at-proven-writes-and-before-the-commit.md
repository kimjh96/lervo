# ADR-0886: Bring the rules for editing at proven writes and before the commit

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0860](0860-hold-a-shell-statement-lervo-does-not-model-as-a-possible-write-for-the-rules-for-editing.md) (a possible write no longer holds a call, and its second stage), [ADR-0729](../0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md) (a write outside the checkout selects no rule), [ADR-0853](../0853-record-what-each-rule-delivery-carried-and-for-which-call.md) (rules held at `Stop` count), [ADR-0856](0856-bring-an-action-rule-only-at-the-acts-it-governs-and-at-the-hand-over-that-decides-them.md) (a later call brings the rules for editing), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#before-an-action)
Amended by: [ADR-0908](0908-check-a-file-against-the-rules-held-when-it-was-written.md) (a file is checked against the rules held when it was written), [ADR-0936](0936-look-at-the-checkout-a-commit-runs-in.md) (a commit is looked at in the checkout it runs in), [ADR-0941](../delivery-evidence/0941-keep-what-each-subagent-received-apart-from-its-session.md) (each subagent has its own record), [ADR-0989](../delivery-evidence/0989-empty-the-delivered-set-before-a-start-reads-anything-else.md) (a commit in a subshell or after a reserved word is read as one), [ADR-1056](1056-look-at-a-checkout-through-lervos-own-copy-of-its-index.md) (a look reads Lervo's own copy of the index), [ADR-1067](1067-hold-a-program-lervo-does-not-read-until-the-rules-for-written-files-are-whole.md) (a command that may commit is held for files earlier commands wrote; taken back by [ADR-1136](1136-let-a-program-lervo-does-not-read-run-while-rules-for-written-files-are-missing.md)), [ADR-1074](../agent-memory/1074-bring-a-lesson-on-its-own-files-and-a-folders-lesson-again-only-at-a-write.md) (the next call also looks at once when a held call left lessons due)
Related: [ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md), [ADR-0823](../0823-fill-a-denied-calls-answer-with-the-rules-it-selects.md)

## Context

ADR-0860 holds every shell statement Lervo does not model until the session has the rules for editing, because the statement may write. Lervo cannot tell a read such as `git log` or `gh pr view` from a write, so both are held.

One day of installed use shows the cost: 11 Claude sessions of the `lervo` project from 2026-12-21T10:15Z to 2026-12-22T10:15Z, 8,566 tool calls, builds 0.105.0 to 0.105.2. Of the 500 calls held for rules, 212 were held only as a possible write. Their transcripts show that 118 of the 212 only read, 13 wrote only Lervo records, and 81 are unknown. The 118 reads brought 778 whole rules to calls those rules do not govern.

Naming the programs that only read would release those calls, but the list would grow with every program an agent runs: the cage ADR-0860 rejected.

## Decision

### A possible write holds nothing

A shell statement Lervo does not model still reads as one possible write, but it selects no rule for editing. When it runs, the session's state keeps `unprovenWrites` with the time before it ran.

### What it wrote is read from the checkout

A later tool call looks at the checkout when the session has unproven writes, a rule for editing with no path is still to reach it, and at least 10 seconds passed since the first such command or the last failed look. The look asks Git for the changed and new files, never the ignored ones, and keeps those modified since that time, by the later of their write time and their change time, so an unpacked file that keeps an old write time counts. Files that a waiting merge brought unchanged are left out.

The look also names the files of every commit made in the checkout since that time, read from Git's log of where `HEAD` has been. A script that commits its own writes is seen this way, also after its branch is left. A pulled or merged-in commit is older and is left out, and a merge names only the files it resolved. A renamed file counts by both its names, in a commit and before it. A checkout that has commits but keeps no such log gives an unfinished look, never an empty one.

For the files found, the call brings the rules a write of them would, with a line that names the files and asks the agent to check them. It is context, never a denial: the write already ran, and the current call may have nothing to do with it. Rules that do not fit come with later calls.

### A commit looks first and is held

Every commit looks at the checkout, whatever ran before it. After the commit's own rules, it is held as a write of every changed file until the session holds their rules. So a rule for a file written through the shell arrives before the commit that takes it. When one command both may write and commits, nothing can look between the two, so its possible write is held as in ADR-0860. The files it wrote have no names before it runs, so their path rules cannot come first. The next call therefore looks at once, without the 10 seconds and whatever rules are awaited, and brings the rules for the files it committed.

### A redirection is a plain write

Output redirected to a named file (`cat a > b`) is a write of that file for every provider, whatever the command reads. A target only the shell knows (`> $OUT`) is a possible write. A plain write whose named paths are all outside the checkout selects nothing, because the project's rules for editing do not govern it.

### `Stop` counts what the turn wrote

This is ADR-0860's second stage. A `Stop` with unproven writes looks at the checkout once more and adds the files no tool call accounted for, committed ones included, to the turn's rule checks. A rule counts as held when the session holds it at `Stop`.

### An unfinished look is said, never passed

A look that fails is not one that found nothing. The writes stay unproven and the next look waits 10 seconds. A commit Lervo could not look at is held for every rule for editing and counts one unchecked write. A failed look at `Stop`, or a turn no `Stop` ended, counts one unchecked write too.

## Measured effect

The day's 8,566 calls were replayed through the real rule selection, with 29 scoped rules. Transcripts do not say what a shell command wrote, so the new design has two bounds: no look finds a file, or every look finds one. The replay of the old design held 521 calls where the installed build held 500.

| Measure                                 | Before (replayed) | After, no look finds a file | After, every look finds one |
| --------------------------------------- | ----------------- | --------------------------- | --------------------------- |
| Calls held                              | 521               | 390                         | 277                         |
| Denials, repeats included               | 576               | 471                         | 315                         |
| Denials at a possible write             | 237               | 0                           | 0                           |
| Whole rules carried at a possible write | 1,965             | 0                           | 0                           |
| Looks at the checkout                   | 0                 | 1,799                       | 476                         |
| Commits held twice or more, of 177      | 2                 | 36                          | 9                           |

The replay ran before the look also read commits. Looks forced by a command that may write and commits are not in it, so its count of looks is a lower bound.

The added hook time was measured in process on a checkout of 9,743 tracked files, 100 runs each, at a load average of 24.

| Call                   | p50     | p95      | max      |
| ---------------------- | ------- | -------- | -------- |
| No look                | 0.02 ms | 0.04 ms  | 0.25 ms  |
| A look at a later call | 78.7 ms | 125.9 ms | 172.1 ms |
| A look before a commit | 76.4 ms | 126.0 ms | 182.2 ms |

This is the added part, not the whole hook. The installed hook's p95 with this change is unknown until it is released.

## Criteria and denominators

Measured from the installed build over one full UTC day after install, from the records of ADR-0853. These criteria carry ADR-0852's for deliveries outside an act.

| Measure                             | Numerator                                                  | Denominator                            | Baseline             | Target         |
| ----------------------------------- | ---------------------------------------------------------- | -------------------------------------- | -------------------- | -------------- |
| Calls held only as a possible write | denied deliveries whose only call kind is `possible_write` | `session_start` deliveries             | 212 of 288 (0.74)    | 0              |
| Denials, the cost                   | denied tool calls                                          | `session_start` deliveries             | 500 of 288 (1.74)    | lower          |
| Rules that reached a written file   | writing turns whose rules were all held                    | writing turns, unchecked counted apart | unknown              | reported       |
| Hook cost                           | pre-tool hook time per tool call, p95                      | tool calls                             | installed p95 before | 200 ms or less |

From schema 31 every emptied context has a `session_start` record, so the second denominator grows; compare denied calls per tool call as well. A figure the window cannot give is reported as unknown.

### The installed day of 2026-12-24

The whole UTC day in the `lervo` project, measured by `pli_9bdb9380`. The day ran builds 0.105.11 to 0.105.17, one after the other.

| Measure                             | Before            | 2026-12-24                                                              | Target         | Result  |
| ----------------------------------- | ----------------- | ----------------------------------------------------------------------- | -------------- | ------- |
| Calls held only as a possible write | 212 of 288 (0.74) | 10 of 968 (0.01)                                                        | 0              | not met |
| Denials                             | 500 of 288 (1.74) | 1,086 of 968 (1.12)                                                     | lower          | met     |
| Rules that reached a written file   | unknown           | 103 of 308 all held, 90 with a rule missing, 115 with an unproven write | reported       | done    |
| Hook cost                           | see below         | p95 300–350 ms, 5,721 of 42,717 (13.4%) over 200 ms                     | 200 ms or less | not met |

- **The 10 calls.** In the transcripts, 9 run at the second of a command that also commits, which this decision holds on purpose: nothing could look between the write and the commit. The record names only that step's kind, so the measure counts them. No such command was found for the tenth, so its reason is unknown.
- **The denials.** From schema 31 every emptied context has a `session_start` record, so part of the fall per start is a larger denominator. The baseline has no count per recorded tool-call delivery to compare with; this day has 1,075 of 9,329.
- **The hook cost.** Every day since 2026-12-19 is in the [installed counts](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md#the-installed-day-of-2026-12-24).

## Rejected alternatives

- **List the programs that only read.** Each new program needs a case.
- **Look after every call.** It adds about 80 ms to each call, and a run of quick reads needs one look.
- **Deny the call that finds the files.** That call may be an unrelated read. The commit holds what matters.
- **Remember the commit `HEAD` was at.** It costs a Git read at every command that may write, and it misses a commit whose branch was left. The log of `HEAD` answers both without it.
- **Attribute a file to the exact command.** Commands run in parallel and in the background, so the time of a write does not name its command.

## Consequences

- The first shell write of a context can run before the rules for editing arrive. ADR-0860 rejected this order. It is accepted now because holding reads was the larger cost, a file tool's write is still held, and the commit is still held.
- Once the session holds the rules for editing that name no path, later calls do not look. Path rules for a file written through the shell then come at the commit. For a script that commits by itself they do not come; `Stop` counts them as missing.
- When one command writes a file and commits it, the rules for its path come after that commit, with the next call.
- The next call takes that look once. If the command still runs then, the rules for a file it writes later do not come, and nothing records the miss. One day's calls (2026-12-23T13:00Z to 2026-12-24T13:00Z, `lervo` and `axli`) show no such case, so the look is not repeated:
  - In the foreground, 229 commit commands had a later call requested before their result. The hook answered that call after the result in 200; the time is unknown in 29.
  - In the background, `axli` ran 44 commit commands and `lervo` none. The next call came before the end in 20, and the end was not seen in 23. Read by their text, all 44 wrote only commit messages and logs, no file a commit takes. What a Git hook or a called program wrote is not known.
- A rebase or an amend makes its commits anew, so their files count as written since.
- A commit considers every changed file, not only the staged ones, so it can bring a rule for a file it does not take.
- A commit that lacks both its own rules and rules for its files is held more than once.
- Not seen: ignored files, and a write that lands after the look and before the commit's own run. A deletion is seen only at a commit or once committed.
- Not seen either: a commit whose committer date is set before the first unproven write, because the log is read by that date, and a commit `HEAD` never was at, such as one made with `git commit-tree` and put on another branch with `git update-ref`. No record names their files.
- Lervo looked only at the session's own checkout. [ADR-0936](0936-look-at-the-checkout-a-commit-runs-in.md) looks at another checkout of the project when a commit runs there.
- A file another process wrote in the same checkout counts as the session's. A look by a hook that runs beside a command's own can still end `unprovenWrites` before that command has written ([ADR-1167](../delivery-evidence/1167-keep-a-contexts-delivery-marks-until-it-is-emptied.md)); the commit still looks.
- A read that writes through its own expression (`awk '{print > "f"}'`, `find -delete`) sets no unproven write. The commit sees its files.
- A rule counted held at `Stop` may have arrived after the write. The record cannot tell for a file written through the shell.

## Verification

- `packages/adapter-contract/test/shell-statement-calls.test.ts`: redirections are writes of their files; a target only the shell knows is a possible write; a descriptor, a device, and an input are neither.
- `packages/repository-knowledge/test/knowledge-delivery-selection.test.ts`: files already written bring the rules a write would, as context, and never deny.
- `apps/cli/test/checkout-changed-files.test.ts`: changed, new, and deleted files are named, ignored ones are not; a waiting merge's own files are left out; a file that kept an old write time counts; committed files are named, a renamed one by both names and those of a commit without a parent too; older commits `HEAD` moved to are not; a checkout Git cannot read, or without a log of `HEAD`, is null.
- `apps/cli/test/terminal-shell-writes.test.ts`: a possible write holds nothing; the interval; the commit's steps; the look right after a command that may write and commits; a failed look.
- `apps/cli/test/terminal-knowledge-delivery.test.ts`: `python3 build.py` runs at once and the commit of what it wrote is held until the rules arrive; output kept outside the checkout holds nothing; a file one command wrote and committed brings its path rule with the next call.
- `apps/cli/test/terminal-turn-rules-stop.test.ts`: `Stop` counts a file no tool call accounted for, committed or not, and an unreadable checkout as one unchecked write.
