# ADR-1071: Judge a lesson again when its ground changes

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0726](../0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (decision 4, "Retire on evidence": one more way an entry goes dormant)
Amended by: [ADR-1087](1087-say-which-words-of-a-lesson-are-out-of-date.md) (decision 6: outdated words beside a useful part are marked, and an entry is compared with when its words were written), [ADR-1074](1074-bring-a-lesson-on-its-own-files-and-a-folders-lesson-again-only-at-a-write.md) (decision 6: a lesson's lines are read in its exact files)
Amended by: [ADR-1147](../../maintenance/cycle-observation/1147-judge-beside-the-cycles-in-a-process-of-its-own.md) (a pass runs in a process of its own beside the resident)
Related: [ADR-0973](0973-check-agents-memory-against-the-owner-rules-beside-the-cycles.md) (work beside the cycles), [ADR-0991](0991-let-the-check-against-canon-follow-its-answers.md) (the pace, used as it is), [ADR-1062](1062-ask-about-a-contradiction-alone-before-it-holds-an-entry.md) (two answers before an effect), [ADR-1079](1079-ask-about-an-entry-once-an-agent-reads-it.md) (only what an agent reads is asked about), [agent memory ground](../../../../specifications/knowledge/knowledge-store/agent-memory-ground.md), pli_4a0c24132e1ed71ff3ec7044

## Context

A lesson rests on work and on files. Both go on after it is written. ADR-0726 puts an entry to rest when every path it names is gone, when a revert undoes its commit, or when ten sessions received it and none acknowledged it. None of these sees a lesson whose file is still there and says something else now, or one that only reports a check that has since passed.

**How many are out of date.** Of the live entries whose text reached a session from 2026-12-27T12:00Z to 12-28T12:00Z, 60 were drawn at random in each of two projects and judged against the work and files they name, as those stood then:

| Project | Drawn from | States something no longer so | Only reports ended work | Out of date | 95% range (Wilson) |
| ------- | ---------- | ----------------------------- | ----------------------- | ----------- | ------------------ |
| lervo   | 1,532      | 3                             | 2                       | 5 of 60     | 3.6 to 18.1%       |
| second  | 1,133      | 3                             | 1                       | 4 of 60     | 2.6 to 15.9%       |

One stronger model made this judgment. An agent read the 9 entries found out of date and agreed with each. Nobody read the 111 kept ones, so how many it missed is unknown.

**The upkeep also looked at the wrong branch.** It read the default branch's copy on `origin`. In the second project, whose owner lands on the local branch without pushing, that copy was 20 days old, so deleted paths and reverts there were not seen.

## Decision

1. **The upkeep reads the branch work lands on.** That is the default branch's copy on `origin`, or the local branch when it holds commits that copy lacks, as every other step reads it (`baseBranchRef`).
2. **An entry's ground is what a program can compare:** the lines of its files around the names of code it uses, and whether the work records it names have ended. A program sees that these moved. It cannot see what that means, so all it does is open the entry for a question.
3. **Two things open an entry.** Lines that carried such a name when it was written, or when it was last judged, are not what they were. Or work it names ended. A file that changed elsewhere opens nothing, and neither do lines that first appear: they are often the entry's own work landing.
4. **Only what agents read is asked about.** An entry whose text reached no session, a dormant one, a held one, and a commitment are left alone. The one that reached a session last goes first.
5. **For moved lines, an entry is asked about at most once in seven days.** Work ends once, so that is asked about at once.
6. **Two separate answers put an entry to rest.** The question shows the entry, the work it names, the commits to its files since, and their lines that came or went since. The answer is `changed`, `over`, `keep`, or `unsure`, and the first two must name the path or record that shows it, with the words there. A program checks that the material holds them, and that a quoted line is not older than the entry. Most lessons are written before their own change lands, so the branch still holds the lines that change replaces, and those say nothing against the lesson. This compares lines and not commits, because a rebased commit never arrives under its own name. The answer also names what an agent could still use in other work: a cause, a trap, a way of checking. An answer that names such a part keeps the entry, whatever else in it is out of date. The first answer that rests an entry only raises a doubt. An answer that names nothing it was shown keeps the entry.
7. **Nothing is lost.** The entry goes dormant with the reason `outdated`, the verdict, and what showed it. `recall` still finds its text, the after-the-fact notice names it, and its agent wakes it by recording the subject again. The same words are then not judged again until their ground moves.
8. **It runs beside the cycles,** at the pace of ADR-0991 and into the host's one gap, under its own purpose `agent_memory_ground`. Its state is kept after every answer, holds digests and no line of a file, and says what was asked and what failed.

## What it is expected to do

**The question.** The shipped question, answer check, and two-answer rule ran on 2026-12-29 over three sets:

| Set                                                                        | Asked | Put to rest |
| -------------------------------------------------------------------------- | ----- | ----------- |
| The sample above, without one entry that was no longer live                | 119   | 8           |
| lervo entries whose own commit landed later, as the branch stood before it | 60    | 7           |
| The same 60, once their commit had landed                                  | 60    | 13          |

- Of the 9 entries the reference found out of date, it rests 4. It keeps the other 5, and in each of them the reference had also named a part of some use.
- It rests 4 that the reference kept. An agent read them: three report a finished review, and one a failed check. One of the three also holds a trap, which its decision record states as well.
- Before the commit had landed, all 7 rested as `over`: reports of work that is done. None rested as `changed`. In three made-up scenes of a fix that had not landed, 0 of 12 answers rested the entry; with the branch's lines as they stood, 12 of 12 had.

**When it asks.** Of the 120, 77 would be asked about under decision 3, among them all 9. Of the other 43, whose files at most changed elsewhere, none was out of date. So up to about 8% of such entries may be missed.

| Calls, without second answers             | lervo | second |
| ----------------------------------------- | ----- | ------ |
| First look, if any change of a file opens | 2,385 | 1,448  |
| First look, as decided                    | 1,348 | 756    |
| 7 days to 12-28, once a day at most       | 2,371 | 1,492  |
| 7 days to 12-28, as decided               | 1,342 | 566    |

These replay the entries that are live today, so a day with fewer entries counts low. They are an estimate, not a measured day.

**What a look costs.** Over 2,622 and 1,482 live entries, at load 30 to 40, writing nothing:

| Look                 | lervo           | second          |
| -------------------- | --------------- | --------------- |
| First, once          | 11.8 s, +180 MB | 15.9 s, +300 MB |
| After 10 merges      | 3.0 s, +135 MB  | 7.0 s, +200 MB  |
| Nothing landed since | under 0.2 s     | under 0.1 s     |

The memory is the peak over a process that already held 220 MB. It is highest where 50 entries name one file of 3.7 MB. Entries are read 20 at a time, which lowered it; splitting each file once for all of them did not.

## Consequences

- An entry with a part still of use stays in delivery with what is out of date in it. [ADR-1087](1087-say-which-words-of-a-lesson-are-out-of-date.md) marks those words.
- An entry can be out of date for up to seven days after an answer kept it, when a later change to its lines makes it so.
- A lesson that names no code and no work is not asked about. The other ways to rest still apply to it.
- A lesson recorded as its work ends is asked about once, soon after it first reaches a session.
- The check against canon, the comparison of decision records, and this now share one gap, so each may wait longer while the others are busy.
- Reverting the commit stops the questions. Entries already at rest stay so, and an earlier build reads their reason as an entry at rest.

## Alternatives

- **Rest every entry of which some part is no longer so.** Without the useful part, the same question rested 6 of the 9, and 17 of the 60 after landing. Among those were two notes that still hold: a tool that silently repeats a call, and a cancelled run that leaves a required check failed.
- **Rest an entry when its work ends or its file changes.** 68 of the 77 entries whose ground moved were still worth giving.
- **Ask about every entry on a schedule.** It makes more calls, most about ground that did not move.
- **One answer instead of two.** In two earlier runs of a like question, each run called one entry out of date that the other run and the reference kept.
- **A longer or no wait between questions.** Without the wait, the 7 days above take twice the calls.

## Verification

- `packages/repository-knowledge-runtime/test/agent-memory-ground.test.ts`: what opens an entry and what does not, the seven days to the second, two answers, a pass cut short, an overruled judgment, and a commit that is gone. A lesson written before its own change lands is not told that the old lines are gone, and is once they are. Ten planted defects each failed it.
- `packages/repository-knowledge/test/agent-memory-ground.test.ts`: the evidence check, the marked lines, the part still of use, and the names a text uses. Seven planted defects in the marked lines each failed one of the two.
- `packages/repository-knowledge-runtime/test/agent-memory-retire.test.ts`: a local branch ahead of its copy on `origin`.
- On the installed build, not measured yet: the share out of date in a new sample drawn the same way, the entries put to rest, `over` apart from `changed`, and how many of those an agent woke, the calls of one day, and how long the check against canon now waits. If agents wake more than 1 in 10 of the entries it rests, decision 6 is looked at again.
