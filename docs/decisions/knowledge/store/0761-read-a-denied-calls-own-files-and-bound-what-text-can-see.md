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

Orin sent it back once more on 2026-12-08 with a package manager's command line. npm takes a configuration key as `--key=value` anywhere before `--`, and pnpm as `--config.key=value`, so `npm run build --node-options='--require h.js'` and `npm run build --script-shell=s.sh` set what the environment variable would; the reading read only `--userconfig` and `--globalconfig`. `npm pkg set scripts.x=… && npm run x` writes `package.json` without naming it. `BUN_OPTIONS` was not read as Bun's options. Each again belonged to a set: the keys whose value is code or a file of code, set on the command line as in the environment, and the subcommands that write a package's scripts or configuration.

Orin sent that fix back on 2026-12-08 with names npm resolves before it reads them. `npm run build --script-sh=./s.sh` and `--node-opt=…` set the same keys, since npm's option parser expands a unique beginning of a key's name; `npm c set script-shell=…` and `npm conf set …` write `.npmrc`, since npm takes an alias or a unique beginning of a command; and `NPM_CONFIG_SCRIPT_SHELL=…` was read as a command named by its `SHELL` ending, though npm reads it in any case as its `script-shell` key. All three are one set: the reading compared a package manager's words by their spelling, and npm compares them by the name it resolves them to. The fix reads each option, command, and variable by that name, bounded below by the shortest beginning npm 11.17.0 expands, so that npm's other names, such as `-g` or `npm in`, stay what they are.

Orin sent that fix back on 2026-12-08 with two findings. A word a variable, a substitution, or `xargs` makes was read by its spelling, so `npm run build $O` with `O=--scr=./s.sh`, and `node $O a.js` with `O='--require ./h.js'`, ran code the reading never saw. And reading every option past `no-` refused `npm login --no-browser`, `npm run build --no-shell`, and `npm run build --no-git`, which set no code. Both are the same set as before: the reading did not read a word as the program does. A word an expansion makes is read only once the shell has run, so where a package manager or an interpreter reads options it may be any option, and is hidden. nopt, run from npm 11.17.0, sets a negated key to a given value only when the key's type takes a string besides null, which holds for `node-options` and `script-shell`, and then takes the value from `=` or from the next word. So `npm --no-scr ./s.sh run build` sets `script-shell` as `--no-scr=./s.sh` does, and stays hidden.

Orin sent that fix back on 2026-12-08 because the shell makes words by braces and globs too, not only by `$` and backticks. `npm run build {--scr=./s.sh,}` ran `s.sh` under bash and zsh, `node {-r,./h.js} a.js` and `node --eval=0 {-r,./h.js}` loaded `h.js`, and `node -[r] ./h.js a.js` loaded it where a file named `-r` was. No test held a backtick in a package manager's word. It is the same set again: a word the shell makes is read only once the shell has run. Braces always expand, and a glob expands where a file matches it. zsh, the shell Claude Code runs on this host, also reads `(a|b)` in a word as a glob's group even with no option set, so `npm run build --s(c|x)r=./s.sh` is one word whose `|` is no pipe, and runs zsh's `=(…)` as a process substitution.

Orin sent that fix back on 2026-12-08 because zsh runs code inside a word in two more ways. A group that ends a word is zsh's glob qualifiers, and its `e` qualifier runs a string for each file the word matches, even a fixed name: `echo .(e:'gh pr review 1':)` reviewed, and `+f` calls the command `f`. And `=(…)` runs after a redirection too: `cat <=(gh pr review 1)`, `true >=(…)`, and `true 2>=(…)` each ran it. Both are code the shell runs inside its words, the set `$(…)` belongs to. Two mutations also survived: none of the tests held a glob before braces in an option's name, or a negated bracket.

## Decision

### A substitution is one word

The tokenizer keeps `$(…)`, backticks, `<(…)`, `>(…)`, and `${…}` whole, with the quotes and nesting inside them, joined to what touches them. A path denial reads each one as one path segment of any name, so `cat $(true )old/x` reaches `*old/x` and `cat $(echo ol)d/x` reaches `*d/x`.

### A glob qualifier's code is read as a substitution

The reading reads the code zsh's glob qualifiers run as it reads `$(…)`: an unquoted group that ends a word, after some text of that word, outside a here-document body. Each `e` string is the text up to the next of the character after `e`, or up to the one that closes `(`, `[`, `{`, or `<`, with one level of quotes removed, as zsh evaluates it; each `+` command is its name of letters, digits, and `_`, its quotes removed. zsh splits qualifiers before quotes count and takes any character as a delimiter, a letter too, so the reading takes a string from every `e` in the group instead of parsing each qualifier's arguments; the string zsh runs is among them, and the others only add text that is read. zsh's `=(…)` is read at a word's start and as a redirection's file, after `<` or `>`, and `a=(1 2)` stays an array. Observed in zsh 5.9 with `-f`: `.(e:…:)` and `a.txt(e[…])` ran their code, `a.txt(eX…X)` and `(u:me:e:…:)` too, `+'f'` called `f`, and a group inside quotes or before more of its word ran none.

### A word braces or a glob make is read as an expansion

A brace with a choice, `*`, `?`, `[`, and `(` are the shell's patterns. Where a package manager reads options, a word is hidden when a pattern is in an option's name, before `=`, or when a word it makes may begin with `-`: braces with such a choice, or a glob whose first part may match `-`. Every other word it makes begins as the word does, so `pnpm --filter './packages/*' build` and `pnpm --filter '[origin/main]' test` pass. Where an interpreter reads options, a pattern anywhere in an option or its value is hidden, as `$` is, since a loaded file a glob names is not one Lervo can read; its first operand is hidden only when it may make an option. The tokenizer keeps a `(…)` group outside a command's place in its word, as zsh does, and splits a subshell, after nothing, a reserved word, or `time`, at its pipe. zsh's `EXTENDED_GLOB` patterns `^`, `#`, and `~` are off by default and not read, and its `<1-9>` makes only digits, which no option name holds. The tokenizer drops quotes, so a quoted pattern is read as an unquoted one.

### Grep's `glob` is read as Glob's `pattern`

The hook reads Grep's `glob` from Grep's `path`, braces expanded, as it reads Glob's `pattern`.

### A file the same call writes and runs is the call's code

A GitHub denial refuses a call that runs a file it also writes. A statement writes a file when it redirects output to it, other than a descriptor or `/dev/`, or names it as an operand of a program that is not known to only read (`cp`, `ln`, `tee`, a compiler). The call runs it when another statement runs a file of that name as a script or by path, or by name when the writing statement named it by path. A script run after inline interpreter code (`python3 -c`, `node -e`) is refused too, since that code may write it. A script the call does not write stays repository code.

### What a program runs

The reading reads the code a program runs besides its operands: through an option, a subcommand, a variable it is given, an interpreter's options, the files it reads by a fixed name, and its input. A program it does not model is refused under a GitHub denial when its operands, its assignments, or its input name `gh` or `api.github.com`. Each program and variable it reads, and how, is listed in [what a denied call's programs run](../../../specifications/knowledge/knowledge-store/denied-call-programs.md), which each send-back extends.

### What text cannot show

Text reading has a bound. It cannot see a file an earlier call wrote, a configuration an earlier call set, a file a program loads from a search path by a name it chooses, such as Python's `sitecustomize`, a path another language computes, such as `open('o'+'ld/x')`, or a process another language starts through names it computes, such as `require('child_'+'process')['exe'+'cSync']`, which no pattern for a process start matches. The two checks fail differently at the bound:

- A GitHub denial fails closed. Code it cannot see is refused, and text it cannot read is refused when it names GitHub.
- A path denial fails open. It reads the paths written in the text, and a path built at run time passes.

Owner rules stay open by default (Invariant 10), and a path denial guards against a mistake, not an adversary. The guarantee for both checks is an audit of the effect: what reached GitHub, and what a session read or wrote. That audit is a separate record.

## Consequences

- `go build -o app && ./app` is refused under a GitHub denial, since the call writes `app` and runs it.
- `printf … > .env && node a.js`, `printf … > e.env && node --env-file=e.env a.js`, and `npm_config_registry=… pnpm i` are refused under a GitHub denial. `pnpm run build && pnpm run test`, `mkdir -p d && pnpm exec vitest run`, `pnpm test | tee log`, and `printf … > out.txt && node a.js out.txt` pass, since nothing the call writes is a file those runs read by name or option.
- `npm run build $O`, `npm run build "$O"`, `printf … | xargs npm run build`, `node $O a.js`, and `node -e 0 $O` are refused under a GitHub denial, since an expansion there may be any option. `npm run build -- $O`, `node a.js $O`, `perl -e '$x'`, and `awk '$1 > 0' f` pass: the expansion is an argument, or `$` is the language's own.
- `npm login --no-browser` and `npm run build --no-shell` pass; `npm --no-scr ./s.sh run build` is refused.
- ``npm run build `echo --scr=./s.sh` ``, `npm run build {--scr=./s.sh,}`, `npm run build --s*=./s.sh`, `npm run build --s(c|x)r=./s.sh`, `node {-r,./h.js} a.js`, `node -[r] ./h.js a.js`, and `node -r ./h*.js a.js` are refused under a GitHub denial. `pnpm --filter './packages/*' build`, `npm run build --tag={a,b}`, `npm test -- a*`, `node --test test/*.test.mjs`, and `node a.js {-r,x}` pass. `cat =(gh pr review 1)` is read as running `gh`.
- `cat <=(gh pr review 1)`, `true 2>=(gh pr review 1)`, `echo .(e:'gh pr review 1':)`, and `ls *(eX'gh pr review 1'X)` are read as running `gh`, and `ls *(+f)` as running `f`. `echo "a.txt(e:'gh pr review 1':)"` and `ls x(e:'gh pr review 1':)y` run nothing. A qualifier group that holds `e` adds text read as commands, which can only refuse more: `ls *(:e:r)` reads `r`.
- `npm -scr=./s.sh run build`, `npm --no-node-o run build`, `npm setScript x y && npm run x`, and `npm config del script-shell && npm run build` are refused under a GitHub denial. `npm -g ls && npm run build` and `npm in x && npm run build` pass, since npm reads `-g` as `--global` and `in` as `install`.
- A call that writes a script and runs it in a later call passes the text check. The effect audit covers it.
- A call that changes `package.json` and runs a package manager, as `sed -i … package.json && pnpm i` does, is refused under a GitHub denial, and so is one that writes a Makefile and runs `make`. Split into two calls, each passes the text check, and the effect audit covers the second.
- A `git config` value or a `-c` value set by an expansion, such as `git -c user.name="$NAME"`, is refused under a GitHub denial, since the reading cannot tell which keys run a program.
- `git`'s operands are not files it writes: `git add package.json && pnpm i` runs repository code.
- `GIT_EDITOR="vim $X"` and `RUBYOPT=-r$F` are refused under a GitHub denial, since the expansion could name any program or file. `NODE_OPTIONS='--require ./setup' pnpm test` and `node -r ./setup a.js` pass unless the same call writes `setup.js` or `a.js`.
- `npm run build --node-options=…`, `pnpm --config.pnpmfile=p.cjs i`, and `npm --userconfig ~/.npmrc -v` are refused under a GitHub denial whatever the value, as the same key in `npm_config_*` is; `pnpm --filter=x build` passes. `BUN_OPTIONS='--preload ./p.ts' bun x.ts` passes unless the call writes `p.ts`, as `NODE_OPTIONS='--require ./setup'` does.
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm test`, `PERL5OPT=-MList::Util=sum`, and a `data:` URL that starts no process pass. A `-e` script whose text says `system "…"` is refused under a GitHub denial, as one that calls `system(…)` already was.
- `git <alias>` for an alias in the repository's configuration is read as the program `git-<alias>`, so its operands that name `gh` are refused under a GitHub denial.
- Each new refusal branch has a test that fails when the branch is removed.

## Alternatives considered

- **Refuse every script outside the checkout.** This refuses `/tmp` scripts that only read, which Orin's probes use. Writing and running in one call is the case text can see.
- **Evaluate another language's code to find its paths.** Running the code to check it is the effect the check guards against, and a static reader of every language is out of scope.
- **Refuse every program Lervo does not model.** Nearly every call runs one. Refusing only those that name GitHub keeps ordinary work open.
