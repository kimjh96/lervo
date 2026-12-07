# ADR-0761: Read a denied call's own files, and bound what its text can show

Status: `accepted`
Decision date: 2026-12-07
Amends: [ADR-0743](0743-give-every-owner-rule-an-enforcement-point.md) (what a `deny` check reads), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md) (Refusing a denied call)
Related: [ADR-0744](0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md)

## Context

ADR-0743 refuses a call that a `deny` check names: `deny github_review`, `deny pull_request_title`, and `deny path`. The check reads the call's text. On 2026-12-07 Orin sent back pull request #1390 with six calls that passed it:

1. A call that writes a script and runs it: `printf 'gh pr review 1 -a' > r.sh && sh r.sh`. The rule that a script file is repository code let it through, though the same call wrote the file.
2. A renamed `gh`: `cp "$(which gh)" ./hh && ./hh pr review 1`.
3. A wrapper or scheduler the reading did not model: `xargs -I@ gh @`, `at now <<< 'gh pr review 1'`, `vim -c '!gh pr review 1'`, and `http POST` to the GitHub API.
4. A command substitution split into several words: `cat $(true )old/x` read as `cat`, `$(true`, and `)old/x`, so the path was never `old/x`.
5. Claude Code's Grep `glob` field, which names paths as Glob's `pattern` does but was not read.
6. A path another language computes: `python3 -c "open('o'+'ld/x')"`.

## Decision

### A substitution is one word

The tokenizer keeps `$(…)`, backticks, `<(…)`, `>(…)`, and `${…}` whole, with the quotes and nesting inside them, joined to what touches them. A path denial reads each one as one path segment of any name, so `cat $(true )old/x` reaches `*old/x` and `cat $(echo ol)d/x` reaches `*d/x`.

### Grep's `glob` is read as Glob's `pattern`

The hook reads Grep's `glob` from Grep's `path`, braces expanded, as it reads Glob's `pattern`.

### A file the same call writes and runs is the call's code

A GitHub denial refuses a call that runs a file it also writes. A statement writes a file when it redirects output to it, other than a descriptor or `/dev/`, or names it as an operand of a program that is not known to only read (`cp`, `ln`, `tee`, a compiler). The call runs it when another statement runs a file of that name as a script or by path, or by name when the writing statement named it by path. A script run after inline interpreter code (`python3 -c`, `node -e`) is refused too, since that code may write it. A script the call does not write stays repository code.

### Programs Lervo does not model

A program the reading does not model is any program not in its list of programs whose operands are never commands (`cat`, `grep`, `jq`, `cp`, and the like) and not read by a branch of its own. When its operands, its assignments, or its input name `gh` or `api.github.com`, its text is kept as unread, and a GitHub denial refuses it. `sed`, `tar`, `sort`, and `sqlite3` are not in the list, since each can run a command.

The list says only that a program's operands are not commands. A program on it can still run code through an option, a subcommand, a variable, or a file it runs by a fixed name, and the reading reads those for every program it models (`shell-program-code.ts`):

- **git.** Past its global options (`-C`, `-c`, `--git-dir`, and the like), the code each command takes: `rebase -x`/`--exec`, `difftool -x`/`--extcmd`, the `filter-branch` filters, `send-email`'s `--*-cmd` and `--smtp-server`, `--upload-pack`, `--receive-pack`, `--exec`, `instaweb`'s `--httpd` and `--browser`, and `grep -O<pager>`; `bisect run <command>` and `submodule foreach <script>`; and a `git config alias.<name> '!<script>'`. Each is read as statements. A `git config` value or a `-c` value is unread when it names `gh` and hidden when an expansion sets it. A file `include.path` names is a script git runs. A command `x` runs the program `git-x`, and git runs the hooks in `.git/hooks` and reads `.git/config`.
- **make**, **gmake**: the `Makefile`, `makefile`, or `GNUmakefile`, or the file `-f` names.
- **npm**, **pnpm**, **yarn**, **bun**: the scripts in `package.json`.
- **man** `-P`/`--pager` and `-H<browser>`, **ag** and **ack** `--pager`, and **rg** `--pre` and `--hostname-bin`. `rg` runs its preprocessor on a file it finds, so the command is read with that file as `${xargs}`.
- **brew**: `bundle exec <command>`, `sh --cmd`, `ruby` and `irb` as another language's code, and the `Brewfile` `bundle` runs.

A file run by a fixed name, such as a hook, a Makefile, or `package.json`, is the call's own code when another statement of the call writes a file of that name, as for any other file the call writes and runs. `.git/config` counts only when the call writes it by path, since `config` alone is too common a name.

### Variables a program runs

A program reads commands from its environment: git runs `GIT_EDITOR`, `GIT_SSH_COMMAND`, and `GIT_PAGER`, and `man` runs `MANPAGER`. The reading reads every variable a statement sets: its leading assignments, those `env` or `sudo` pass on, the operands of `export`, `declare`, `typeset`, `local`, and `readonly`, and the value `read`, `mapfile`, or `printf -v` sets.

- A value that names `gh` is unread, whatever the variable.
- A variable whose name ends in `EDITOR`, `VISUAL`, `PAGER`, `SHELL`, `COMMAND`, `CMD`, `SSH`, `ASKPASS`, `BROWSER`, `DIFF`, `PROGRAM`, `EXEC`, or `EXEC_PATH`, or is `LESSOPEN`, `LESSCLOSE`, or `PROMPT_COMMAND`, names a command. One set by an expansion is hidden, and its first word is a program the statement runs.
- `GIT_CONFIG*`, `BASH_ENV`, `ENV`, `ZDOTDIR`, `LD_PRELOAD`, and `DYLD_*` name a file of code, which the statement runs as a script.

### Inputs a program runs

- `xargs` places its input where `-I`, `-J`, `-i`, or `--replace` says, or at the end, as the word `${xargs}`. A program or a `gh` command at that place is hidden.
- `at` and `batch` run their input, or the file `-f` names. `parallel` with no `:::` and no command, and `ssh` with no command, run their input. A here-document or here-string is read as shell code, `< file` is a file the statement runs, and a pipe is hidden.
- `lervo … -- <command>` runs the words after `--`.
- A `gh` command whose command word, or subcommand outside `api`, is an expansion is hidden. A `gh api` request other than `GET` to an endpoint with an expansion is hidden, and so is a GraphQL request whose query is not written out: no `{`, a substitution, or `--input`. A query from `@file` is repository code.

### What text cannot show

Text reading has a bound. It cannot see a file an earlier call wrote, or a path another language computes, such as `open('o'+'ld/x')`. The two checks fail differently at the bound:

- A GitHub denial fails closed. Code it cannot see is refused, and text it cannot read is refused when it names GitHub.
- A path denial fails open. It reads the paths written in the text, and a path built at run time passes.

Owner rules stay open by default (Invariant 10), and a path denial guards against a mistake, not an adversary. The guarantee for both checks is an audit of the effect: what reached GitHub, and what a session read or wrote. That audit is a separate record.

## Consequences

- `go build -o app && ./app` is refused under a GitHub denial, since the call writes `app` and runs it.
- A call that writes a script and runs it in a later call passes the text check. The effect audit covers it.
- A call that changes `package.json` and runs a package manager, as `sed -i … package.json && pnpm i` does, is refused under a GitHub denial, and so is one that writes a Makefile and runs `make`. Split into two calls, each passes the text check, and the effect audit covers the second.
- A `git config` value or a `-c` value set by an expansion, such as `git -c user.name="$NAME"`, is refused under a GitHub denial, since the reading cannot tell which keys run a program.
- `git`'s operands are not files it writes: `git add package.json && pnpm i` runs repository code.
- Each new refusal branch has a test that fails when the branch is removed.

## Alternatives considered

- **Refuse every script outside the checkout.** This refuses `/tmp` scripts that only read, which Orin's probes use. Writing and running in one call is the case text can see.
- **Evaluate another language's code to find its paths.** Running the code to check it is the effect the check guards against, and a static reader of every language is out of scope.
- **Refuse every program Lervo does not model.** Nearly every call runs one. Refusing only those that name GitHub keeps ordinary work open.
