# ADR-1156: Judge a commit where the turn made it, and count the ones no check looked at

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0968](../turn-judgment/0968-judge-what-a-commit-wrote-and-send-its-breaks-back.md) (which checkouts are looked at, what a first look judges, and what the report counts), [ADR-1123](1123-follow-a-break-of-committed-text-where-its-agent-went.md) (which session keeps a checkout where a check found a break), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Related: [ADR-0913](../../../execution/grounding/0913-note-the-checkouts-a-turn-reaches-as-its-calls-run.md) (the notes this reads, which now say where a call was to commit), [ADR-0936](../call-acts/0936-look-at-the-checkout-a-commit-runs-in.md), pli_1448c8b201e713e183b3ea38, pli_660604cbffeebdba0fcff110

## Context

ADR-0968 judges what a commit wrote. It looks at the checkout a session's shell stands in, once a call there has been answered. Its record was compared with Git's own log of `HEAD` in every checkout, on the installed CLI, from 2026-12-29T00:00Z to 2026-12-30T20:30Z:

| Project | Commits made | Judged | Dropped by the record's bound | In no record |
| ------- | ------------ | ------ | ----------------------------- | ------------ |
| first   | 833          | 689    | 141                           | 3            |
| second  | 373          | 315    | 0                             | 58           |

Commits of checkouts that were removed are not in the table: Git still names 7 and 6 in the logs of their branches, and whether they were judged is unknown.

- **Cause: the commit was made in a checkout where the shell did not stand.** An agent of the second project keeps several worktrees and commits with `cd <worktree> && git commit`. No later call may run there. Of 57 of the 58, a shell call that made the commit was found for 27, and 23 of those ran from another checkout. For 30 no call was found; a script that runs apart from the session may have made them, which was not confirmed.
- **A first look hid the commit for good.** When a later call did run in that checkout, the check saw it for the first time and took everything there for old.
- **The report said nothing of it.** `lervo knowledge rules violations` showed 0 commits waiting, because it counts only commits that are in a record.
- For 37 of the 57, more than half of the added lines were in no judged commit. In 12 every added line was also in one, as when work is rebased.

## Decision

- **A turn's end also looks where the turn's calls reached.** Before each call runs, ADR-0913 already notes every checkout the call may change, such as the one a `cd` or a `git -C` names. After the answer of a `Stop`, the check of new commits runs in each of those, beside the session's own checkout and those with breaks to follow (`apps/cli/src/written-text-stop.ts`, `apps/cli/src/written-reached-checkouts.ts`). The notes of the turn before are read as well, for a command that committed after its turn had ended.
- **A break is asked of who committed, not of who passed.** The note says whether a call was to commit in the checkout. A turn that only named a file there, or ran a program on it, still has the commits judged, but its session is not asked about their breaks. They wait for the next call that runs there, and a session that did commit there follows them from its own turn's end, whichever session's check found them. An agent writes only in its own worktree, so asking the other one would have it correct text it may not touch, and the author would never hear.
- **A first look judges what was committed since any session reached the checkout.** The time is the earliest in the kept notes of all sessions, not only of the one that looks, so a session without a note that looks first does not make another's commits old. The note's time comes before the command that commits. What the checkout held before it stays old, and a checkout no note names is looked at as before. A prompt of any session renames its notes while such a look reads them, so the look lists the folder twice and reads the running turns' notes before the ended ones (`apps/cli/src/terminal-turn-reached-checkouts.ts`). Read at once, a note could be missed under both names, and a commit was then taken for old without a word.
- **The report counts what no record holds.** It compares Git's log of `HEAD` in each checkout with the records, and prints the number of commits, the number of checkouts, and how many could not be read (`apps/cli/src/written-unjudged-commits.ts`, `apps/cli/src/written-break-report.ts`). It counts commits of anyone, a person's included, since Git does not say who made one. Commits a full record dropped stay in that record's own count.
- No tool call waits longer, and nothing new is kept.

## Failure meaning

- Notes that cannot be read add no checkout to a turn's end, and the hook's error output says `written_breaks_unsettled`; so it does when the breaks another check found cannot be followed. A first look that finds any session's notes unreadable, since those may name the checkout, ends without a record, so no commit is taken for old. Commits missed that way are in the report's count.
- A check that cannot go on says so on the hook's error output, with the failure's own code after its own, as in `written_commits_unchecked (reached_notes_damaged)`. The review of the answers to earlier breaks says `written_answers_unreviewed` ([ADR-1020](../turn-judgment/1020-review-what-an-agent-answers-for-a-break-of-committed-text.md)). After a served hook's answer the host's log keeps those codes alone. The words say that a later look tries again. A folder that is in no Lervo project has nothing to check, and nothing is said.
- When Git cannot list the commits at a first look, no record is written, so the next look is again a first one.
- When Git cannot list the checkouts, the report says that the number is unknown, with the code `written_checkouts_unlisted`. A checkout whose log cannot be read is counted as not read, never as having none.

## Cost

The count is made only when someone runs the report. Git is asked only of the checkouts whose `HEAD` moved in the period, as the last line of each log tells, so the cost follows what changed. For a worktree at rest the end of one file is read. For two days with commits in 32 checkouts it took 2.2 to 2.7 s in the second project; asking Git of all its 560 worktrees had taken 4.8 to 6.4 s. In the first project it took 0.2 to 0.3 s. The load average was between 27 and 45. The whole command had taken 100 s with the slower count and 110 s without any, one run each, in the second project; why it is that slow was not looked into here.

A commit found this way costs the same model calls as any other judged commit. At the rate above that is about one more for every five or six the second project had judged.

## Rejected alternatives

- **Looking at every worktree of the repository at a turn's end.** It would cost a read for each of 560, and would ask one agent about another's commits (ADR-0913 gives the same reason).
- **A Git hook that reports each commit.** The second project has its own hook directory, and Lervo leaves a user-owned hook alone.
- **Reading commands for the scripts they start.** It would grow with every new way to commit.

## Side effects and limits

- In a checkout where two sessions both stand, or both committed, either may be asked about the other's commit. ADR-0968 already has this for a shared checkout, since Git does not say which session made a commit.
- A session that commits elsewhere through a script no call names as a commit is not asked about its breaks there. They are told to the next call that runs there; where none does, the report lists them as `undelivered`.
- A commit made by a script in a checkout no call named, or in a directory only the shell knows, as in `cd "$X"`, is still not judged. The report counts it.
- Notes keep the running turn and the one before, for a day. A commit older than every kept note is still old at a first look.
- The two listings make a missed note rarer and do not rule it out. While four files of 300 were renamed without a pause, one listing left a name out in 616 of 4,339 looks, and two in a row in 50 of 1,881. Of 44 files, as many as this repository's folder held, neither left one out in 5,701 and 3,101 looks. A prompt renames a file once, so a second miss takes another rename of the same session within the look.
- While a note stays damaged, every look at a checkout without a record says so again, one line each, until that session's later prompts replace the note or it is a day old.
- A commit made in the same second as the note may have come before it, since Git's log keeps whole seconds.

## Verification

- `apps/cli/test/written-session-checkouts.test.ts`: a command commits in another worktree and no call runs there, and the turn's end judges it; a first call that comes after the commit judges that commit and not the older one; damaged notes are said. A session that passed and ended first is asked nothing, and the one that committed is told by its next call there, or follows the break after it left; a look by a session without notes keeps the commit new.
- `apps/cli/test/terminal-turn-reached-checkouts.test.ts`: a commit noted apart from other calls, and the earliest note of any session.
- `apps/cli/test/terminal-turn-reached-renames.test.ts`: notes renamed after they were listed, just before either name is opened, and left out by one listing.
- `apps/cli/test/written-check-stopped.test.ts`: a check that could not go on, said after a turn's end and after a served call, for the commits and the answers apart, and not for a folder of no project.
- `apps/cli/test/written-check.test.ts`: the first look with a note, with a Git that gives no answer, and with notes that cannot be read.
- `apps/cli/test/written-unjudged-commits.test.ts` and `apps/cli/test/written-break-report.test.ts`: the count, a full record, a checkout at rest whose log was written anew, one that cannot be read, and the words.
- The count from source gave 61 and 3 commits for the second and the first project from 2026-12-29T00:00Z on, the same as a separate script that read the logs.
- After install, count one day of the second project again beside 58 of 373, with the tokens of the check and the breaks that were asked of an agent that did not make the commit.
