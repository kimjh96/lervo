# ADR-1153: Judge output by the use of each directory, not of the place around it

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0888](0888-bound-what-tools-can-make-again-in-resting-places.md) (decisions 3, 4, 5, and 8), [ADR-0926](0926-know-output-its-tool-could-not-mark.md) (the consequence that a pass learns only from resting places), [ADR-1122](1122-bound-what-tools-can-make-again-in-the-files-of-closed-worktrees.md) (decision 1: built output of a worktree in use shares the bound too, and goes only after all output at rest, whatever it rested)
Related: [ADR-0964](0964-close-the-worktrees-agents-made-inside-their-places.md), [closing](../../../../specifications/knowledge/work-records/closing.md)

## Context

ADR-0888 keeps what tools can make again in resting places within 10 GiB. On 2026-12-30 the owner's Mac had about 11 GiB of disk left, and the passes of the installed product found less than 10 GiB to bound. Two causes hid the rest:

- **A place was one unit.** It was the agent's worktree with every worktree inside it, and one process or one recent write anywhere in it kept all of it out of the bound. An agent keeps one place for weeks and makes worktrees inside it, so the largest places never rested.
- **Git's housekeeping counted as use.** The time of the `HEAD` log file was taken for the last move of `HEAD`. `git gc` rewrites that file in every worktree of a repository, so all of them looked used at once.

## Decision

1. **Each directory is judged by its own last use.** A place that is in use no longer keeps its output out of the bound. ADR-0888 still decides which places are looked at, the bound, and the 6 hours of rest; ADR-0888 and ADR-0926 still decide what counts as output.
2. **How a directory is used depends on how it was made.**
   - **Installed:** a `node_modules` its installer marked, or a Python environment, which every tool marks with `pyvenv.cfg` (PEP 405). Whoever works with it only reads it, so its own files say nothing. Its use is the latest use of the worktree right around it and of every worktree that reaches it through a link.
   - **Built:** everything else that is output. The tool that uses it writes into it, so the newest change of any file or directory inside is its last use. That is the time of the change (`ctime`), because a copied or unpacked file keeps an older time of writing.
3. **A worktree is used by its own signs, not by those of the worktrees around or inside it.** They are those of ADR-0888: the launch and coordination records, for the place's own worktree only, Git's index, `HEAD`, and the top of each output directory. The last line of the `HEAD` log says when `HEAD` moved. The file's own time stands in only when that line does not read.
4. **Links are looked for in every registered worktree of the host's repositories,** also in the owner's own checkout, where nothing ever goes. A link counts when Git does not track it, ignored or not, and leads to the directory, into it, or to a directory around it. While one worktree of a repository does not read, nobody knows where its links lead, so nothing installed in that repository goes. One that was removed since the pass listed it has none.
5. **A process keeps a directory when it works inside, has a file in it open, or was started with a path in it.** For an installed directory this is asked of each worktree of decision 2. The program of a Python environment is itself a link out of it, so the open files of a running one do not name the environment. The arguments do, and so does the start environment, where a shell activated it. Lervo reads both from the process table, keeps them in memory for that one question, and writes them nowhere, because they can hold secrets.
6. **Output of worktrees at rest goes first, at rest longest first.** Only when that is not enough does built output go from a worktree somebody works in, the largest directory first, so that as few as possible are missed there.
7. **Each directory is looked at again right before it goes:** its mark, its last use, whether another repository is inside, and the processes.
8. **What does not read is counted as `unread`, never as unused or in use.** In the log, `inUse` and `recent` now count directories, and `restsAt` is when the first recent directory can have rested.

`apps/cli/src/worktree-use.ts` owns when something was last used and where links lead, `apps/cli/src/process-directories.ts` which directories processes use, `apps/cli/src/process-arguments.ts` what they were started with, `apps/cli/src/output-contents.ts` what a look inside finds, `apps/cli/src/agent-places.ts` which places of the host are looked at, and `apps/cli/src/resting-output.ts` what goes and in which order. `apps/cli/src/resting-output-host.ts` gives it the host's Git, files, and processes.

## Measured before the change

Both versions ran read only on the owner's Mac on 2026-12-30, with every write refused. Sizes are allocated blocks, with a file of several names counted once in each directory.

| Counted under the bound | Before, 18:17Z | After, 20:06Z |
| ----------------------- | -------------- | ------------- |
| Size                    | 8.2 GiB        | 108.4 GiB     |
| Directories             | 75             | 1,788         |

- 856 directories were in use and 408 had been used within 6 hours. Neither is in the table, and nothing was unread.
- 34 links from other worktrees led to 5 installed directories that rested by their own worktree. 4 of the links stood in a worktree outside every place. An earlier version of this change did not follow them, and would have cleared environments that worktrees in use shared. The review found that.
- An earlier version, without decisions 4 and 5, was asked at 18:11Z what would go to reach the bound: 1,066 of 1,808 directories. 1,065 stood in worktrees at rest and held 96.3 GiB; one, a `target` of 2.75 GiB, stood in a worktree in use.
- An ordinary pass of that version, with those 1,066 left out, took 74 s of processor time and 187 s in all; the old one took 14 s and 28 s. The look at links adds one Git listing for each worktree. A whole first look of this version took 165 s of processor time and 390 s in all, against 140 s and 353 s. The Mac was busy: its load average was 34 to 58.
- The cost is accepted: the pass looks at about 900 worktrees where the old one skipped most, it runs at the lowest priority, and at most once an hour. It falls as finished worktrees close (ADR-0964).

What the installed product frees is still to be measured (`pli_78e70ec3b183aa4a2b7ba7ed`).

## Alternatives

- **Judge each worktree instead of each directory.** Built output of a worktree somebody has worked in for days would still never count.
- **Judge an environment by its own files.** Reading leaves no trace in them, so the environment of a running agent would look unused since the day it was installed.
- **Keep every environment in a place where any process works.** That is the old rule for installed output. The agents of the largest places always work, so their unused environments, about 35 GiB, would never count.
- **The time of the last access.** macOS does not keep it up to date for every read, and a search through the files changes it.
- **A shorter rest or a smaller bound.** Neither reaches a place that never rests.
- **A list of tools or directory names.** ADR-0926 gives the reasons against it.

## Consequences

- The first pass after the install clears about 100 GiB. A pass stops after 30 minutes, and the next goes on within about an hour.
- **Reading built output is not seen.** An agent that only runs what was built, such as a package's `dist`, more than 6 hours after the last build can lose it and has to build again. Decision 6 makes such output the last to go, and small directories the last of those.
- **Some users of an environment do not show:** a link inside a directory Git ignores whole, a link outside every registered worktree, a link in a worktree that is not at the path Git knows, because someone moved it by hand or its disk is not connected, and a process that hides what it was started with, such as one of another user. What they lose can be installed again.
- **Four more cases were seen in review** (`pli_794ffebe`). In the first three an environment in use can go, and can be installed again:
  - macOS does not show the environment of its own shells, and shows no variable that was set after a process started. An environment that only such a shell names, outside its worktree, looks unused.
  - A link made between the first look and the look right before the removal is not seen. That second look asks again for the processes, not for new links.
  - Git leaves a worktree out of its list when it cannot read `.git/worktrees/<name>`. The links of that worktree are then not followed and `unread` stays 0, so decision 4 does not hold there.
  - A link that leads to itself counts as `unread`. Nothing installed in that repository goes until the link is gone.
- The first build or install in a cleared directory runs again in full.
- Sizes are allocated blocks. Where files share blocks between copies, less disk comes free.
- Output that no tag covers stays, however large. In one project these were 51 `target` directories with 16.0 GiB on 2026-12-30.

## Verification

`apps/cli/test/resting-output-host.test.ts` runs a whole pass over real worktrees: which output goes, which stays, and what is counted as in use, recent, or unread. `apps/cli/test/resting-output.test.ts` covers the order and the bound, and that a worktree removed during a pass holds nothing back while one that does not read still does. `apps/cli/test/inner-worktrees.test.ts` covers worktrees inside another.
