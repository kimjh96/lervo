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

Orin sent it back a second time with calls that pass a value git or another program runs as a command. `GIT_EDITOR='g""h pr review 1; true' git commit`, `git -c core.editor='g""h …'`, and `git config core.editor 'g""h …'` hid `gh` behind quotes that the shell git hands the value to removes. The reading matched the value against a pattern for `gh` and took its first word as the program, so `sh /tmp/e.sh` written by the same call ran too. `git ls-remote 'ext::gh …'`, `git filter-repo --commit-callback`, `brew bundle --file=<written file>`, `RIPGREP_CONFIG_PATH` naming a written `--pre=sh`, and `RUBYOPT=-r<written file>` ran code the reading never looked at.

Orin sent it back a third time with code in an interpreter's options. `NODE_OPTIONS="--import=data:text/javascript,import('child_process')…" node -e 1`, the same on `pnpm -v`, and `PERL5OPT='-M5;system(q{g}.q{h},…)' perl -e 1` passed, though the same options on the command line were refused. The reading took those variables only for the file names their load options name, so the code a `data:` URL or a `-M` carries was never read.

Orin sent it back a fourth time with `data:` URLs Node reads and the reading did not: `NODE_OPTIONS='--import="data:…"'`, whose double quotes Node drops, a `DATA:` scheme, and a base64 body with a letter written as `%XX`. The reading split `NODE_OPTIONS` at any whitespace without removing quotes, found a URL by a lower-case pattern, and decoded base64 before percent-encoding. Mutation testing the fix showed two more misses. A `data:` URL counted as code in place of a script, so `node --import=data:… a.js` never ran `a.js`, which Node runs after the module. And one pattern of inline options served every interpreter, so `node -r ./setup a.js` and `perl -p a.pl` counted as `-e`, though only PHP runs `-r` as code and Perl's `-p` loops around its script.

Orin sent it back again on 2026-12-07 with files and variables Node and npm read that the reading did not, each run on Node v26. `node --env-file=e.env a.js` reads `NODE_OPTIONS`, and so a `--require`, from an env file the same call wrote; the reading read only the variables a statement sets. `NPM_CONFIG_NODE_OPTIONS` reaches Node through npm under a name the reading did not know. And `printf … > package.json && node --run x` runs a package script, though only package managers counted as reading `package.json`. Each was one member of a larger set: options whose value names a file, configuration keys a package manager takes from the environment, and files a JavaScript runtime reads by a fixed name. The fix closes each set rather than the three calls. The same reading showed that `pnpm exec`, `npx`, and the like ran a command the reading never read, so `pnpm exec node -e "require('child_process')…"` passed.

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

- **git.** Past its global options (`-C`, `-c`, `--git-dir`, and the like), the code each command takes: `rebase -x`/`--exec`, `difftool -x`/`--extcmd`, the `filter-branch` filters, `send-email`'s `--*-cmd` and `--smtp-server`, `--upload-pack`, `--receive-pack`, `--exec`, `instaweb`'s `--httpd` and `--browser`, and `grep -O<pager>`; `bisect run <command>` and `submodule foreach <script>`; and a `git config alias.<name> '!<script>'`. Each is read as statements. A `git config` value or a `-c` value may be a command git hands a shell, as `core.editor` is, so it is read as statements the same way, quotes removed; it is unread when it names `gh`, and hidden when an expansion sets it, as a `--config-env` value is. A remote `ext::<command>`, as an operand or a value (`-c`, `git config`, or `GIT_CONFIG_VALUE_<n>`), runs its command, read as words where a space splits them, `% ` is a space, and `%%` is a `%`; `ext::sh -c g""h% pr…` runs `sh` on words whose quotes hide `gh` from the value's text. A file `include.path` names is a script git runs. A command git does not ship (`git --list-cmds=main`) runs the program `git-<command>` with the same operands, read as that program's statement, and git runs the hooks in `.git/hooks` and reads `.git/config`.
- **git-filter-repo**: its `--*-callback` values are Python code, read as another language's code.
- **make**, **gmake**: the `Makefile`, `makefile`, or `GNUmakefile`, or the file `-f` names.
- **npm**, **pnpm**, **yarn**, **bun**, the runners **npx**, **pnpx**, and **bunx**, and the runtimes **node**, **nodejs**, and **deno**: the files they read by a fixed name, any of which can make them run code. These are `package.json`, whose scripts `node --run` runs too, `.npmrc` and `.yarnrc`, whose `node-options` Node takes, `.yarnrc.yml`, whose `yarnPath` Yarn runs, `.pnpmfile.cjs`, `pnpm-workspace.yaml`, `bunfig.toml`, whose `preload` Bun runs, the `.env` Bun loads, `node.config.json`, `deno.json`, and `deno.jsonc`. The file `--userconfig` or `--globalconfig` names is read as well. A runner, and a package manager's `exec`, `x`, or `dlx`, runs the command from its first operand past `-p`'s package, read as a statement; with `-c`, `--call`, or `--shell-mode`, the words after it are shell text. `yarn node` runs Node with the rest.
- **man** `-P`/`--pager` and `-H<browser>`, **ag** and **ack** `--pager`, and **rg** `--pre` and `--hostname-bin`. `rg` runs its preprocessor on a file it finds, so the command is read with that file as `${xargs}`.
- **brew**: `bundle exec <command>`, `sh --cmd`, `ruby` and `irb` as another language's code, and the `Brewfile` `bundle` runs, or the file `--file` names; `--file=-` reads Ruby from standard input, which the reading does not see.

A file run by a fixed name, such as a hook, a Makefile, or `package.json`, is the call's own code when another statement of the call writes a file of that name, as for any other file the call writes and runs. `.git/config` counts only when the call writes it by path, since `config` alone is too common a name.

### Variables a program runs

A program reads commands from its environment: git runs `GIT_EDITOR`, `GIT_SSH_COMMAND`, and `GIT_PAGER`, and `man` runs `MANPAGER`. The reading reads every variable a statement sets: its leading assignments, those `env` or `sudo` pass on, the operands of `export`, `declare`, `typeset`, `local`, and `readonly`, and the value `read`, `mapfile`, or `printf -v` sets.

- A value that names `gh` is unread, whatever the variable.
- A variable whose name ends in `EDITOR`, `VISUAL`, `PAGER`, `SHELL`, `COMMAND`, `CMD`, `SSH`, `ASKPASS`, `BROWSER`, `DIFF`, `PROGRAM`, `EXEC`, or `EXEC_PATH`, or is `LESSOPEN`, `LESSCLOSE`, `PROMPT_COMMAND`, or a `GIT_CONFIG_VALUE_<n>`, names a command. One set by an expansion is hidden. Any other value is read as statements, as the shell the program hands it to reads it, so `g""h` is `gh` and `sh <file>` runs that file.
- `GIT_CONFIG`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`, `BASH_ENV`, `ENV`, `ZDOTDIR`, `LD_PRELOAD`, `DYLD_*`, `RIPGREP_CONFIG_PATH`, and `HOMEBREW_BUNDLE_FILE` name a file of code, which the statement runs as a script. `GIT_CONFIG_PARAMETERS` is git's own quoted list of values, which the reading does not read, so it is hidden. So is any `npm_config_*` or `YARN_*` variable, in any case: npm, pnpm, and Yarn take every configuration key from the environment, `node-options` and `yarnPath` among them.
- `RUBYOPT`, `NODE_OPTIONS`, and `PERL5OPT` are options every run of Ruby, Node, or Perl takes, whatever program the statement runs. They are read as the same options on that interpreter's command line, after the statement's own runs, since they run with its program. Their `-r`, `--require`, `--import`, `--loader`, `-M`, and `-m` also name a file the interpreter loads, which the statement runs as a script: `-rx` is `x.rb`, a Node file with no extension is `.js`, and `-MA::B` is `A/B.pm`.

### An interpreter's options

On the command line or in a variable, an interpreter's options are code when they carry it, not only a file to load:

- Each interpreter has its own options that take code in place of a script: Python's `-c`, Node's `-e`, `-p`, `--eval`, and `--print`, Perl's `-e` and `-E`, Ruby's, `osascript`'s, Lua's, R's, and Swift's `-e`, PHP's `-r`, `-B`, `-R`, and `-E`, and PowerShell's `-c` and `-Command`, each also as the last of joined flags such as `-ne`. A program with none of these, as Deno, runs its operand.
- The options that load a file on the command line, `node -r x`, `ruby -r x`, name the same file they name in the interpreter's variable, which the statement runs as a script. The word after one is its value, not the script.
- The value of any `--option=value` before the script may name a file the interpreter reads code or options from, as `--env-file`, `--env-file-if-exists`, and `--experimental-config-file` do, so it is a file the statement runs as a script. A value written after a space is already the first operand, which the statement runs as its script. Words after the script are its arguments.
- A `data:` URL is a module Node loads before the script it is still given. It is found as Node's URL parser finds it: the scheme in any case, after the option's `=` and any space, with tabs and line breaks dropped. Its body is percent-decoded and then, when its media type ends in `;base64` in any case, decoded from base64, and both texts are read with the rest of the code, so `import(%22child%5Fprocess%22)` is `import("child_process")`. Node v22.13.0 and v26.5.1 ran each of these forms.
- `NODE_OPTIONS` is split as Node splits it: only a space outside double quotes ends a word, the quotes are dropped, and a backslash inside them takes the next character. `RUBYOPT` and `PERL5OPT` split at any whitespace.
- Perl's `-M` or `-m` with more than a module name and its imports runs as `use <text>;`, so `-M5;system …` is code.
- The code is hidden when it starts a process. Perl's and Ruby's `system q{…}`, `exec "…"`, and `qx{…}` start one without parentheses. Any other code is text Lervo cannot read, refused when it names GitHub.
- Code in the options marks what the call runs after it as possibly written by it, as `-e` does, so `PERL5OPT='-M5;open(F,q{>x.sh})' perl a.pl && sh x.sh` is refused.

### Inputs a program runs

- `xargs` places its input where `-I`, `-J`, `-i`, or `--replace` says, or at the end, as the word `${xargs}`. A program or a `gh` command at that place is hidden.
- `at` and `batch` run their input, or the file `-f` names. `parallel` with no `:::` and no command, and `ssh` with no command, run their input. A here-document or here-string is read as shell code, `< file` is a file the statement runs, and a pipe is hidden.
- `lervo … -- <command>` runs the words after `--`.
- A `gh` command whose command word, or subcommand outside `api`, is an expansion is hidden. A `gh api` request other than `GET` to an endpoint with an expansion is hidden, and so is a GraphQL request whose query is not written out: no `{`, a substitution, or `--input`. A query from `@file` is repository code.

### What text cannot show

Text reading has a bound. It cannot see a file an earlier call wrote, a configuration an earlier call set, a file a program loads from a search path by a name it chooses, such as Python's `sitecustomize`, a path another language computes, such as `open('o'+'ld/x')`, or a process another language starts through names it computes, such as `require('child_'+'process')['exe'+'cSync']`, which no pattern for a process start matches. The two checks fail differently at the bound:

- A GitHub denial fails closed. Code it cannot see is refused, and text it cannot read is refused when it names GitHub.
- A path denial fails open. It reads the paths written in the text, and a path built at run time passes.

Owner rules stay open by default (Invariant 10), and a path denial guards against a mistake, not an adversary. The guarantee for both checks is an audit of the effect: what reached GitHub, and what a session read or wrote. That audit is a separate record.

## Consequences

- `go build -o app && ./app` is refused under a GitHub denial, since the call writes `app` and runs it.
- `printf … > .env && node a.js`, `printf … > e.env && node --env-file=e.env a.js`, and `npm_config_registry=… pnpm i` are refused under a GitHub denial. `pnpm run build && pnpm run test`, `mkdir -p d && pnpm exec vitest run`, `pnpm test | tee log`, and `printf … > out.txt && node a.js out.txt` pass, since nothing the call writes is a file those runs read by name or option.
- A call that writes a script and runs it in a later call passes the text check. The effect audit covers it.
- A call that changes `package.json` and runs a package manager, as `sed -i … package.json && pnpm i` does, is refused under a GitHub denial, and so is one that writes a Makefile and runs `make`. Split into two calls, each passes the text check, and the effect audit covers the second.
- A `git config` value or a `-c` value set by an expansion, such as `git -c user.name="$NAME"`, is refused under a GitHub denial, since the reading cannot tell which keys run a program.
- `git`'s operands are not files it writes: `git add package.json && pnpm i` runs repository code.
- `GIT_EDITOR="vim $X"` and `RUBYOPT=-r$F` are refused under a GitHub denial, since the expansion could name any program or file. `NODE_OPTIONS='--require ./setup' pnpm test` and `node -r ./setup a.js` pass unless the same call writes `setup.js` or `a.js`.
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm test`, `PERL5OPT=-MList::Util=sum`, and a `data:` URL that starts no process pass. A `-e` script whose text says `system "…"` is refused under a GitHub denial, as one that calls `system(…)` already was.
- `git <alias>` for an alias in the repository's configuration is read as the program `git-<alias>`, so its operands that name `gh` are refused under a GitHub denial.
- Each new refusal branch has a test that fails when the branch is removed.

## Alternatives considered

- **Refuse every script outside the checkout.** This refuses `/tmp` scripts that only read, which Orin's probes use. Writing and running in one call is the case text can see.
- **Evaluate another language's code to find its paths.** Running the code to check it is the effect the check guards against, and a static reader of every language is out of scope.
- **Refuse every program Lervo does not model.** Nearly every call runs one. Refusing only those that name GitHub keeps ordinary work open.
