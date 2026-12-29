# ADR-0921: Show what a failed verification command printed

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0562](../../../foundation/0562-one-relation-web-one-context-assembler-and-a-stop-ledger.md) (section 3: a verification stop names its command, and now also what it printed), [ADR-0535](../../../execution/applications/0535-project-core-health-with-actor-owned-attention.md) (the order of the health section and what its private projection may hold)
Amended by: [ADR-1113](1113-tell-a-path-made-of-words-from-a-secret-and-mark-what-is-withheld.md) (which long runs are redacted)
Related: [status and inspection](../../../../specs/background-knowledge-convergence/runtime/events-and-status/status-and-inspection.md), [repository health](../../../../specifications/execution/operating-attention/repository-health.md), `pli_c8fa43b7`

## Context

Knowledge convergence of the `shiflo` repository has been stopped since at least 2026-12-19. Its status on CLI 0.105.10 names the failed command, `prepare-isolated-dependencies`, with exit 1 after 59 ms, and says to fix it. It does not say what is wrong.

The command had said it. The stored result of 2026-12-23T14:25:27Z holds `Error: Bun 1.3.3 is unavailable for isolated verification.` on standard error. The repository's own script accepts only Bun 1.3.3, and the Mac has 1.3.14. The checkout keeps 48 failed verification results, and reading them needed a script that searches the artifact store.

ADR-0562 names the command so that a stop can be cleared. The specification also said that status never shows command output. For a command that ran and failed, its output is the cause.

## Decision

- **Status carries the end of what the command printed.** `verificationFailure.output` has `stderr` and `stdout`, each at most 160 bytes. An empty string means the command printed nothing there. `null` means Lervo could not read the artifact. The two are never merged.
- **One rule picks the text.** Programs indent the detail of a message, such as stack frames, below the message. The excerpt keeps the last whole unindented lines that fit, or indented ones when there are no others. Room that is left goes to the detail below the last message, from its start, so a list of files is named and an earlier message is never displaced. It knows no tool and no error format.
- **Both streams are shown.** Some tools report errors on standard output and only warnings on standard error, so choosing one could hide the cause.
- **The text is redacted by the existing diagnostic rule** (`redactDiagnosticText`) and loses terminal codes. It stays in owner-local status and the private health projection. Public events still carry only codes and hashes.
- **The health section shows it on lines of its own, right below the stop.** The section keeps its bound of 520 bytes and drops whole lines from its end. An excerpt alone is shortened instead: it keeps its start in the room left and ends with `…`. It is dropped and counted only when less than 80 bytes are left for its line. It can never remove the stop line.
- **A stop that carries such output comes before Lervo debt.** Someone has to fix the command, while debt needs no owner action, and before this it took the room the cause needs. Every other stop stays below the debt line. A line that no longer fits is counted in the `omitted` line as before.

No event, state or reason code is added. When a command is retried does not change.

### Alternatives

- **Match known error formats.** Each new tool would need another pattern.
- **Put the text inside the recovery sentence.** The stop line would grow past the bound in some repositories and disappear with the command it names.
- **Name only the artifact's hash.** Reading it still needs a tool, and an agent would have to know to look.

## Consequences

- An agent whose prompt carries the stop also reads what the command printed, in at most two more lines. When the stop line is long, it reads only the start of it, and the second stream is the first to go.
- With such a stop, the debt line is more often left out of the prompt. `lervo application attention --json` still lists it.
- The excerpt can name an absolute path of this Mac. It also puts text from the repository's own command in front of an agent, labelled as that command's output.
- The rule can miss the cause when a tool prints it indented above an unindented summary, far above the end, or after the point where the excerpt is cut. The whole output stays in the artifact store.
- The diagnostic rule redacts a long unbroken run that is not made of words. Until [ADR-1113](1113-tell-a-path-made-of-words-from-a-secret-and-mark-what-is-withheld.md) that took in every path of 40 or more characters, which showed as `[redacted:opaque]`.
- This does not clear the stop of `shiflo`. Its script needs Bun 1.3.3 or a change, and that is the repository owner's choice.

## Verification

- `packages/repository-knowledge-runtime/test/verification-output-excerpt.test.ts`: the output of the stopped repository gives its error sentence; a list below the last message is named; the byte bound, redaction, silence, and a stream longer than what is read.
- `packages/repository-knowledge-runtime/test/verification-failure-status.test.ts`: each stream is read from its artifact, and a missing or altered artifact is `null`.
- `apps/cli/test/repository-health-failure-output.test.ts`: with the stop and debt `shiflo` had, the error is shown inside 520 bytes; a 158-byte excerpt is shortened beside the stop and the debt; one without useful room leaves the stop line and is counted.

## Rollout

1. The excerpt, the health lines, the tests and this record land in one pull request.
2. The change reaches the Mac with the next CLI release.
3. After the install, the health section of `shiflo` is read and recorded in `pli_c8fa43b7`.
