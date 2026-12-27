# ADR-0717: Cap concurrent heavy checks on one host

Status: `accepted`
Decision date: 2026-12-04
Amended by: [ADR-0793](0793-run-background-verification-suites-under-a-host-check-slot.md) (background verification suites take a slot)
Related: [ADR-0675](../../knowledge/maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md), [operating attention report contract](../../../specifications/execution/operating-attention/report-contract.md)

## Context

On 2026-12-04 about 37 agent sessions ran builds, type checks, lint, and tests at once on the owner's 10-core Mac. The load average reached 35, and was about 21 at 17:26 local time. At that load the core's decode deadlines and the hooks' deadlines time out, so the checks also slow down the coordination that should keep sessions apart. Nothing limited how many heavy checks ran across sessions.

Three facts set where a limit can sit:

- **The pre-tool hook returns before the command runs.** It cannot hold anything for the command's duration.
- **Claude Code lets the hook replace the command, but not in every permission mode.** A `PreToolUse` answer may carry `hookSpecificOutput.updatedInput`, and Claude Code then permission-checks and runs the replaced input; `$$` inside it is the shell's own process. With Claude Code 2.1.330 on 2026-12-04, the replaced shape `<acquire> && {\n<original>\n}` ran under `bypassPermissions` and `auto`. In `default` and `acceptEdits` it was refused as "A group in braces or double parentheses in this command can't be checked before it runs", even with both parts allowed by `--allowedTools` (Bora, review of PR #1136). An earlier run whose replaced command started with `echo` ran in `default` mode, so acceptance there depends on the command, and Lervo does not rely on it. Later the same day, `claude -p --permission-mode auto` ran the full production shape, `'<node>' '<installed hook runtime>' check-slots acquire … || { <no-slot step> } && {\n<original>\n}`, with the absolute paths of the installed Node and runtime-v2.mjs; the original's output followed. The hook input names the mode as `permission_mode`.
- **Codex takes `updatedInput` only with `permissionDecision: "allow"`.** That would skip Codex's own approval policy. Codex also runs a repository's hooks only in a path its owner trusted, and Lervo never asks for that trust.

## Decision

### Where the gate sits

- **The knowledge pre-tool hook rewrites a heavy shell command.** This is the `PreToolUse` handler Lervo installs for every integrated repository, in terminal and hosted sessions. It prefixes the command with `'<node>' '<hook runtime>' check-slots acquire --shell-pid $$ --max-wait-seconds <n>`, then a step that runs only when that fails, and groups the original after `&&`. The program is the hook runtime that answered the call, so it is always the same build as the hook and knows `check-slots`; a `lervo` found on `PATH` could be another install that does not, and its usage error would stop the check. The acquire step takes a host slot, hands it to a detached holder that watches the shell, and exits. The shell then runs the original command unchanged, with its working directory, functions, and exit status. When the shell exits, for any reason, the holder releases the slot within about a second.
- **The hook decides the rewrite before any deadline.** Classifying the command is a pure parse. Every answer the hook gives for the call carries the rewrite, including an answer whose knowledge work ran out of time. A deny answer needs no rewrite.
- **Only where Claude Code runs the replaced shape.** The hook rewrites only when the session's permission mode is `bypassPermissions` or `auto`. Hosted sessions run in `bypassPermissions`, and repository work in `bypassPermissions` or `auto`. In any other or unknown mode, the command runs as it is, and the hook's context says it has no slot.
- **The answer carries no permission decision.** Claude Code checks the replaced command against the owner's permission rules.
- **The answer tells the agent why the command changed.** It adds one line of context naming the host slot.
- **Repository scripts do not take a slot themselves.** The hook already covers every repository with Lervo integration. The acquire command is public, so a repository or a person can opt in by prefixing a command the same way.

### What counts as heavy

The hook judges each statement of the command by its words, past the prefix commands `env`, `timeout`, `nice`, `nohup`, `time`, `command`, and `exec`, their options, `env`'s assignments, and `timeout`'s duration, so `timeout 600 env CI=1 pnpm test` is read as `pnpm test`. A `command -v` or `command -V` lookup, also with the letter among others as in `command -pv`, runs nothing and is never heavy. It never guesses from timing or names it does not list. A statement is heavy when it is one of these:

- **A package manager's script:** `pnpm`, `npm`, `yarn`, or `bun` running a script whose name, before its first `:` or after its last, is `build`, `check`, `lint`, `test`, or `typecheck`. This covers `pnpm test`, `pnpm run build`, `pnpm -r --filter <x> typecheck`, `npm test`, `npm run lint:fix`, `pnpm quality:check`, `yarn test`, and `bun run check`.
- **A heavy tool, run directly or through a package manager:** `tsc`, `vitest`, `jest`, or `eslint`, run by name or path, or through `pnpm exec`, `pnpm dlx`, `pnpm <tool>`, `npx`, `yarn <tool>`, `bunx`, or `bun test`.
- **A compiler's build or test:** `cargo build`, `cargo test`, `cargo check`, `cargo clippy`, `go build`, or `go test`.

These stay unwrapped:

- A watch run: a `--watch` or `-w` option, `vitest watch` or `vitest dev`, or a script whose name contains `watch`. It never ends, so it would pin a slot.
- A version or help request: `--version`, `-v`, `--help`, or `-h`.
- A command that already contains `check-slots acquire`.

The whole command holds the slot while it runs, because the shell runs it as one unit. So the hook replaces only a command whose other statements are short commands that end with it: `cd`, `pwd`, `echo`, `printf`, `true`, `false`, `test`, `[`, `export`, `set`, `date`, `sleep`, `ls`, `cat`, `head`, `tail`, `grep`, `rg`, `wc`, `sort`, `uniq`, `tee`, `sed`, `awk`, `tr`, `cut`, `jq`, `git`, `mkdir`, `rm`, `cp`, `mv`, `touch`, and `exit`. A command that also runs anything else, such as `pnpm build && pnpm start` or `cargo build && ./target/debug/app`, could keep the slot for as long as a server lives, so it runs without a slot, and the hook's context says so.

### The slot

- **One SQLite database per host:** `~/.lervo/state/check-slots/slots.sqlite`. The directory is `0700` and the file `0600`. Every decision runs in one `BEGIN IMMEDIATE` transaction, as the knowledge provider admission does (ADR-0675), so two processes never decide on the same snapshot.
- **Tickets.** A waiting or holding process has one row: a random ticket, its owner's process ID, when it asked, when it was last seen, and when it was admitted. A row stores no command, path, repository, or session.
- **Admission.** Each transaction first removes rows whose owner is dead or has not been seen for two minutes. A ticket is admitted when fewer than the cap hold and it is among the first waiting tickets that fill the free slots, oldest first.
- **A dead holder never pins a slot.** A waiting process refreshes its row on each poll, about once a second. A holder refreshes its row every 20 seconds and checks the shell every second. A holder killed without a chance to clean up leaves a row whose owner is dead, and the next transaction removes it. A reused process ID cannot keep a row alive, because the reused process does not refresh it.
- **A holder never pins a slot either.** The acquire step reads when the shell started, with `ps -o lstart=` in UTC, while the shell waits for it, and gives that to the holder. At each refresh the holder checks the shell still has that start time; a process that took the shell's ID after it ended has another one, and the holder gives the slot back. A holder also gives the slot back after one hour, however long the shell runs, so a shell that never ends, or one whose end the holder cannot see, frees its slot. A heavy check that runs longer keeps running without it. A busy database or any other failed refresh, the first one included, does not end the holder: it keeps holding and tries again at the next refresh.
- **The cap.** By default it is a third of the host's available parallelism, rounded down, and at least one: 3 on a 10-core Mac. `lervo host check-slots cap <n>` sets it for the host, and `lervo host check-slots cap auto` returns to the default.

### Waiting, giving up, and visibility

- **A waiting session sees why.** When a ticket is not admitted at once, the acquire step prints to standard error, so the agent reads it in the tool output: how many hold of the cap, its place in line, how the cap was set, and how long it will wait. It prints again every 15 seconds. When it is admitted after a wait, it prints how long it waited. An immediate admission prints nothing.
- **The wait does not take the command's time.** The longest wait is half the tool call's timeout (Claude Code's default is two minutes), and 30 minutes for a call that runs in the background. The replaced call's `timeout` grows by that wait, up to Claude Code's ten-minute limit, so the command keeps the time the agent gave it unless the two together pass the limit.
- **A wait that gives up says so and runs nothing.** Past the longest wait, the acquire step removes its ticket, prints that the command did not run and why, and exits with status 75. The shell step after it then skips the original command and ends the whole command with 75. It never runs the command as if it were gated. Stopped by `SIGINT`, `SIGTERM`, or `SIGHUP` while waiting, as when the call times out, it removes its ticket, prints which signal stopped it and that the command did not run, exits with that signal's status (130, 143, or 129), and records the wait as abandoned. The whole command ends with that status too, so a caller can tell a wait that gave up from a signal.
- **A busy database is waited out.** When another process holds the database past its five-second wait, the poll decides nothing and the wait goes on, as it does for a full host; the hand-over to the holder is tried three times. A wait that is still unanswered at its limit gives up and says the slot database stayed busy.
- **Slots that cannot be used say so.** When the database cannot be opened, or the holder does not start, the acquire step prints that the command runs without a slot, and the command runs. When the slot step itself fails, as when an upgrade pruned the runtime the hook named (exit 1) or the runtime fails its integrity check (exit 2), the shell step after it prints "Lervo could not take a host check slot (exit <status>), so this command runs without a slot." and the command runs. Only a wait that gave up (75) or a signal (128 and above) stops it. A line that cannot be written, as with a closed stderr, does not stop the command: until Bora's review of #1485 a failed `printf` skipped it, and a stop ended the command with 1 instead of its own status. The cap is a throttle, not a safety check, so a broken slot store must not stop every heavy check on the host; the line keeps the miss visible.
- **Each wait is recorded by its numbers.** A wait's end, its length, and its outcome (`admitted`, `gave_up`, or `abandoned`) are kept for 24 hours, at most 2,000 rows. No command text, path, or session is recorded.
- **Status.** `lervo host check-slots status [--json]` shows the cap and its source, how many hold and wait now, the longest current wait, and over the last hour the waits, the longest one, and the waits that gave up.
- **Attention.** `lervo application attention` adds one informational, non-blocking `heavy_check_queue` item while a ticket waits now or a wait in the last hour lasted at least 5 seconds or gave up. It carries the same counts and durations.

### Where it does not reach

- **Codex sessions.** Codex replaces a command only with `allow`, which would skip its approval policy, and runs Lervo's hook only in a trusted path. Codex's heavy checks run without a slot.
- **A hook that never answered.** If Claude Code's own hook timeout passes, or the session has no Lervo hooks, the command runs without a slot. Nothing claims that it was gated.
- **Claude Code sessions in `default`, `acceptEdits`, or `plan` mode.** Claude Code refuses the replaced shape there, so their heavy checks run without a slot, and the hook's context says so.
- **A heavy check combined with other work.** A command that also runs anything outside the short commands above runs without a slot, and the hook's context says so.
- **Heavy work a command starts indirectly.** A `git push` whose pre-push hook runs checks, this repository's `node scripts/quality/pre-push-check.mjs`, a script whose name is not listed, `bash -c "…"`, and a job the command sends to the background with `&` are not seen or outlive the slot.
- **Processes outside agent sessions.** CI runners and a person's own terminal take no slot unless they prefix the command. The resident's suites take one (ADR-0793).

## Rejected alternatives

- **Repository scripts take the slot.** It reaches only repositories that adopt it, and nesting the script under a rewritten command would need a re-entry rule.
- **A wrapper that runs the command in a new shell.** It loses the session shell's working directory and functions. The acquire step plus a holder keeps the original shell.
- **Running the command unslotted after a long wait.** The cap would stop holding exactly when the host is loaded.
- **A file per slot with rename-based recovery.** Recovering a dead holder's file races with a new holder. SQLite transactions already give the exact count.

## Consequences

- At most the cap of rewritten heavy commands run at once on the host. A session waits in line and sees why, or gives up with a visible reason.
- A heavy command costs one more short process and, while it holds the slot, one idle holder process.
- An agent sees a longer command in its tool output, with a context line that explains it.

## Verification

- `packages/node-work-admission/test/check-slot-admission.test.ts`: the cap, the oldest-first order, and removal of dead and silent holders, with fake holders.
- `apps/cli/test/check-slot-acquire.test.ts`: a wait that gives up runs nothing; a signal's own status and line; a busy database waited out, and a wait that stays busy given up; a holder that survives a busy first refresh, gives the slot back after an hour, and when the shell's ID belongs to a later process.
- `packages/node-work-admission/test/check-slot-store.test.ts`: two stores on one database never admit past the cap, a waiting ticket learns its place, a gave-up wait leaves no row, and wait records keep only counts and durations.
- `apps/cli/test/heavy-check-shell.test.ts`: in `sh`, `bash`, and `zsh`, the replaced command with a stand-in slot step runs the original after 0, runs nothing after 75, 129, 130, or 143 and ends with that status, runs it with the no-slot line after 2 or when the runtime is gone, and runs it after 1 with stderr closed.
- `apps/cli/test/heavy-check-shape.test.ts`: every listed shape is heavy, also past prefix commands; the exclusions are not; a command that also runs a server is not check-only.
- `apps/cli/test/heavy-check-rewrite.test.ts` and `packages/adapter-claude/test/knowledge-reading.test.ts`: the replaced command through the hook runtime, the wait budget from the tool's timeout, a build followed by a server left unslotted, the permission modes, and Claude Code's answer shape.
- `apps/cli/test/heavy-check-hook.test.ts`: the hook reads `permission_mode`, rewrites in `bypassPermissions` and `auto` even past its knowledge deadline, and leaves `default`, `acceptEdits`, `plan`, an unknown mode, and Codex unrewritten with a line saying so.
- No load test runs. The owner's Mac runs every session, so the cap is shown with fake holders, not by starting heavy processes.
