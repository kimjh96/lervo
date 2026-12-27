# ADR-1032: Print a failure's code first and the usage only for a wrong command line

Status: `accepted`
Decision date: 2026-12-27
Amends: the text output chosen in [PR #1721](https://github.com/kimjh96/lervo/pull/1721), which printed a failure without a code as its message alone

## Context

On the installed 0.106.6, `lervo workspace cleanup` met a held lock (`coordination_busy`). It printed the sentence and then the command's whole usage text, and never the code. The usage answers a mistyped command. Here the command line was right, so the usage pushed the reason out of sight and named no next step.

The cause was in the commands: more than 50 of them caught every error in one place and wrote `<message>\n<usage>` themselves. A shared output, `writeCommandError`, already printed the code first, but only some commands used it. Others put the code in brackets after the words, or withheld the message.

## Decision

- Every command's caught failure is written by `writeCommandError` in `apps/cli/src/command-error-output.ts`. Text is `<code>: <what the command was doing><message>` on stderr. JSON is the same envelope as before on stdout.
- The usage follows only a wrong command line: a `CommandUsageError`, or an error Node's `parseArgs` throws. No other failure prints it.
- A failure always has a code. One that carries none is named by the command's own code (`trace_failed`, `doctor_failed`) or, without one, `command_failed`. PR #1721 printed such a failure without a code. The owner's rule that every failure shows a fixed code replaces that choice, and JSON already said `command_failed`.
- State failures that had only a sentence got their own code, such as `workspace_record_absent`.

## Consequences

- A script that matched a whole failure line in text must allow the code before it. JSON callers of the commands that already gave the envelope see no change, except that a state failure may now have a specific code where it had `command_failed`.
- Three commands keep their own JSON shape on stderr with `--json`: `lervo project`, `lervo run` and `lervo deliberate`. Agent memory records keep theirs too.
- `command_failed` still says little. A command that shows it needs a code of its own.
- Long-running residents, hooks and the knowledge gate write status lines, not a command's failure, and are outside this decision.

## Verification

`apps/cli/test/command-error-output.test.ts` checks the order, the fallback codes and when the usage appears, and reads the command sources for a message and usage written by hand. The installed result is recorded with the work item after a release carries this change.
