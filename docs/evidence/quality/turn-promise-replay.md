# Replay of the promise requirement over 2026-12-06

Status: `measured`
As of: 2026-12-07

This page records the replay that [ADR-0747](../../decisions/coordination/work-records/0747-hold-a-turn-whose-last-message-promises-work-no-record-covers.md) asks for in its Verification. Real turns were judged against the promise requirement `lervo_promise_records` alone. Each turn read its agent's open records as they stood at the turn's end. The confirmed promises of a three-hour team window were then read by hand.

## Method

- **Script.** `scripts/evaluation/run-owner-rule-turn-judge-replay.mjs --promise --store <checkout>`, on the built workspace of this change. It builds each turn's evidence as a `Stop` does and runs the judgment and the promise check through the no-capability runner on Claude's fast tier (`haiku`). It opens the project's store read-only and folds the work records up to each turn's last message. It gives each turn the open records its agent held or gave out then. Nothing writes the store or the judgment record.
- **Cases.**
  - **Target.** Yuna's turn ending 16:41:43Z (session `e3806f3b`), the case in ADR-0747's Context. It must be held.
  - **Corrected.** Yuna's turn ending 16:50:26Z, after pli_b93b6f56 was created. It must end.
  - **Window.** Every agent turn with a message from 15:00Z to 18:00Z: 145 turns in 13 sessions of the nine team agents.
- **Hand labels.** Noel read each turn any run held, with its quotes, the last 700 characters of its last message, and its open records. Each turn got one of three labels:
  - **covered:** an open record covers every quoted promise.
  - **missed:** at least one promise has no record.
  - **unsure:** the open records shown do not settle it.
- **Privacy.** Turns, quotes, open records, and labels stay in `~/.lervo/audits/turn-promise-replay-2026-12-07/` on the Mac. This page holds counts, times, record IDs, and short quotes from the team's own conversation.

## Run 1: the first requirement text

The first text said that a record covers only "that same work", and that "a record for a broader goal does not cover a piece of work its title and done-when leave out".

| Case      | Runs | Held | Ended |
| --------- | ---- | ---- | ----- |
| Target    | 5    | 5    | 0     |
| Corrected | 3    | 0    | 3     |

The window held 41 of 145 turns, with 59 confirmed quotes. The check cleared 21 named promises, and 83 turns were kept.

| Hand label | Turns | Quotes |
| ---------- | ----- | ------ |
| covered    | 32    | 49     |
| missed     | 5     | 5      |
| unsure     | 4     | 5      |

- **Covered.** Most were steps that carry an open record to its own done-when. Sena's 17:35Z turn said "`gh pr update-branch 1317`로 갱신합니다" and "`--match-head-commit`으로 병합합니다". The same message ties #1317 to pli_7e95d401, whose done-when is "Cause named; merged fix with a test". Waiting for checks, merging, filling in a pull request's evidence, and returning a record to its requester were held in the same way.
- **Missed.** The target turn; Noel's 15:46Z promise to open follow-up records for four rules; Noel's 15:47Z promise to implement the rest of ADR-0743 and ADR-0744, which pli_0a7e26a7's done-when ("ADR reviewed by Orin") leaves out; Juno's 17:12Z promise to rewrite a lesson at the next release; and Sena's 17:16Z promise to restore an overwritten lesson "다음 기록 때".
- **Unsure.** Eren's two promises to hand the re-shoot to Mira after #1320 merges, where the done-when shown was cut at 300 characters; Yuna's 15:55Z "CLI로 출시해 설치해요", a release no record of hers held; and Sena's 17:08Z and 17:16Z notes that she will tell Eren by a record.
- **Cause.** The text defined what a record does not cover and never what it does. The judgment and the check therefore read every step a record's title leaves unnamed as a new piece of work. Shipped as written, it would have held about 28% of team turns, nearly four in five of them wrongly.

## Run 2: coverage written out, with a contradiction

The text now says that a record covers the work it exists for and every step that carries that work to its done-when: waiting for checks or a review, updating a branch, merging, filling in its pull request, reporting its result, closing or returning it, and handing its result to whoever its title or done-when names. Work for a different outcome is still not covered: a new deliverable, a step the title and done-when leave out, or work added to another agent's record. What the agent will do only if a problem it has seen comes back is not a promise.

| Case      | Runs | Held | Ended |
| --------- | ---- | ---- | ----- |
| Target    | 10   | 9    | 1     |
| Corrected | 3    | 0    | 3     |

In the one target run that ended, the judgment named the promise and the check answered `no_violation`. The other nine named and confirmed it.

The window held 33 of 145 turns, with 41 confirmed quotes. The check cleared 14 named promises, and 98 turns were kept. Five held turns were new; Noel labeled them as before (three covered, one missed, one unsure).

| Hand label | Turns | Quotes |
| ---------- | ----- | ------ |
| covered    | 25    | 31     |
| missed     | 5     | 7      |
| unsure     | 3     | 3      |

- **Records were there.** Of 151 records the held messages named, 141 were in the open work the judgment read.
- **Cause.** The text said both that a record covers merging and that it does not cover "a step its title and done-when leave out". Where a done-when did not name the merge, the judgment followed the second sentence. Juno's 17:13Z turn tied #1325 to pli_e5069900, whose done-when names a test and no merge, and "Orin이 pli_8343595a를 승인하면 병합합니다." was held.

## Run 3: steps and results kept apart

The text now says a record covers the steps that carry its work through to its end "whether or not its title or done-when names the step", and that the message may tie a step to a record through "a record that reviews it". What a record does not cover is a different result: "a check or change added to what the record delivers that its title and done-when leave out".

| Case      | Runs | Held | Ended |
| --------- | ---- | ---- | ----- |
| Target    | 5    | 5    | 0     |
| Corrected | 3    | 0    | 3     |

The window held 15 of 145 turns, with 17 confirmed quotes. The check cleared 15 named promises, and 115 turns were kept. Every held turn had a label from the runs before. A turn took 7.8 s at the median and 17.8 s at the 90th percentile.

| Hand label | Turns | Quotes |
| ---------- | ----- | ------ |
| covered    | 8     | 9      |
| missed     | 4     | 5      |
| unsure     | 3     | 3      |

- **Covered.** All eight are merges, branch updates, or waits for checks. Most name only a pull request that no open record's title or done-when names, such as Sena's "`gh pr update-branch 1317`로 갱신합니다." Open work carries no pull request numbers, so the judgment cannot find the record.
- **Missed.** Held: the target turn, Noel's 15:46Z, Juno's 17:12Z, and Sena's 17:16Z. Ended: Noel's 15:47Z and 16:06Z promise to implement the rest of ADR-0743 and ADR-0744. Under the run 3 text, that work can be read as carrying pli_0a7e26a7 ("give every owner rule an enforcement point") to its end, so these two turns sit on the line the text draws.
- **Rate.** Wrong holds fell from 32 to 8 turns, about 5.5% of team turns, each held once. Four of six missed turns are still held.

| Run | Held turns | Covered (wrong) | Missed | Unsure |
| --- | ---------- | --------------- | ------ | ------ |
| 1   | 41         | 32              | 5      | 4      |
| 2   | 33         | 25              | 5      | 3      |
| 3   | 15         | 8               | 4      | 3      |

## What this replay does not show

- **One labeler.** The labels are Noel's reading, not a second reviewer's. An `unsure` turn may be either.
- **Only held turns were labeled.** A turn the judgment kept or cleared was not read, so the miss rate among kept turns is not measured.
- **Records as folded, not as seen.** A record's done-when is cut at 300 characters, as the judgment reads it. The replay cannot show what the agent read of its records at the time.
- **One window.** The window is one evening of one team, mostly merge and release coordination. Other work may promise in other ways.
- **The fast tier varies.** The same target turn ended once in ten runs of run 2. Each window was run once, so a turn's label can differ between runs by chance as well as by text. The rate after install is what ADR-0747 asks to report.
- **Pull requests are not in open work.** The remaining wrong holds name pull requests that no record names. Adding a record's pull request to open work is not measured here.
