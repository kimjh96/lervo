# ADR-0808: Stop reading command text in owner-rule denials

Status: `accepted`
Decision date: 2026-12-09
Supersedes: [ADR-0761](call-acts/0761-read-a-denied-calls-own-files-and-bound-what-text-can-see.md) (reading a denied call's shell text and the programs it runs)
Amends: [ADR-0743](0743-give-every-owner-rule-an-enforcement-point.md) (the `tool_call` denials and the table of points), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md) (Refusing a denied call), [auditing what a denied call did](../../../specifications/knowledge/knowledge-store/denial-effect-audit.md), [ADR-0738](turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (what a judgment reads, and the rules a turn selected)
Amended by: [ADR-0928](agent-memory/0928-try-holding-a-step-once-to-read-it-against-the-agents-lessons.md) (while its trial ran, the form of a command also chose which calls were held once; [ADR-1034](agent-memory/1034-end-the-lesson-trial-and-remove-its-hold.md) ended it)
Related: owner rule `rule_aef224f32b419f422573acf9`, pli_606177e3

## Context

ADR-0743 gave three owner rules a `tool_call` denial: `deny github_review` for `3b62` (reviews stay in Lervo records), `deny pull_request_title` for `045d` (pull request titles follow Conventional Commits), and `deny path` for the rule that leaves `~/orca` alone. The first two read the text of a shell command. Each review since then found another way to run `gh` that the text did not show, and each fix modeled one more launcher: a script the call writes, a wrapper, a value git runs as a command, an interpreter's options, a package manager's configuration keys, the words braces and globs make, zsh's glob qualifiers. ADR-0761 records nine send-backs in two days. Its two specifications, `denied-call-shell-words.md` and `denied-call-programs.md`, listed the programs and words one by one; this decision deletes them.

The same reading refused ordinary work. On 2026-12-09 it refused `sed -i` on a source file and `node -e` that read a file, as code that could reach GitHub, and `git update-ref -d` and `lervo work wait --run -- gh pr checks 1539 --watch` (pli_5efddb55, pli_e3b3a5b1).

The owner then stated `rule_aef224f3`: "Do not build cages. A cage is a guard that tries to stop an agent by enumerating every indirect path it could take, for example by parsing each program that can run another command on the agent's behalf, so that its code grows with every newly found path and it increasingly blocks legitimate work." The text denials are that cage. A command line can run any program, and no finite list of programs closes it.

## Decision

### No owner-rule denial reads command or program text

`deny github_review` and `deny pull_request_title` are retired. A profile that names either still reads, and its `tool_call` point only delivers the rule, as any other `tool_call` check that is not a denial does; it refuses no call, and a profile write may leave it out without `--drop-denial`. The shell modules of the adapter contract that read words, programs, wrappers, substitutions, written files, and GitHub reads are deleted, with their tests. What remains of the shell reading classifies the statements a command writes out itself only to choose which rules are delivered before the call; it decides no denial and no judgment, and reads no other program's code. Of `gh api`, it reads only a merge, for ADR-0725.

### `deny path` reads only the paths a call names in its structured fields

A call names a path in its own fields: `file_path`, `path`, and `notebook_path`, Glob's `pattern`, Grep's `glob`, and the files a Codex patch names in its headers. A `Bash` or shell call counts its working directory as a path it names. A shell command's text is not read for paths. A call whose paths the provider reading cannot read is refused under a path denial, saying why (`rule_71ba`).

### The two retired rules hold through checks that do not read command text

- `045d`: the pull request title job in `.github/workflows/commit-convention.yml` checks every title GitHub holds, however it was set.
- `3b62` and `045d`: the turn judge reads each tool call of the turn as written and judges it by the rule's own words, as below. A review posted with `gh pr review`, with `curl` to `/pulls/<n>/reviews`, or through any other program is the same evidence, and no code names GitHub to find it.

### The turn judge reads each tool call as written

Each provider reading gives a tool call as the judge reads it (`turnCall`): the tool's name and its input as the agent wrote it, a shell command whole. A file tool's call leaves out the content it writes and keeps the paths it names; no call's output is read. Each call is one line of evidence, cut to 300 characters, all of them to 8,000 (ADR-0738). The evidence lists the positions of the calls it cut (`actionsCut`), and the judge answers `not_judgeable` for a rule whose answer needs the end of one, as it does for calls past the 8,000-character bound.

A turn's tool calls select the rules it is judged against without classifying what a command does. A turn with any call that is not a file tool's, such as a shell command or a tool Lervo does not know, selects every rule with a narrower scope once, whether the scope names actions or paths, since such a call may run any action and write any path; the judge reads from the call whether it did. Only a file tool's call selects by the paths it writes, read from its structured fields. Classifying the command, by action or by the paths a program writes, would reintroduce the cage: a review or a write that no classifier recognizes would never reach the judge.

### A Codex argument vector is read as Codex records it

Codex records a shell call as an argument vector. A vector of three words whose second is a shell's `-c` option, such as `["bash", "-lc", "<script>"]`, is read as the script. Any other vector is read as its words. This is the provider's recording format, not a model of a launcher.

### The effect audit keeps what it reads from evidence

The after-the-fact audit stays. A call that ran is a miss when the call-time check, run again, refuses it, and so only for a path denial now. A change under a denied directory is a call's miss when a path the call's fields name is or holds it, or the call's input or output names it whole; that ties evidence to a call and refuses nothing. The audit no longer reads posted URLs, scripts an earlier call wrote, or GitHub reads, since no denial refuses what they show.

## Consequences

- `sed -i … file.ts`, `node -e …`, `git update-ref -d …`, `lervo work wait --run -- gh pr checks … --watch`, and `bash -lc …` are no longer refused by an owner rule. The first call that delivers a rule in a session still shows its text and holds the call, as delivery does for every rule (ADR-0687).
- `cat ~/orca/x` from a working directory outside `~/orca` runs. `Read ~/orca/x` and a `Bash` call whose working directory is under `~/orca` are refused. The audit records the first as a change only when its call's output or input names a changed entry whole.
- A daily report shows a retired denial as a point that delivers the rule: `delivers the rule at the call; no call is refused`.
- A review posted to GitHub by an agent is caught after its turn, by the turn judge, not before the call. `rule_aef224f3` rules out the guard that would catch it before the call; this decision chose the turn judge over it.
- A turn that ran any command is judged against every narrower rule, path rules included, so the judge reads more rules than a classifier would have chosen and answers `not_judgeable` or `kept` for those the turn's calls do not touch. That cost buys a judgment that never depends on recognizing a program.
- A call as written is longer than its classification was, so more turns pass the 8,000-character bound; the calls past it are counted, not shown, and a rule whose answer needs them is `not_judgeable` (ADR-0738). How many more was not measured when this was decided; the `not_judgeable` count per rule in `lervo knowledge rules violations` shows it.
- The adapter contract loses 13 shell modules and 4 test files. Each future way to run `gh` costs no code.

## Alternatives considered

- **Keep reading text and fail closed on what it cannot read.** This refuses every script, interpreter, and package manager call, which is most work, and still grows with each launcher.
- **Run the command in a sandbox and watch its network.** Lervo does not own the provider's process, and a network watch would be a guard of its own; out of scope.
- **Read the forge after each turn for new reviews.** Lervo reads no forge (ADR-0700).
