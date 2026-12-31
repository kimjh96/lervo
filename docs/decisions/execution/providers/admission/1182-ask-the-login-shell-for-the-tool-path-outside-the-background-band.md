# ADR-1182: Ask the login shell for the tool PATH outside the background band

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0762](0762-ask-the-owners-interactive-login-shell-for-the-tool-path.md) (which band the shells run in, and what a missing answer of the interactive one shows)
Related: [ADR-1151](../../../knowledge/maintenance/cycle-observation/1151-judge-a-suite-that-failed-in-the-background-band-once-more-outside-it.md) (the one place that knows how a program leaves the band), [ADR-1009](1009-use-a-detection-longer-while-it-gives-a-cli.md) (how often the shell is asked), `pli_4c37d7ee`

## Context

On 2026-12-31 the `flemo` repository's suite `gate` ended three times, at 07:57Z, 09:44Z, and 12:44Z, with exit code `-2` after 69 to 102 ms. Its command is `bunx`, and it could not start: only the owner's `~/.zshrc` names `~/.bun/bin`. In the same resident, at 07:46Z, the command had started. A fourth such failure in a row ends the retries until a source or Lervo changes, so 27 reviewed documents waited for a reason that was not theirs.

ADR-0762 asks the interactive login shell for the `PATH` within 5 seconds and falls back to the plain login shell, whose `PATH` lacks that directory. launchd runs the resident as `Background`, and the shell inherits that band. The same lookup, six times each in turn, in a throwaway `Background` job on the owner's Mac at a load of 33 to 39 on 10 cores:

| Start of the shell         | Within 5 s | Seconds                            |
| -------------------------- | ---------- | ---------------------------------- |
| Plain, as the resident     | 0 of 6     | 8.6, 12.1, 19.0, and three past 20 |
| `taskpolicy -a -c utility` | 0 of 6     | 7.9, 10.9, 11.1, 13.3, 16.1, 19.5  |
| `taskpolicy -a`            | 6 of 6     | 1.5, 1.6, 1.6, 1.6, 1.7, 2.1       |

So on a busy Mac the fallback was the usual answer, and nothing said so. A long-lived caller such as the one for `gh` also kept the shorter `PATH` for its lifetime.

## Decision

1. **The login shells run as an application does**, through `programInBand` of `packages/node-work-admission/src/scheduling-band.ts`. The scripts, the order, and the limits of ADR-0762 stay.
2. **A verification that runs with another `PATH` says so.** The resident's log gets one line that starts with `verification_path_incomplete`: the code of the interactive shell's failure, `login_shell_timed_out` or `login_shell_failed`, and whose `PATH` is used instead.
3. **Only the interactive shell's `PATH` is kept for a lifetime.** Any other is used for five minutes, and then the shell is asked again.

`packages/repository-knowledge-runtime/src/provider-cli-detection.ts` starts the shells and names the failure, `packages/repository-knowledge-runtime/src/tool-environment.ts` keeps the answer, and `packages/repository-knowledge-runtime/src/verification-environment.ts` writes the line.

## Consequences

- A lookup competes with the owner's work for about 1.5 to 2 seconds. A repository that selects a CLI asks at most every ten minutes, or every 60 seconds while the interactive shell does not answer (ADR-1009). A verification asks once per run.
- Background calls of every repository wait behind this lookup (ADR-0536), so they wait less.
- A startup file that never answers without a terminal costs a long-lived caller the interactive limit every five minutes instead of once.
- A program that a startup file sends to a session of its own outlives the limit, as before. It no longer keeps the answer waiting when it holds the output open: at the limit the lookup stops reading and says `timed_out` (`packages/repository-knowledge-runtime/src/provider-cli-command.ts`).
- A shell that is too slow even so still gives the shorter `PATH`, and a suite may still fail for it. The line then names the reason.

## Rejected alternatives

- **A longer limit.** In the band half of the lookups had not answered after 20 seconds, and every background call of the host waits behind one.
- **The utility band**, which ADR-1126 gives the health refresh. It missed the limit each time.
- **Name `~/.bun/bin` among the well-known locations.** That covers one tool of one owner; the next one would fail the same way.

## Verification

`packages/repository-knowledge-runtime/test/provider-cli-admission.test.ts` covers how the shells are started and the named failure, `packages/repository-knowledge-runtime/test/tool-environment.test.ts` how long an answer is kept, and `packages/repository-knowledge-runtime/test/verification-environment.test.ts` the line. That `gate` starts and passes on `flemo` in the installed resident is not shown yet.
