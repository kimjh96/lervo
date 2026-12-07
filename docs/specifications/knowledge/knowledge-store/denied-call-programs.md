# What a denied call's programs run

Status: `active`
As of: 2026-12-08

A GitHub denial reads the code a call runs, not only its statements ([ADR-0761](../../../decisions/knowledge/store/0761-read-a-denied-calls-own-files-and-bound-what-text-can-see.md)). This page lists what the reading reads for each program it models: the code a program runs through an option, a subcommand, a variable, or a file it reads by a fixed name, an interpreter's options, and the input a program runs. [Knowledge delivery](delivery.md) says how a denial refuses a call; ADR-0761 says where text reading stops.

## Programs Lervo does not model

A program the reading does not model is any program not in its list of programs whose operands are never commands (`cat`, `grep`, `jq`, `cp`, and the like) and not read by a branch of its own. When its operands, its assignments, or its input name `gh` or `api.github.com`, its text is kept as unread, and a GitHub denial refuses it. `sed`, `tar`, `sort`, and `sqlite3` are not in the list, since each can run a command.

The list says only that a program's operands are not commands. A program on it can still run code through an option, a subcommand, a variable, or a file it runs by a fixed name, and the reading reads those for every program it models (`shell-program-code.ts`):

- **git.** Past its global options (`-C`, `-c`, `--git-dir`, and the like), the code each command takes: `rebase -x`/`--exec`, `difftool -x`/`--extcmd`, the `filter-branch` filters, `send-email`'s `--*-cmd` and `--smtp-server`, `--upload-pack`, `--receive-pack`, `--exec`, `instaweb`'s `--httpd` and `--browser`, and `grep -O<pager>`; `bisect run <command>` and `submodule foreach <script>`; and a `git config alias.<name> '!<script>'`. Each is read as statements. A `git config` value or a `-c` value may be a command git hands a shell, as `core.editor` is, so it is read as statements the same way, quotes removed; it is unread when it names `gh`, and hidden when an expansion sets it, as a `--config-env` value is. A remote `ext::<command>`, as an operand or a value (`-c`, `git config`, or `GIT_CONFIG_VALUE_<n>`), runs its command, read as words where a space splits them, `% ` is a space, and `%%` is a `%`; `ext::sh -c g""h% pr…` runs `sh` on words whose quotes hide `gh` from the value's text. A file `include.path` names is a script git runs. A command git does not ship (`git --list-cmds=main`) runs the program `git-<command>` with the same operands, read as that program's statement, and git runs the hooks in `.git/hooks` and reads `.git/config`.
- **git-filter-repo**: its `--*-callback` values are Python code, read as another language's code.
- **make**, **gmake**: the `Makefile`, `makefile`, or `GNUmakefile`, or the file `-f` names.
- **npm**, **pnpm**, **yarn**, **bun**, the runners **npx**, **pnpx**, and **bunx**, and the runtimes **node**, **nodejs**, and **deno**: the files they read by a fixed name, any of which can make them run code. These are `package.json`, whose scripts `node --run` runs too, `.npmrc` and `.yarnrc`, whose `node-options` Node takes, `.yarnrc.yml`, whose `yarnPath` Yarn runs, `.pnpmfile.cjs`, `pnpm-workspace.yaml`, `bunfig.toml`, whose `preload` Bun runs, the `.env` Bun loads, `node.config.json`, `deno.json`, and `deno.jsonc`. The file `--userconfig` or `--globalconfig` names is read as well. A runner, and a package manager's `exec`, `x`, or `dlx`, runs the command from its first operand past `-p`'s package, read as a statement; with `-c`, `--call`, or `--shell-mode`, the words after it are shell text. `yarn node` runs Node with the rest.
- **man** `-P`/`--pager` and `-H<browser>`, **ag** and **ack** `--pager`, and **rg** `--pre` and `--hostname-bin`. `rg` runs its preprocessor on a file it finds, so the command is read with that file as `${xargs}`.
- **brew**: `bundle exec <command>`, `sh --cmd`, `ruby` and `irb` as another language's code, and the `Brewfile` `bundle` runs, or the file `--file` names; `--file=-` reads Ruby from standard input, which the reading does not see.

A file run by a fixed name, such as a hook, a Makefile, or `package.json`, is the call's own code when another statement of the call writes a file of that name, as for any other file the call writes and runs. `.git/config` counts only when the call writes it by path, since `config` alone is too common a name.

## Variables a program runs

A program reads commands from its environment: git runs `GIT_EDITOR`, `GIT_SSH_COMMAND`, and `GIT_PAGER`, and `man` runs `MANPAGER`. The reading reads every variable a statement sets: its leading assignments, those `env` or `sudo` pass on, the operands of `export`, `declare`, `typeset`, `local`, and `readonly`, and the value `read`, `mapfile`, or `printf -v` sets.

- A value that names `gh` is unread, whatever the variable.
- A variable whose name ends in `EDITOR`, `VISUAL`, `PAGER`, `SHELL`, `COMMAND`, `CMD`, `SSH`, `ASKPASS`, `BROWSER`, `DIFF`, `PROGRAM`, `EXEC`, or `EXEC_PATH`, or is `LESSOPEN`, `LESSCLOSE`, `PROMPT_COMMAND`, or a `GIT_CONFIG_VALUE_<n>`, names a command. One set by an expansion is hidden. Any other value is read as statements, as the shell the program hands it to reads it, so `g""h` is `gh` and `sh <file>` runs that file.
- `GIT_CONFIG`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`, `BASH_ENV`, `ENV`, `ZDOTDIR`, `LD_PRELOAD`, `DYLD_*`, `RIPGREP_CONFIG_PATH`, and `HOMEBREW_BUNDLE_FILE` name a file of code, which the statement runs as a script. `GIT_CONFIG_PARAMETERS` is git's own quoted list of values, which the reading does not read, so it is hidden. So is any `npm_config_*` or `YARN_*` variable, in any case: npm, pnpm, and Yarn take every configuration key from the environment, `node-options` and `yarnPath` among them.
- `RUBYOPT`, `NODE_OPTIONS`, and `PERL5OPT` are options every run of Ruby, Node, or Perl takes, whatever program the statement runs. They are read as the same options on that interpreter's command line, after the statement's own runs, since they run with its program. Their `-r`, `--require`, `--import`, `--loader`, `-M`, and `-m` also name a file the interpreter loads, which the statement runs as a script: `-rx` is `x.rb`, a Node file with no extension is `.js`, and `-MA::B` is `A/B.pm`.

## An interpreter's options

On the command line or in a variable, an interpreter's options are code when they carry it, not only a file to load:

- Each interpreter has its own options that take code in place of a script: Python's `-c`, Node's `-e`, `-p`, `--eval`, and `--print`, Perl's `-e` and `-E`, Ruby's, `osascript`'s, Lua's, R's, and Swift's `-e`, PHP's `-r`, `-B`, `-R`, and `-E`, and PowerShell's `-c` and `-Command`, each also as the last of joined flags such as `-ne`. A program with none of these, as Deno, runs its operand.
- The options that load a file on the command line, `node -r x`, `ruby -r x`, name the same file they name in the interpreter's variable, which the statement runs as a script. The word after one is its value, not the script.
- The value of any `--option=value` before the script may name a file the interpreter reads code or options from, as `--env-file`, `--env-file-if-exists`, and `--experimental-config-file` do, so it is a file the statement runs as a script. A value written after a space is already the first operand, which the statement runs as its script. Words after the script are its arguments.
- A `data:` URL is a module Node loads before the script it is still given. It is found as Node's URL parser finds it: the scheme in any case, after the option's `=` and any space, with tabs and line breaks dropped. Its body is percent-decoded and then, when its media type ends in `;base64` in any case, decoded from base64, and both texts are read with the rest of the code, so `import(%22child%5Fprocess%22)` is `import("child_process")`. Node v22.13.0 and v26.5.1 ran each of these forms.
- `NODE_OPTIONS` is split as Node splits it: only a space outside double quotes ends a word, the quotes are dropped, and a backslash inside them takes the next character. `RUBYOPT` and `PERL5OPT` split at any whitespace.
- Perl's `-M` or `-m` with more than a module name and its imports runs as `use <text>;`, so `-M5;system …` is code.
- The code is hidden when it starts a process. Perl's and Ruby's `system q{…}`, `exec "…"`, and `qx{…}` start one without parentheses. Any other code is text Lervo cannot read, refused when it names GitHub.
- Code in the options marks what the call runs after it as possibly written by it, as `-e` does, so `PERL5OPT='-M5;open(F,q{>x.sh})' perl a.pl && sh x.sh` is refused.

## Inputs a program runs

- `xargs` places its input where `-I`, `-J`, `-i`, or `--replace` says, or at the end, as the word `${xargs}`. A program or a `gh` command at that place is hidden.
- `at` and `batch` run their input, or the file `-f` names. `parallel` with no `:::` and no command, and `ssh` with no command, run their input. A here-document or here-string is read as shell code, `< file` is a file the statement runs, and a pipe is hidden.
- `lervo … -- <command>` runs the words after `--`.
- A `gh` command whose command word, or subcommand outside `api`, is an expansion is hidden. A `gh api` request other than `GET` to an endpoint with an expansion is hidden, and so is a GraphQL request whose query is not written out: no `{`, a substitution, or `--input`. A query from `@file` is repository code.
