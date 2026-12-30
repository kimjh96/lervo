# ADR-0936: Look at the checkout a commit runs in

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0886](0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md) (a commit is looked at in the checkout it runs in, not only the session's own), [ADR-0856](0856-bring-an-action-rule-only-at-the-acts-it-governs-and-at-the-hand-over-that-decides-them.md) (the rules for editing also come at the call after a commit in another checkout), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#before-an-action)
Amended by: [ADR-0941](../delivery-evidence/0941-keep-what-each-subagent-received-apart-from-its-session.md) (each subagent has its own record of delivered rules), [ADR-0989](../delivery-evidence/0989-empty-the-delivered-set-before-a-start-reads-anything-else.md) (`(cd <dir> && git commit)` is looked at in `<dir>`)
Amended by: [ADR-1067](1067-hold-a-program-lervo-does-not-read-until-the-rules-for-written-files-are-whole.md) (another checkout is looked at when a program ran there too; taken back by [ADR-1136](1136-let-a-program-lervo-does-not-read-run-while-rules-for-written-files-are-missing.md))
Related: [ADR-0860](0860-hold-a-shell-statement-lervo-does-not-model-as-a-possible-write-for-the-rules-for-editing.md), [ADR-0908](0908-check-a-file-against-the-rules-held-when-it-was-written.md)

## Context

ADR-0886 holds a commit until the session has the rules for every changed file, but it looks only at the checkout of the tool call's working directory. A commit made with `cd <another checkout> && git commit` or `git -C` was held for the commit's own rules, and the files it took there were not looked at. ADR-0886 names this limit and says no record shows it.

The transcripts of `axli` and `lervo`, installed builds up to 0.105.16, read on 2026-12-24, show how often it mattered. One count is one commit and one owner rule whose scope covers a file the commit changed.

| Where the `axli` commit ran           | Rule text in the context | Not in the context |
| ------------------------------------- | ------------------------ | ------------------ |
| The checkout of the working directory | 191                      | 0                  |
| Another checkout of the project       | 31                       | 32                 |

All 32 were commits in another checkout: 20 commits, 29 of the 32 by subagents. In `lervo` the count was 0 of 209, though 7 commits ran in another checkout. No transcript was found for 12 of 93 `axli` commits and 36 of 311 `lervo` commits, so they are outside the count. An earlier count of 72 of 249 missed one form of the delivery heading and blamed the answer's size limit; none of the 32 was traced to that limit. Whether a missing rule led to a broken rule was not measured.

## Decision

### Each commit is looked at where it runs

The adapter already reads the directory a statement runs in. For each commit of a call Lervo resolves that directory to one of four places:

| Place        | When                                                                                       | What holds the commit                              |
| ------------ | ------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `own`        | the session's checkout                                                                     | rules for the files it shows as changed (ADR-0886) |
| `checkout`   | another checkout whose manifest names the same project: a linked worktree or another clone | rules for the files that checkout shows as changed |
| `ungoverned` | another project, or no Lervo project                                                       | the commit's own rules only                        |
| `unknown`    | the directory does not exist yet, or its project cannot be read                            | every rule scoped to the edit action               |

The manifest's project ID decides, because the knowledge store is keyed by it. A call that commits in one place several times asks for it once. A possible write in the same command as an `ungoverned` commit is not held.

### What one command writes and commits elsewhere is read by the next call

Nothing can look between a write and a commit of one command. When such a command commits in another checkout, or in an `unknown` place, the session keeps `committedElsewhere`: the time and the directories. The next tool call looks there at once and brings the rules for the files committed or changed since, as context and never a denial. Rules that do not fit come with later calls. A denied call did not run, so it changes nothing here.

`Stop` looks there too. Each directory is looked at on its own, by the next call and by `Stop`: one that cannot be looked at hides nothing another shows.

### A look that fails is counted once

A failed look before the commit holds it for every rule for editing and counts one unchecked write. A later look that cannot see one or more of the directories counts one unchecked write and drops those directories, because their checkouts may be gone for good; the others stay until their rules are given. A turn that no `Stop` ended counts one at the next prompt.

## Measured effect

The added hook time was measured in process on this repository's checkouts, 100 runs each, load average 6. It is the added part, not the whole hook.

| Call                                              | p50     | p95     | max     |
| ------------------------------------------------- | ------- | ------- | ------- |
| Commit in the session's own checkout              | 49.3 ms | 55.3 ms | 65.2 ms |
| Commit in another checkout                        | 54.9 ms | 63.4 ms | 91.1 ms |
| Commit in a directory not made yet                | 0.1 ms  | 0.1 ms  | 0.2 ms  |
| The next call, after a write and commit elsewhere | 55.7 ms | 65.8 ms | 82.9 ms |

Before this change a commit in another checkout looked at the session's own checkout instead, so it paid about the first row. The next call's look is new.

From 2026-12-23T12:00Z to 2026-12-24T12:00Z, Claude transcripts hold 213 `axli` and 486 `lervo` calls with a commit. By the directories that still exist, 57 and 0 of them ran in another checkout of a Lervo project; 1 and 12 named a directory that is gone, so their place is unknown. These are the calls that can now be held or looked at again.

For the 32 missing rules, the added text is about 66,000 characters over the 20 commits, with each rule counted once per commit. A session that already received a rule does not get it again, and a checkout with more changed files than the commit takes can bring more rules, so the installed figure is unknown.

## Criteria and denominators

Measured over one full UTC day after install, `lervo` and `axli` apart, with the commits whose transcript is not found counted as unknown.

| Measure                                               | Denominator                                         | Before              | Target         |
| ----------------------------------------------------- | --------------------------------------------------- | ------------------- | -------------- |
| Rules not in the context when their file is committed | commits and rules whose scope covers a changed file | 32 of 254, 0 of 209 | 0              |
| Denied commits                                        | calls with a commit                                 | reported at install | reported       |
| Pre-tool hook time, p95                               | tool calls                                          | reported at install | 200 ms or less |

## Rejected alternatives

- **Raise the answer's size limit.** None of the 32 was traced to it.
- **Hold every commit in another directory for every rule for editing.** It brings rules that govern none of the files.
- **Take only linked worktrees.** A second clone reads the same knowledge store and has the same rules.
- **Look at every checkout of the project at each call.** The cost would grow with the number of worktrees.

## Consequences

- When one command writes and commits, the rules for its paths come after the commit, as ADR-0886 already says for the session's own checkout. The next call takes that look once here too; ADR-0886 counts the commands that still ran then.
- A commit in a directory only the shell knows is taken as the session's own: `cd "$DIR"`, `git -C "$DIR"`, `pushd <dir>`, and `(cd <dir> && git commit)`. No rule for that checkout's files comes, and nothing records the miss. A pattern count of the same day's calls finds 1 of 213 in `axli` and 23 of 486 in `lervo`; those read in `lervo` were mostly temporary repositories. `cd -- <dir>` is read as a directory named `--`, so it counts one unchecked write and brings no rule for the files.
- In an `unknown` place only rules scoped to the edit action hold the commit. A rule scoped by path alone comes with the next call, once the directory can be read.
- In 2 of the 32 the session already held the rule, so this decision alone does not reach 0. A subagent shared its session's record of delivered rules when this was decided; ADR-0941 gives it its own.
- An edit tool's write to a file in another checkout is not held at the write; the commit there is.
- A file another process committed in that checkout since then counts as the session's.
- `heldBefore` is kept only with `unprovenWrites`, so a file found through `committedElsewhere` alone is checked against what the session holds now.

## Verification

- `apps/cli/test/terminal-commit-checkouts.test.ts`: the four places from real checkouts, a link and a clone included; the files committed elsewhere since, beside a directory that is gone and a checkout Git cannot read.
- `apps/cli/test/terminal-shell-writes.test.ts`: the steps of a commit elsewhere, the next call's look, each failed look, and a directory that is gone beside one that answers.
- `apps/cli/test/terminal-knowledge-delivery.test.ts`: through the hook, a commit in a linked worktree is held until the rules arrive, and the next call brings them beside a commit in a directory that is gone.
- `apps/cli/test/terminal-turn-rules-stop.test.ts`: `Stop` counts a file committed elsewhere, a checkout that is gone alone and beside one that is there, and a failed look beside a found file; the next prompt counts one unchecked write.
