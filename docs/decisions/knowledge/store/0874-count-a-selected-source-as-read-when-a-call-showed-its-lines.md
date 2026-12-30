# ADR-0874: Count a selected source as read when a call showed its lines

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0852](0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (section 5: what counts as a read, and when a miss is unknown), [ADR-0552](../../execution/grounding/0552-check-changes-against-the-canon-that-names-them.md) (what a miss is), [ADR-0860](call-acts/0860-hold-a-shell-statement-lervo-does-not-model-as-a-possible-write-for-the-rules-for-editing.md) (a possible write is no unobserved read)
Amended by: [ADR-1039](delivery-evidence/1039-leave-a-source-shown-only-in-cut-lines-possibly-read.md) (a result line that cuts a source line short), [ADR-1132](../../execution/grounding/1132-judge-a-turn-by-the-documents-that-name-the-file-it-changed.md) (the part that names a changed file counts for that file)
Related: [context reference and turn evidence](../../../specifications/execution/events-and-privacy/terminal-observations/context-reference-and-turn-evidence.md), pli_da5eda50b600fec9dfe25bf0

## Context

ADR-0852 section 5 counts a selected source as `loaded` only when a provider file tool, such as Claude Code's `Read`, showed its text. A governing source that no file tool showed before the edit is `missed`, or `unknown` when a call with unobserved reads, such as a shell command, came before that edit.

`AGENTS.md` asks every agent to run `lervo knowledge query` before it changes repository bytes. That query is a shell command. So every turn that follows the rule has an unobserved call before its first edit, and its governing sources can only be `unknown`. On this Mac, `turn-governance.json` held 13 turns judged by the ADR-0852 check on 2026-12-22; all 7 with a governing source had `missedCount: null`. Juno's installed-day report (pli_c6591d0a, 271 turns from 2026-12-21T03:30Z) counted 155 selected sources, 0 read with a file tool, and all 7 turns that needed canon as unknown. Agents read canon with `sed -n` and `cat`, which ADR-0852 does not count.

The check therefore answers `unknown` for the turns it exists to judge.

## Decision

A selected source counts as read at a call when the output that call returned to the model shows a run of the source's lines. The call's words are never parsed. Only the returned text is compared, so no list of reading programs exists and none grows.

- **Counted lines.** A line counts when it is at least 20 characters long after trimming. Shorter lines and blank lines are skipped in both the source and the output.
- **Match.** An output line matches a source line when it ends with that line, so a `cat -n`, `grep -n`, or diff prefix keeps the match.
- **Run.** A source is shown when one output holds 3 of its counted lines one after another, or all of them when it has fewer. An output line that matches no source line, such as a prefixed blank line, leaves a run as it is. A line of the source that does not continue the run ends it. A source's run starts at its own first counted line.
- **Copied passages.** Documents share passages: status and date lines, and lists of related documents. A passage of the source inside other text may be that text's own copy, or the source itself printed after a file name, a byte count, or a first line cut short. The output alone cannot tell the two apart. So a run shows the source only where it begins as the source's text: at the source's first counted line, at the output's first counted line, or right after a counted line of the source's own shown run. A run that begins after any other counted line and reaches the same length leaves the source `possibly shown` at that call: neither read nor unread. A source both shown and possibly shown by one output is shown.
- **Unjudged.** A source that cannot be read, or that has no counted line, cannot be compared. It is listed as `unjudged`. Unless a file tool read it in time, it is `unknown`, never `missed`.
- **Possibly shown.** A source possibly shown before the edit, and not shown before the first point where its path may have been written, is `unknown`, never `missed`. It is not `loaded` and not in `readCount`. A source possibly shown only after the edit is still `missed`.
- **Order.** A call's shown read comes after that call's own writes, since its output came after it ran.
- **Results.** An output marked as an error still counts if it was shown. A call that did not run, refused by a hook, the user, or a permission rule, shows nothing.
- **Scope.** Only the turn's own calls count. A read in an earlier turn of the same session is not counted. A subagent's reads count only as far as its result shows the lines.

The `unobserved` step is removed. A governing source is `missed` when no call showed it before the first point where its path may have been written. A read between that point and the edit stays `unknown`, as ADR-0860 decided. `loaded` with origin `agent_read` and its `readCount` count the same reads.

The comparison is the same for every provider whose adapter returns each call's output; Claude Code and Codex both do. `injected` and `used` per turn are not part of this decision.

## Rejected alternatives

- **Parse shell commands for the files they read.** That is a cage: `sed`, `cat`, `head`, `awk`, pipes, and scripts each need a case, and the list never ends.
- **Count any output that names the source's path.** A name shows the path was mentioned, not that the text was read. It stays `referenced`.
- **Require a longer run.** Over the 2,041 repository documents, the longest passage a document shares with another is 3 counted lines for 58 documents and 4 to 8 for 34 more. A run long enough to exclude them would also exclude every short excerpt.
- **Compare the output with every repository document.** A source would count only when no other document holds the same run. The `Stop` hook would then read every document on every turn, a cost that grows with the repository. Lervo's prepared indexes store concepts, not bodies, so they cannot answer it.
- **Count a single matching line.** One line is what a search hit shows. A run of 3 is text the model read in order.
- **Keep `unknown` after any shell call.** That leaves every rule-following turn unjudged, the failure this record fixes.

## Consequences

- Turns that read canon through a shell command and then edit are judged `missed` or not missed, instead of `unknown`.
- A source shown by a search that prints 3 or more consecutive counted lines, such as `grep -A3`, counts as read. Those lines were shown to the model.
- A short source with no 20-character line can only be proven read by a file tool.
- An excerpt from the middle of a source that a call prints after other lines, such as `echo` of the file name before `sed -n`, `wc -c` before the text, a first line cut by `cut -c`, or a diff hunk, is possibly shown, not read. A turn whose only read of a governing source looks like that is `unknown`, not `missed`; the agent did not miss what it may have read.
- Printing one document makes another selected document that shares its passage possibly shown, not read. Over the 2,041 repository documents, printing one whole document counts another as read for 2 documents (2 pairs), down from 78 (192 pairs) without the copied-passage rule: an output that is only a shared passage, printed first, still counts the source it matches. In both, `retained-event-contracts.md` holds all 6 counted lines of `terminal-coverage.md`.
- The `Stop` hook reads each selected source once per turn and compares every call's output. On 1,741 turns from 13 Claude Code transcripts of this repository's workspaces, modified from 2026-12-20 (892 MB), with 12 selected sources, the turn's step reading took p50 1.5 ms and p95 12.5 ms before, and p50 2.5 ms and p95 29.4 ms after (the largest 220 ms), measured in one run.
- In the same turns, counting every run as a read gave 59 reads of the 12 sources. With the copied-passage rule, 24 are reads and the other 35 are possibly shown; none of the 59 became unread. Most of the 35 were read with a command that printed something first, such as the file name or its size, so a turn whose only read of a governing source looked like that is `unknown`. 23 turns gained a read of one of the 12 sources over ADR-0852.

## Verification

- **Tests.** `terminal-turn-shown-text.test.ts` covers the counted line, the match, the run, the source's own first line, copied passages, and unjudged sources. `terminal-turn-reads.test.ts` covers a failed `cat -n`, the order after a call's writes, unjudged sources, and a Codex `exec_command`. `terminal-turn-reads.test.ts` also covers a possibly shown source, kept out of `loaded`. `turn-governance-verdict.test.ts` covers a miss after other calls, an unjudged source, and a source possibly shown before or after the edit. Each of 26 mutations of the rule, 7 of them in the copied-passage rule and 7 in possibly shown sources, fails at least one test.
- **Installed day.** On the first full UTC day after a release that carries this record, count the turns with a governing source and their `missedCount`. Turns with `null` should be the exception, each with its reason. Report the denominator, and report what was not measured as unknown.
