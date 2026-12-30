# ADR-0860: Hold a shell statement Lervo does not model as a possible write, for the rules for editing

Status: `accepted`
Decision date: 2026-12-20
Amends: [ADR-0856](0856-bring-an-action-rule-only-at-the-acts-it-governs-and-at-the-hand-over-that-decides-them.md) (what a call Lervo does not classify selects), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#before-an-action)
Amended by: [ADR-0886](0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md) (a possible write holds nothing; the rules come for the files found written, and before the commit; the second stage), [ADR-0874](../0874-count-a-selected-source-as-read-when-a-call-showed-its-lines.md) (a possible write is a point where a path may have been written, and no unobserved read)
Related: [ADR-0729](../0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md), [ADR-0808](../0808-stop-reading-command-text-in-owner-rule-denials.md), [ADR-0823](../0823-fill-a-denied-calls-answer-with-the-rules-it-selects.md)

## Context

ADR-0856 left one gap open in its Consequences: a write through a program Lervo does not classify, such as `python3 -c`, `npx prettier --write`, or `git apply`, reaches delivery as a read with no paths, so no rule for editing reaches it before it runs. It named the fix as a general way to see what a shell call writes, not more programs classified one by one.

The gap was measured on Claude transcripts of agent worktrees from 2026-12-18T00:00Z to 2026-12-20T12:00Z. A shell call owns a written file when the file's modification time falls in that call's window (from its `tool_use` to its `tool_result`), no other call's window covers it, and the worktree's `HEAD` did not move in the window. 90 shell calls wrote 1,320 files that way. The installed classifier saw a write in 32 of the 90 calls before they ran, and named 18 of the 1,320 files.

## Decision

### A shell statement Lervo does not model is one possible write

The adapters split a shell command into statements as before (`packages/adapter-contract/src/shell-statement-calls.ts`). A statement that is not a `cd`, an action Lervo classifies, or a read of its operands becomes part of one write per command, marked `possible: true`. Its paths are the names its unexpanded words and here-document bodies carry, resolved against the working directory. A word with `$`, a backtick, `*`, `?`, or a leading `~` names nothing, because Lervo does not expand it. A possible write may write nothing, or files its words never name.

This is not a list of writing programs. Every statement Lervo does not model is treated the same way, so a new program needs no new case.

### It selects only the rules for editing

A possible write selects the rules whose actions include `edit`, with or without paths, and holds the call until the session holds them, as a write does (ADR-0729, ADR-0823). It does not select a path rule that names no action: that rule comes with the read of its paths, and a statement that may write nothing should not deny for every path it mentions. The rules for every action ride on it as on a read, as context, and never create a scope that denies once.

### It counts none of its paths as written

A possible write is not proof of a write. Its paths do not enter `writtenPaths`, and the turn's checked-write line names none of them; it still lists the rules the call selected and whether the session held each. The unchecked-write count still includes it when its line could not be checked. At `Stop`, the governance check of ADR-0852 keeps it as a point where any path may have been written, since its words do not bound what it wrote, so a rule read after it and before the proven edit is unknown, not read in time.

## Measured effect

Same window, same transcripts, the same classifier build with and without possible writes. The cost is classification plus the trigger's path resolution per shell call, warm, on 25,414 shell calls.

| Measure                                         | Before                        | After                                  |
| ----------------------------------------------- | ----------------------------- | -------------------------------------- |
| Calls that wrote files and were seen as a write | 32 of 90                      | 90 of 90                               |
| Written files a write named                     | 18 of 1,320                   | 144 of 1,320 (certain writes still 18) |
| Shell calls classified as a possible write      | 0 of 25,414                   | 17,756 of 25,414                       |
| Cost per shell call, p50 / p95 / p99 / max      | 0.040 / 0.346 / 1.24 / 280 ms | 0.165 / 1.57 / 3.95 / 412 ms           |
| Names per call, p95 / p99 / max                 | 4 / 6 / 67                    | 78 / 167 / 511                         |

The p95 stays far below the 200 ms target for the hook's cost per tool call. The maxima are single outliers in both runs.

Denials were simulated by replaying the same 26,561 tool calls in 446 context epochs against the 66 active rules of 2026-12-20, each rule delivered once per epoch.

| Design                                                          | Denials | Extra per epoch      |
| --------------------------------------------------------------- | ------- | -------------------- |
| No possible writes                                              | 1,002   | none                 |
| A possible write as a write: path rules and rules for editing   | 1,331   | 0.74                 |
| A possible write for the rules for editing only (this decision) | 1,028   | 0.058 (p95 1, max 1) |

The full write semantics would exceed ADR-0856's tolerance of at most 0.5 more denials per `session_start`; the decided one adds at most one denial to an epoch. The simulation leaves out read budgets, roles, and phases, and treats rules with no narrower scope as delivered at the start, so it gives 2.25 denials per epoch before the change where the store measured 1.37. It compares the designs; the installed product decides the criterion.

## Criteria and denominators

Measured from the installed build, on real turns, over a window that starts after install.

| Measure                     | Numerator                                                                            | Denominator                  | Baseline                                 | Target                  |
| --------------------------- | ------------------------------------------------------------------------------------ | ---------------------------- | ---------------------------------------- | ----------------------- |
| Denials, the cost           | denied tool calls                                                                    | `session_start` deliveries   | 1.37 (ADR-0856)                          | at most 0.5 more        |
| Writes held for their rules | shell calls that wrote files and were held for a rule for editing the session lacked | shell calls that wrote files | unknown: delivery records lack call kind | reported, no target yet |
| Hook cost                   | pre-tool hook time per tool call, p95                                                | tool calls                   | installed p95 before install             | 200 ms or less          |

Any figure the window cannot give is reported as unknown.

## Rejected alternatives

- **Classify more programs as writers.** `prettier --write`, `sed -i`, `git apply`, and every new tool would each need a case: a cage that grows with every observed program.
- **Treat a possible write as a write.** It brings path rules to every statement that mentions a path and adds 0.74 denials per epoch.
- **Observe writes only after the call.** A write seen after it ran cannot receive its rules first. It is the second stage below, not a replacement.

## Consequences

- A shell call that only reads through a program Lervo does not model, such as `git status`, can now be denied once per context epoch until the session holds the rules for editing. Measured: at most one extra denial per epoch.
- Names over-include: `pnpm` in `pnpm test` resolves to a path in the checkout. Only rules for editing are selected, so an over-included name costs at most a more specific rule for editing.
- 1,176 of the 1,320 files written in the window were not named by any word of their call: formatters, generators, and builds write files their command never names. The rules for editing with no paths still reach those calls; the rules for editing particular paths do not.
- For Codex, a redirection on a statement the adapter classifies as a read (`cat a > b`) is not seen as a write.
- A plain read whose program writes through its own expression stays a read: `find -delete`, `find -exec rm`, `awk '{print > "f"}'`, and `sed 'w f'`. Reading those expressions would mean parsing each program's language, the cage this decision rejects. In the window, 1 of 25,414 shell calls wrote this way, outside the repository. The second stage sees what such a call wrote. `sed` editing in place is no plain read, by any spelling: `-i`, BSD `-I`, `--in-place`, with a suffix, or as a prefix GNU accepts. `awk -i inplace`, gawk's in-place library, still reads as a plain read: how often agents run it is unknown, a scan of every transcript did not finish in 10 minutes, and the second stage sees its writes like any other.
- Second stage, a separate record: attribute the files a turn wrote at `Stop` from the checkout's state, so the turn judgment counts what was written, not what a command named.

## Verification

- `packages/adapter-contract/test/shell-statement-calls.test.ts`: statements become one possible write with their names; a `cd`, a classified action, and a read stay as before; an unexpanded word names nothing; `sed` editing in place by each spelling is a possible write, and `sed --quiet -n` a read.
- `apps/cli/test/terminal-knowledge-enforcement-state.test.ts`: a write's paths enter `writtenPaths` and a possible write's never do.
- `apps/cli/test/terminal-turn-reads.test.ts`: at `Stop`, a possible write that ran, with or without error, is an unobserved step and a point where any path may have been written, never a write of the paths it names, for a file, a directory, `.`, a glob, or no path.
- `apps/cli/test/turn-governance-verdict.test.ts`: a rule read after that point and before the proven edit is unknown, not read in time, whatever path the edit changes.
- `packages/adapter-claude/test/knowledge-reading.test.ts` and `packages/adapter-codex/test/knowledge-reading.test.ts`: each adapter returns the possible write for its shell tool.
- `packages/repository-knowledge/test/knowledge-delivery-selection.test.ts`: a possible write selects the rules for editing with and without paths and is denied until the session holds them; it does not select a path rule with no action; a rule for every action comes as context and leaves no denied scope.
- `apps/cli/test/terminal-knowledge-delivery.test.ts`: `python3 -c "open('apps/a.ts', 'w')"` is denied with the rule for editing and not the path rule, then runs.
- `apps/cli/test/terminal-turn-rules.test.ts`: the checked-write line of a possible write names the rules for editing it selected and no path.
