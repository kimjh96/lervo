# How a denied call's shell words are read

Status: `active`
As of: 2026-12-08

A GitHub denial reads a call's words as the shell makes them, since a word the shell makes may run code or set an option its spelling does not show ([ADR-0761](../../../decisions/knowledge/store/0761-read-a-denied-calls-own-files-and-bound-what-text-can-see.md)). This page says how the reading tokenizes a command and which words it reads as code; [what a denied call's programs run](denied-call-programs.md) says what each program it models runs. Agents on this host run Claude Code's commands in zsh, so the rules follow zsh where it differs from bash.

## A substitution is one word

The tokenizer keeps `$(…)`, backticks, `<(…)`, `>(…)`, and `${…}` whole, with the quotes and nesting inside them, joined to what touches them. A path denial reads each one as one path segment of any name, so `cat $(true )old/x` reaches `*old/x` and `cat $(echo ol)d/x` reaches `*d/x`.

## A glob qualifier's code is read as a substitution

The reading reads the code zsh's glob qualifiers run as it reads `$(…)`: an unquoted group that ends a word, after some text of that word, outside a here-document body. Each `e` string is the text up to the next of the character after `e`, or up to the one that closes `(`, `[`, `{`, or `<`, with one level of quotes removed, as zsh evaluates it; each `+` command is its name of letters, digits, and `_`, its quotes removed. zsh splits qualifiers before quotes count and takes any character as a delimiter, a letter too, so the reading takes a string from every `e` in the group instead of parsing each qualifier's arguments; the string zsh runs is among them, and the others only add text that is read. zsh's `=(…)` is read at a word's start and as a redirection's file, after `<` or `>`, and `a=(1 2)` stays an array. Observed in zsh 5.9 with `-f`: `.(e:…:)` and `a.txt(e[…])` ran their code, `a.txt(eX…X)` and `(u:me:e:…:)` too, `+'f'` called `f`, and a group inside quotes or before more of its word ran none.

## A word braces or a glob make is read as an expansion

A brace with a choice, `*`, `?`, `[`, and `(` are the shell's patterns. Where a package manager reads options, a word is hidden when a pattern is in an option's name, before `=`, or when a word it makes may begin with `-`: braces with such a choice, or a glob whose first part may match `-`. Every other word it makes begins as the word does, so `pnpm --filter './packages/*' build` and `pnpm --filter '[origin/main]' test` pass. Where an interpreter reads options, a pattern anywhere in an option or its value is hidden, as `$` is, since a loaded file a glob names is not one Lervo can read; its first operand is hidden only when it may make an option. The tokenizer keeps a `(…)` group outside a command's place in its word, as zsh does, and splits a subshell, after nothing, a reserved word, or `time`, at its pipe. zsh's `EXTENDED_GLOB` patterns `^`, `#`, and `~` are off by default and not read, and its `<1-9>` makes only digits, which no option name holds. The tokenizer drops quotes, so a quoted pattern is read as an unquoted one.
