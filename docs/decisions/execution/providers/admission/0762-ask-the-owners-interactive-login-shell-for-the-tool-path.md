# ADR-0762: Ask the owner's interactive login shell for the tool PATH

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0536](0536-admit-provider-clis-by-contract.md) (the login-shell lookup)
Amended by: [ADR-1182](1182-ask-the-login-shell-for-the-tool-path-outside-the-background-band.md) (both shells run outside the background band, and a missing interactive answer is reported)

## Context

ADR-0536 finds provider CLIs and captures the owner's `PATH` through the login shell (`$SHELL -lc`). Verification commands, `gh`, and provider processes all run with that `PATH`, so a suite's tools resolve as they do in the owner's terminal.

A login shell that is not interactive reads only the login startup files. For zsh that is `~/.zshenv`, `~/.zprofile`, and `~/.zlogin`; `~/.zshrc` runs only in an interactive shell. The owner's terminal opens an interactive login shell, and installers write their directory where that shell reads it: bun, nvm, and rvm add theirs to `~/.zshrc`.

On the owner's Mac there is no `~/.zprofile`, and `~/.zshrc` adds `~/.bun/bin`, the nvm Node, and `~/.local/bin`. Under launchd, the knowledge host's lookup therefore returned a `PATH` without `~/.bun/bin`. flemo's `gate` suite runs `bunx turbo run typecheck lint test build`, and every run failed in about 20 ms as `knowledge_verification_environment_failed` (exit `-2`, the spawn `ENOENT`) while the same command passed in the owner's terminal (pli_23d28884).

## Decision

- **The lookup asks the interactive login shell first.** Lervo runs the same fixed lookup script with `$SHELL -ilc` and a 5-second timeout, so the captured `PATH` and the provider executables are the ones the owner's terminal resolves.
- **The login shell alone is the fallback.** When the interactive shell fails, times out, prints more than the output limit, or prints no usable `PATH`, Lervo runs the lookup with `$SHELL -lc` and a 3-second timeout, as before this decision. A startup file that waits for a terminal or prints a banner therefore costs at most the interactive timeout and never a worse result than before.
- **Detection fails only when both shells fail.** The failure names the last attempt: `login_shell_timed_out` or `login_shell_failed`. Well-known install locations still apply, as ADR-0536 describes.
- **The lookup stays isolated.** It runs detached from any terminal with standard input closed and standard error discarded, so an interactive startup file cannot read input or take over a terminal. Output is still split on NUL markers and bounded, so text a startup file prints before the script does not change the captured `PATH`.

## Alternatives considered

- **Embed tool directories in the service definition.** ADR-0536 removed this: a path fixed at install time goes stale when the owner installs a tool later.
- **Keep the `PATH` of the shell that installed the service.** The host follower does this for itself (ADR-0575), but `lervo upgrade` and the follower also install and refresh the knowledge host, and their shell is not the owner's terminal.
- **Ask the owner to move `PATH` lines into `~/.zprofile`.** That changes a user-owned file for a reason only Lervo has, and every new installer would break it again.

## Consequences

- A tool that works in the owner's terminal resolves for verification suites, `gh`, and provider processes, including tools added only in `~/.zshrc` or `~/.bashrc`.
- Each detection takes the interactive startup time, about 0.5 to 1.2 seconds on the owner's Mac with nvm loaded. Provider admission caches detection; verification and stage environments detect once per run.
- A startup file with side effects, such as one that starts a program, now runs once per detection. It runs without a terminal, and a hang ends at the 5-second timeout.
- Rollback: revert the change; the lookup returns to `$SHELL -lc` alone.
