# ADR-0989: Empty the delivered set before a start reads anything else, and read a command inside a subshell

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0941](0941-keep-what-each-subagent-received-apart-from-its-session.md) (when a start keeps the emptied set), [ADR-0886](../call-acts/0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md) (which commands are read as a commit), [ADR-0936](../call-acts/0936-look-at-the-checkout-a-commit-runs-in.md) (a commit after a `cd` in a subshell is looked at in that directory), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#once-per-session)
Amended by: [ADR-1167](1167-keep-a-contexts-delivery-marks-until-it-is-emptied.md) (a delivery writes only what it changed, so it cannot put an old set back)
Related: [ADR-0908](../call-acts/0908-check-a-file-against-the-rules-held-when-it-was-written.md), [ADR-0928](../agent-memory/0928-try-holding-a-step-once-to-read-it-against-the-agents-lessons.md)

## Context

A commit is held until the session holds the rules of every changed file. On the installed day 2026-12-25 (UTC, builds 0.105.18 to 0.106.1), commits still went out without some of them:

| Project | Commits | Commit and rule pairs | Pairs whose rule was missing |
| ------- | ------- | --------------------- | ---------------------------- |
| `lervo` | 280     | 2,849                 | 29                           |
| `axli`  | 109     | 1,700                 | 32                           |

Two causes explain part of them.

**The emptied set was written last.** A compaction empties the session's delivered set, and the next calls bring the rules again. The start hook wrote that emptied set only at the end of its delivery, or in the handler of its failure. A hook process that ended before either, at its 15-second budget, wrote nothing. The set kept the rules the model had lost, so no later call brought them. Of the compactions in that day's transcripts, 7 of 603 in `lervo` and 20 of 885 in `axli` kept the old set. From 2026-12-23 on, the delivery records show 83 contexts that fell back to the set before their start: in 70 of them the start had recorded only what the launch carried, so it ended after its first record. 18 of the 29 pairs of `lervo` follow such a compaction.

**A commit inside a subshell was not read as one.** The words of its statement still began with the `(`, or with a reserved word such as `time` or `then`, where the reader looks for the command. `(time git commit -m x)` therefore counted as a possible write, which holds nothing. Two commits of `axli` went that way.

## Decision

### The emptied set is on disk before the store opens

A delivery that adjusts the state, as a compaction's does, writes the adjusted state as soon as it has read the old one: before it opens the knowledge store, reads a rule, or records anything. Every later step may then end the process and lose only that start's own delivery, which the next calls bring again.

At its end the delivery writes only a state that differs from what it wrote last. A delivery past its deadline has nothing new to keep, so it writes nothing, and cannot undo what a later hook of the session stored meanwhile. A first write that fails is tried again at the end or beside the failure, as before.

### A command is read after a subshell's parenthesis and a reserved word

The words of a command begin after `(`, `{`, `!`, `time`, `if`, `then`, `else`, `elif`, `do`, `while`, and `until`. Every reader of a statement's command shares this: the knowledge delivery, the work-record check, and the heavy-check shape. The directory of a `cd` in a subshell holds until that subshell's `)`, in one module that the delivery and the file claims share (`packages/adapter-contract/src/subshell-directories.ts`).

## Criteria and denominators

Counted from the installed build over one full UTC day after install, with the same scripts as the baseline. A compaction the records do not settle is unknown.

| Measure                                          | Baseline, 2026-12-25               | Target |
| ------------------------------------------------ | ---------------------------------- | ------ |
| Compactions that keep the old set                | `lervo` 7 of 603, `axli` 20 of 885 | 0      |
| Commits in a subshell or after `time` not read   | `axli` 2 of 109                    | 0      |
| Commit and rule pairs whose rule was not present | `lervo` 29, `axli` 32              | falls  |

## Rejected alternatives

- **Give the start hook a longer budget.** The state would still depend on the process reaching its last step.
- **Lock the state file for the length of a delivery.** A hook that ends while it holds the lock would stop the next one, and the loss seen here needs no second writer.
- **Match `git commit` anywhere in the command text.** A commit message, a here-document, or a `case` branch that names it would hold calls that commit nothing.

## Consequences

- A start that adjusts the state writes the file twice when it also delivers rules.
- A hook that read the state before the compaction and writes after it can still put the old set back, because no lock is held. How often is unknown: 13 of the 83 contexts had both of the start's records and fell back all the same.
- A start hook that ends before it reads the state still empties nothing. The steps before are small file reads. On the baseline day 6 compactions of `axli` have no record of a start at all, and which step those hooks ended in is unknown.
- Codex has no start after which its context is empty, so each prompt empties the set. That path still writes at its end: it first counts the turn's unchecked writes, which an earlier write could lose. The baseline records hold no Codex session, so nothing measured asks for a change.
- A commit made by a script that the same call wrote is still not read as a commit. Three commits of the baseline went that way.
- A `case` inside a subshell can still be misread.

## Verification

- `apps/cli/test/emptied-context-write.test.ts`: the emptied set is on disk when the store opens, a delivery past its deadline undoes no later state, and a later failure leaves it emptied.
- `apps/cli/test/terminal-knowledge-delivery.test.ts`: a store that cannot open and a state that cannot be written.
- `packages/adapter-contract/test/shell-statement-calls.test.ts`: commits in a subshell and after a reserved word, the directory of nested subshells, and the file after a `)`; `case` branches stay unread.
- `packages/adapter-contract/test/shell-work-moves.test.ts`, `apps/cli/test/heavy-check-shape.test.ts`: the two other readers.
