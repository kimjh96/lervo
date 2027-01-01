# ADR-0968: Judge what a commit wrote and send its breaks back

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (what is judged), [ADR-0743](../0743-give-every-owner-rule-an-enforcement-point.md) (what reads a `review` point), [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md) (what a call is denied for), [ADR-0875](0875-record-each-judgment-calls-tokens-and-report-them-beside-the-agents.md) (the sources of a call), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Amended by: [ADR-1020](1020-review-what-an-agent-answers-for-a-break-of-committed-text.md) (what a told break asks for, what a turn's end does, and what became of a break), [ADR-1041](1041-tell-every-open-break-of-committed-text-in-one-denied-call.md) (one denial tells every open break), [ADR-1156](../delivery-evidence/1156-judge-a-commit-where-the-turn-made-it-and-count-the-ones-no-check-looked-at.md) (which checkouts are looked at, what a first look judges, and the count of commits no check looked at)
Amended by: [ADR-1123](../delivery-evidence/1123-follow-a-break-of-committed-text-where-its-agent-went.md) (a turn's end tells an undelivered break whose line stands, also away from its branch)
Related: [ADR-0808](../0808-stop-reading-command-text-in-owner-rule-denials.md), [ADR-0908](../call-acts/0908-check-a-file-against-the-rules-held-when-it-was-written.md), [ADR-0955](0955-ask-again-whether-a-rule-is-in-force-before-acting-on-its-break.md), pli_7b4e51a60350c7693d2fbc10

## Context

ADR-0908 followed 8 breaks of owner rules in files. All 8 rules had reached the agent before the commit, from 6 seconds to 20 minutes before it. One break was corrected and 7 were committed as written. Nothing told the agent.

Cause: no judgment reads what a turn writes to files.

- The turn judge and the line check read the agent's messages, its actions, and its work records. Their evidence leaves the written text out on purpose (`packages/repository-knowledge-runtime/src/owner-rule-turn-evidence.ts`).
- They judge the rules with a `turn_words` point, or a `tool_call` point that delivered the rule. On 2026-12-25, 38 of the 68 rules in force had `review` as their only point. No judgment in a turn reads those. They wait for a reviewer, after the turn.

## Decision

- **A commit is what is judged.** It is the point where the agent calls the text finished, and a checkout has few of them. A judgment for each edit would read text the agent is still changing, and call a model at every edit.
- **No tool call pays for it.** After a served hook has answered a tool call or a `Stop`, Lervo compares the checkout's `HEAD` with the one it last saw. When it has not moved, nothing else is read. When it has, the reflog names the commits made there; merges, rebases, and switches are left out. An amended commit gives the amendment only. A checkout seen for the first time has nothing judged.
- **The rules are those left to a review whose scope covers a file of the commit.** Each file is judged against its own rules, by the same selection that delivers a rule at an edit. A rule that covers every action, not files, is not judged here. No rule, file type, or language has its own handling.
- **A line the commit only moved is context, not written text.** A line counts as moved when the commit removes at least as many lines of its text as it adds, over all its files, with the space around the text left out. The judgment still reads it, but it can name no break there, and a file with no written line is not judged. When more are added than removed, some are copies. Which ones is not known, so all stay written. `movedLinesAsContext` in `packages/repository-knowledge/src/owner-rule-written-text.ts` decides this, and `apps/cli/src/written-commit-files.ts` gives it the whole commit.
- **One call finds, another confirms.** The first call names a rule, a file, a line, and the rule's words. A quote that is in no line the commit added, or rule words that are not in the rule, is dropped. A second call gets one rule, the file's diff, and the line, without the first call's reason, and answers `break`, `no_break`, or `cannot_tell`. Only `break` is recorded.
- **The balanced model does both.** See the measurement below. The words of a turn stay with the fast model.
- **The next tool call in that checkout is denied once.** The reason gives the rule, the file, the commit, the line, and why, for at most three breaks. It asks the agent to correct them in this turn, or to leave a line that breaks nothing and say why. The same call then runs. Nothing waits for approval. A subagent's call is never denied.
- **A break is asked about again before it is told.** A line already gone, or a rule the owner has ended, denies nothing.
- **A break belongs to the branch its commit was made on.** The branch is read from the reflog: the first checkout after the commit names the branch it left, and without one it is the branch checked out now. The branch checked out when the judgment ends says nothing, because an agent switches while the model reads: in 7 days of this repository's reflog, `HEAD` moved within 120 seconds of 307 of 1,479 commits to one that does not contain it. A break is looked for while its branch is checked out, and on any other `HEAD` that contains its commit: a branch started from it, or the one it was merged into. A commit made on a detached `HEAD` has only the second way. Elsewhere a missing line is unknown, not gone, so the break waits and nothing is told. A break already told is looked for on the tip of its branch instead ([ADR-1020](1020-review-what-an-agent-answers-for-a-break-of-committed-text.md)). What a commit contains never changes, so Git is asked once for each `HEAD`: the record keeps the `HEAD` and the waiting commits it does not contain, and later calls read that. An answer Git did not give is not kept.
- **The turn's end says what became of it.** A delivered break's line is looked for in its file: gone is `corrected_in_turn`, still there is `left`, and a line that goes later is `corrected_later`. `left` holds the breaks not corrected and the wrong findings the agent left alone. Lervo does not tell them apart.
- **What was not judged is counted.** At most 64 places are checked for one part of a commit; places named past that are counted as undecided, and the 64 keep their answers. A failed call's files are tried once more in a later check. After that they count as not read, as do a line too long for a call and a commit whose text or rules could not be read. A checkout whose new commits Git could not list keeps its place, and the report says so. A full record drops the breaks it is done with first, then those already told, then those never told, and counts what it dropped; the report gives those counts. `lervo knowledge rules violations` shows these beside the breaks.
- **The record is small and per checkout.** `.lervo/state/knowledge/written-breaks/` holds one host-private file (mode 0600) per checkout: at most 128 commits, 64 breaks, and 512 KiB, for at most 256 checkouts. A tool call reads its own checkout's file only, so its cost does not grow with history. The file holds the quoted line, the rule's text, and the path. Nothing of it leaves the host except the judgment's calls to the session's own provider, which already read the text.
- **Its calls are recorded** with the source `written_check` (ADR-0875). They belong to no turn, so the report does not count them as calls with an unknown turn.

## Measurement before the change

The judgment ran outside the product on 12 commits drawn at random from the 215 of 2026-12-24 (361,181 characters, 36 rules), and on the 5 commits that hold the 8 known breaks. Orin labeled the 12 commits without seeing any judgment: 9 breaks, 2 of them with high confidence, and 1 unknown.

|                                      | Fast model          | Balanced model     |
| ------------------------------------ | ------------------- | ------------------ |
| Breaks confirmed in the 12 commits   | 17                  | 15                 |
| Of Orin's 9 places, found            | 4                   | 4                  |
| Of the 2 with high confidence, found | 0                   | 0                  |
| Confirmed, not in Orin's list        | 10                  | 9                  |
| Of those, a break to Bora            | 1                   | 5                  |
| Of the 8 known breaks, found         | 3, then 1           | 4                  |
| Calls, failed calls                  | 69, 0               | 41, 0              |
| Time for all 12                      | 232 s               | 102 s              |
| Input and output tokens              | 689,450 and 135,976 | 456,584 and 33,620 |

The balanced model found as many of Orin's places and more of the known breaks, in less than half the time. Both miss more than half of what a reader finds. So a commit with nothing sent back is not a commit that keeps the rules, and a review still judges it. Bora read the 19 findings Orin did not list, among 8 places the judgment had cleared, without seeing which was which. With both readers, 11 of the balanced model's 15 findings are breaks and 4 are not; of the fast model's 17, 8 are and 9 are not. Of the 8 cleared places Bora called 1 a break.

Of 128 commits a turn could be named for, a tool call came at least 90 seconds later in the same turn in 110. For 122 commits no turn could be named, so their share is unknown.

## Moved lines

The diff is read without renames, so a line that left one file for another reads as removed and added. The first version judged every added line as written, and commits that split files got old lines back as new breaks. On 2026-12-27, 11 record files on one host held 314 breaks from 102 commits. The rule above makes 56 of them (18%) context and keeps 258. In `9cfbdc3fa`, which splits files, 1 of 14 breaks stays, and 268 of 1,656 added lines with text. This applied the rule to breaks already recorded; no model was called again, and no installed release was measured. Whether the 56 lines break their rules was not judged here.

## Time added to a hook

Measured from the source on one Mac at a load average of about 15, not in an installed release. With 256 checkouts on record (44 MB) and this checkout's record full (128 commits, 64 breaks, 173 KB), the delivery's look added 0.6 ms at p95 to a tool call that had nothing to deliver, over 200 calls; with this checkout alone on record it was 1.2 ms. A turn's end with nothing to look at took 0.5 ms at p95 over 100. After the answer, listing the day's commits from a log of 1,820 `HEAD` moves took 69 ms at the longest of 20. A call that delivers took 14.6 ms at p95 and 82.1 ms at most over 60, with 64 breaks waiting.
While a break waits away from its commit, the first version asked Git at every tool call, without an end. Keeping the answer for a `HEAD` removed that. Three rounds of 100 tool calls each, from the source, the versions in turn, at a load average of 18 to 25:

| Median and p95 of a call, by round | One break waiting                     | 64 breaks waiting                     |
| ---------------------------------- | ------------------------------------- | ------------------------------------- |
| Own branch only, Git never asked   | 0.8, 4.2; 0.4, 0.5; 0.4, 0.5 ms       | 2.7, 31.4; 0.6, 1.5; 0.5, 1.0 ms      |
| Git asked at every call            | 17.1, 24.7; 21.5, 37.8; 15.8, 21.3 ms | 20.0, 34.6; 22.4, 43.8; 16.5, 22.1 ms |
| Git asked once for each `HEAD`     | 0.7, 1.0; 1.1, 6.5; 1.3, 4.0 ms       | 1.0, 2.0; 1.0, 3.2; 1.5, 7.0 ms       |

The longest call of a round, 16 to 49 ms in the last row, includes the one that asks Git and writes the record.

With a full store the later calls gain and the first one pays. 256 checkouts were on record (47 MB) and this one held 128 commits and 64 waiting breaks (164 KB), over 20 moves of `HEAD` with 11 calls each, two rounds, at a load average of 16 to 22. A call at an unchanged `HEAD` went from 39.6 and 42.2 ms at p95 to 5.3 and 5.4 ms. The first call after a move went from 31.8 and 33.8 ms to 45.1 and 55.7 ms, because it also writes the record.

## Breaks on a branch the agent left

First a break was looked for on its own branch only. A review found three cases where nothing was told although the line stood in the checkout: the agent moved to a branch started from the commit before the judgment ended, moved after it, or merged the commit and stayed where it landed. In 7 days of this repository's reflogs, 324 of 1,509 commits were left for another branch within 120 seconds. For 216 the agent came back. Of the 108 others, a later `HEAD` contained the commit for 85, among the next 60 moves, and none did for 23. These are commits, not breaks. The 85 are now told; the 23 still wait, because a line missing from a checkout that never held it does not show a correction.

## Rejected alternatives

- **Judging at the edit, before it is written.** ADR-0908 delivers the rules there. A judgment there holds the edit for the time of a model call, 8 seconds at the median.
- **Refusing the commit.** The commit would wait for the judgment, and a wrong finding would need a way around it.
- **Holding the turn at its `Stop`.** The last commit's judgment is often not finished then. Its break goes to the next tool call in that checkout, which can be another turn's.
- **Checks for each rule in code.** They would cover the cases seen so far and no others.
- **Giving the 38 rules a `turn_words` point.** The turn judge still would not see the text.

## Side effects

- A commit someone else makes in the same checkout is judged too. A commit in another checkout is judged once a call runs there.
- A moved line that breaks a rule only by its new place, such as an import moved to a layer that must not have it, is not told. Neither is a file only renamed, or a line whose indent alone changed. A review still judges them.
- A line really written is not told when the commit removes the same text elsewhere. A line moved over two commits reads as written in the second.
- A turn that ends with a commit and is not followed by a call leaves its break undelivered. The report counts these.
- A line that also stands elsewhere in its file reads as still there after one of the two is corrected.
- A break stays undelivered while no checkout of its branch and no `HEAD` that contains its commit comes. That includes a commit amended or rebased away whose branch was renamed, or that was made detached. A squash merge does not contain it either.
- A commit Git no longer has is on no branch, so its missing line stays unknown ([ADR-1020](1020-review-what-an-agent-answers-for-a-break-of-committed-text.md)).
- A line committed again on the branch while its break is not told, or after it was told, is not recorded twice when the finding quotes it the same way. When the quote is cut differently, it denies one more call for that commit.
- A break waiting away from its own branch costs one Git call, bounded at 200 ms, and one write of the record each time `HEAD` moves. When Git does not answer, or `HEAD` cannot be read, the break waits and the next tool call asks again.
- A break ends where its line is first seen gone. One merged into `main` and corrected there before it was told reads as `gone_before_delivery`, and its own branch, where the line may still stand, is not told. The correction is in the later history, and telling the older branch would ask for the same change twice.
- The installed product has not been measured yet. The record's condition is there: breaks corrected, left, and wrong, with their denominators, tokens, and time, before and after.
