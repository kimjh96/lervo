# ADR-0886: Bring the rules for editing at proven writes and before the commit

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0860](0860-hold-a-shell-statement-lervo-does-not-model-as-a-possible-write-for-the-rules-for-editing.md) (a possible write no longer holds a call, and its second stage), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#before-an-action)
Related: [ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md), [ADR-0853](../0853-record-what-each-rule-delivery-carried-and-for-which-call.md), [ADR-0856](0856-bring-an-action-rule-only-at-the-acts-it-governs-and-at-the-hand-over-that-decides-them.md), [ADR-0823](../0823-fill-a-denied-calls-answer-with-the-rules-it-selects.md)

## Context

ADR-0860 holds every shell statement Lervo does not model until the session has the rules for editing, because the statement may write. Lervo cannot tell a read such as `git log` or `gh pr view` from a write, so both are held.

One day of installed use shows the cost: 11 Claude sessions of the `lervo` project from 2026-12-21T10:15Z to 2026-12-22T10:15Z, 8,566 tool calls, builds 0.105.0 to 0.105.2. Of the 500 calls held for rules, 212 were held only as a possible write. Their transcripts show that 118 of the 212 only read, 13 wrote only Lervo records, and 81 are unknown. The 118 reads brought 778 whole rules to calls those rules do not govern.

Naming the programs that only read would release those calls, but the list would grow with every program an agent runs: the cage ADR-0860 rejected.

## Decision

### A possible write holds nothing

A shell statement Lervo does not model still reads as one possible write, but it selects no rule for editing. When it runs, the session's state keeps `unprovenWrites` with the time before it ran.

### What it wrote is read from the checkout

A later tool call looks at the checkout when the session has unproven writes, a rule for editing with no path is still to reach it, and at least 10 seconds passed since the first such command or the last failed look. The look asks Git for the changed and new files, never the ignored ones, and keeps those modified since that time. Files that a waiting merge brought unchanged are left out.

For the files found, the call brings the rules a write of them would, with a line that names the files and asks the agent to check them. It is context, never a denial: the write already ran, and the current call may have nothing to do with it. Rules that do not fit come with later calls.

### A commit looks first and is held

Every commit looks at the checkout, whatever ran before it. After the commit's own rules, it is held as a write of every changed file until the session holds their rules. So a rule for a file written through the shell arrives before the commit that takes it. When one command both may write and commits, nothing can look between the two, so its possible write is held as in ADR-0860.

### A redirection is a plain write

Output redirected to a named file (`cat a > b`) is a write of that file for every provider, whatever the command reads. A target only the shell knows (`> $OUT`) is a possible write. A plain write whose named paths are all outside the checkout selects nothing, because the project's rules for editing do not govern it.

### `Stop` counts what the turn wrote

This is ADR-0860's second stage. A `Stop` with unproven writes looks at the checkout once more and adds the files no tool call accounted for to the turn's rule checks. A rule counts as held when the session holds it at `Stop`.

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

The added hook time was measured in process on a checkout of 9,732 tracked files, 100 runs each, at a load average of 40.

| Call                   | p50     | p95     | max      |
| ---------------------- | ------- | ------- | -------- |
| No look                | 0.00 ms | 0.01 ms | 0.81 ms  |
| A look at a later call | 70.4 ms | 99.5 ms | 176.7 ms |
| A look before a commit | 69.3 ms | 86.2 ms | 148.1 ms |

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

## Rejected alternatives

- **List the programs that only read.** Each new program needs a case.
- **Look after every call.** It adds about 70 ms to each call, and a run of quick reads needs one look.
- **Deny the call that finds the files.** That call may be an unrelated read. The commit holds what matters.
- **Attribute a file to the exact command.** Commands run in parallel and in the background, so the time of a write does not name its command.

## Consequences

- The first shell write of a context can run before the rules for editing arrive. ADR-0860 rejected this order. It is accepted now because holding reads was the larger cost, a file tool's write is still held, and the commit is still held.
- Once the session holds the rules for editing that name no path, later calls do not look. Path rules for a file written through the shell then come at the commit.
- A commit considers every changed file, not only the staged ones, so it can bring a rule for a file it does not take.
- A commit that lacks both its own rules and rules for its files is held more than once.
- Not seen: ignored files, a script that commits by itself, and a write that lands after the look and before the commit's own run. A deletion is seen only at a commit.
- A file another process wrote in the same checkout counts as the session's. Parallel hooks of one session can lose `unprovenWrites`; the commit still looks.
- A read that writes through its own expression (`awk '{print > "f"}'`, `find -delete`) sets no unproven write. The commit sees its files.
- A rule counted held at `Stop` may have arrived after the write. The record cannot tell for a file written through the shell.

## Verification

- `packages/adapter-contract/test/shell-statement-calls.test.ts`: redirections are writes of their files; a target only the shell knows is a possible write; a descriptor, a device, and an input are neither.
- `packages/repository-knowledge/test/knowledge-delivery-selection.test.ts`: files already written bring the rules a write would, as context, and never deny.
- `apps/cli/test/checkout-changed-files.test.ts`: changed, new, and deleted files are named, ignored ones are not; a waiting merge's own files are left out; a checkout Git cannot read is null.
- `apps/cli/test/terminal-shell-writes.test.ts`: a possible write holds nothing; the interval; the commit's steps; a failed look.
- `apps/cli/test/terminal-knowledge-delivery.test.ts`: `python3 build.py` runs at once and the commit of what it wrote is held until the rules arrive; output kept outside the checkout holds nothing.
- `apps/cli/test/terminal-turn-rules-stop.test.ts`: `Stop` counts a file no tool call accounted for, and an unreadable checkout as one unchecked write.
