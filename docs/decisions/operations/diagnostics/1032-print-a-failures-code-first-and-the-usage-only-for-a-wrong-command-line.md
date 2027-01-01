# ADR-1032: Print a failure's code first and the usage only for a wrong command line

Status: `accepted`
Decision date: 2026-12-27
Amends: the text output chosen in [PR #1721](https://github.com/kimjh96/lervo/pull/1721), which printed a failure without a code as its message alone

## Context

On the installed 0.106.6, `lervo workspace cleanup` met a held lock (`coordination_busy`). It printed the sentence and then the command's whole usage text, and never the code. The usage answers a mistyped command. Here the command line was right, so the usage pushed the reason out of sight and named no next step.

The cause was in the commands: more than 50 of them caught every error in one place and wrote `<message>\n<usage>` themselves. A shared output, `writeCommandError`, already printed the code first, but only some commands used it. Others put the code in brackets after the words, or withheld the message.

## Decision

- Every command's caught failure is written by `writeCommandError` in `apps/cli/src/command-error-output.ts`. Text is `<code>: <what the command was doing><message>` on stderr. JSON is the same envelope as before on stdout.
- The usage follows only a wrong command line: a `CommandUsageError`, or an error Node's `parseArgs` throws. No other failure prints it. A command checks its arguments before it reads any state, and throws `CommandUsageError` where it checks them, so an incomplete line gets its usage even outside a Lervo repository. A command whose usage comes from the message catalog passes a function, which is asked only then ([ADR-1027](../../foundation/1027-keep-the-core-and-cli-wording-in-one-message-catalog.md)). What the line names (a repository, a work item, a run) is looked up afterwards, and its absence is a state failure.
- A line that may leave its argument out is a right one: bare `lervo trace` means the last run, `lervo agent memory show` the caller's own memory, and `lervo work done`, `ask` and `wait` the turn's own work. When that is missing, the failure prints its code without the usage.
- A failure always has a code. One that carries none is named by the command's own code (`trace_failed`, `doctor_failed`) or, without one, `command_failed`. PR #1721 printed such a failure without a code. The owner's rule that every failure shows a fixed code replaces that choice, and JSON already said `command_failed`.
- State failures that had only a sentence got their own code, such as `workspace_record_absent`. `lervo knowledge freshness` moved its code from brackets to the front.
- `lervo research verify` prints `research_verification_failed` and one fixed sentence for every failure of the artifact itself. It never repeats what the artifact holds. Only a wrong command line explains itself there.
- `lervo knowledge convergence` keeps a failure's own message out, because it may name a private path or hold a provider's words. `status`, `inspect`, `owner`, `doctor`, and `provider-probe` print the code and one fixed sentence that says what Lervo could not do. They used to print the code alone, which told nobody what had failed.
- A failure line a command writes itself, because it stands beside an answer or carries a time stamp, starts with its fixed code too. Examples are a query run that could not be recorded, a memory that was not kept, a split that waits, a command that gets no check slot, and a knowledge worker that does not start.
- `lervo organization`, and `lervo plan` in a folder that is not a Lervo repository, used to let a failure escape the command. They now write it like the others.

## Consequences

- A script that matched a whole failure line in text must allow the code before it. JSON callers of the commands that already gave the envelope see no change, except that a state failure may now have a specific code where it had `command_failed`, and a wrong line has the code for its arguments where it had `command_failed` or the code of the missing repository or caller.
- Three commands keep their own JSON shape on stderr with `--json`: `lervo project`, `lervo run` and `lervo deliberate`. Agent memory records and `lervo knowledge proposal` keep theirs too, with the code the text names.
- `command_failed` still says little. A command that shows it needs a code of its own.
- Long-running residents, hooks and the knowledge gate write status lines, not a command's failure, and are outside this decision.

## Verification

`apps/cli/test/command-error-output.test.ts` checks the order, the fallback codes and when the usage appears, and reads the command sources for a message and usage written by hand. `apps/cli/test/command-usage-lines.test.ts` runs 113 wrong command lines and expects the code and then the usage, runs 12 more that hold one fault each and expects the sentence for that fault, runs 13 right ones that fail on state and expects no usage, and compares the code of 3 more in text and for a JSON caller. `apps/cli/test/work-move-arguments.test.ts` checks what each move of `lervo work` needs of its own line. `apps/cli/test/direct-failure-codes.test.ts` makes failures written outside `writeCommandError` and compares each whole line; the check slot, worker, query and managed run lines are compared in their own test files. The installed result is recorded with the work item after a release carries this change.
