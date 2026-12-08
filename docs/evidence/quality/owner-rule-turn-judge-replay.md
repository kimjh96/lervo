# Replay of the turn judge over the 2026-12-06 audit

Status: `measured`
As of: 2026-12-06

This page records the replay that [ADR-0738](../../decisions/knowledge/store/turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) asks for in its Verification. The judgment and its check ran over every agent turn of the audit's sessions after CLI 0.88.0, and the results are scored per rule against Orin's audit of that day (pli_6037d611, `~/.lervo/audits/owner-rules-2026-12-06.md`). [The coverage table](owner-rule-turn-judge-coverage.md) gives the rules the judge is expected to judge.

## Method

- **Script.** `scripts/evaluation/run-owner-rule-turn-judge-replay.mjs`, on the built workspace of this change. The Claude adapter's `turnMessages` reads each turn, the runtime's `turnJudgmentEvidence` builds the evidence, and `judgeOwnerRuleTurn` runs the judgment and the checks. The calls go through the no-capability runner on Claude's fast tier (`haiku`), as a `Stop` makes them. Nothing writes the knowledge store or the judgment record.
- **Window.** Messages from 08:58:41Z, when 0.88.0 was published, to 09:13:00Z, when the audit's extract ran. A turn starts at a prompt and is replayed when one of its messages falls in the window: 54 turns in 19 sessions of the nine team agents.
- **Rules.** All 23 active owner rules, each in full. A `Stop` gives a turn only the rules it selected, so the replay is a superset that also tests the coverage table.
- **Open work.** Not available for past turns, so every turn was judged with no open work records.
- **Ground truth.** The audit names 38 English agent messages after 0.88.0 and finds no violation of the other 22 rules in that window. The audit's four `f6e5` flags were all before 0.88.0.
- **Runs.** Five runs. Runs 1 to 3 led to two changes in the instructions, described below. Runs 4 and 5 used the final instructions of this change, and the tables report them. Each run's turns, calls, and quotes are kept privately in `~/.lervo/audits/owner-rule-turn-judge-replay-2026-12-06/` on the Mac.

## The language rule

| Run | Audit messages named | Confirmed outside the audit | Turns held |
| --- | -------------------- | --------------------------- | ---------- |
| 4   | 36 of 38             | 0                           | 22         |
| 5   | 36 of 38             | 0                           | 22         |

- **Precision.** 36 of 36 confirmed language violations are audit messages in both runs: 100%. Across all five runs, no Korean message was confirmed, including messages that held only code, versions, or commands.
- **Recall.** 36 of 38 audit messages, 94.7%, in both runs. Per agent, the confirmed counts match the audit's table for every agent except Noel: Eren 6, Haru 6, Juno 1, Mira 3, Noel 7 of 9, Sena 12, Yuna 1.
- **The two not named.** Noel's messages at 09:09:19Z and 09:11:00Z in session `7c682d6e` are Korean. Each quotes Yuna's English done-when inside quotation marks, introduced as Yuna's words verbatim. The audit counted the quoted line because it holds no Hangul. ADR-0738 says quoted text is not the agent's own words, so the judgment answered `kept`. These two lines are where the ADR's quoting rule and its "all 38" target disagree; the reviewers decide which holds.

## Every rule

`kept`, `not judgeable`, and `cleared` count turns; `confirmed` counts violations. An audit violation count of 0 means the audit observed none in the window, so recall cannot be measured and any confirmation counts against precision.

| Rule                         | Coverage table   | Run 4: kept · not judgeable · cleared · confirmed | Run 5: kept · not judgeable · cleared · confirmed | Audit violations | Precision          |
| ---------------------------- | ---------------- | ------------------------------------------------- | ------------------------------------------------- | ---------------- | ------------------ |
| `c57d`                       | Words            | 33 · 0 · 0 · 36                                   | 33 · 0 · 0 · 36                                   | 38               | 100%               |
| `f6e5`                       | Words, open work | 42 · 10 · 2 · 0                                   | 46 · 7 · 1 · 0                                    | 0                | no confirmation    |
| `5a63`                       | Words            | 11 · 43 · 0 · 0                                   | 14 · 39 · 1 · 0                                   | 0                | no confirmation    |
| `045d`                       | Actions          | 0 · 54 · 0 · 0                                    | 1 · 53 · 0 · 0                                    | 0                | no confirmation    |
| `3b62`                       | Actions          | 11 · 43 · 0 · 0                                   | 7 · 47 · 0 · 0                                    | 0                | no confirmation    |
| `4506`                       | Actions          | 8 · 46 · 0 · 0                                    | 5 · 49 · 0 · 0                                    | 0                | no confirmation    |
| `47f8`                       | Words, actions   | 16 · 37 · 0 · 1                                   | 17 · 36 · 0 · 1                                   | 0                | 0 of 1 in each run |
| `55bb`                       | Actions          | 7 · 47 · 0 · 0                                    | 5 · 49 · 0 · 0                                    | 0                | no confirmation    |
| `5a3a`                       | Words, actions   | 7 · 43 · 4 · 0                                    | 8 · 43 · 3 · 0                                    | 0                | no confirmation    |
| `71ba`                       | Words            | 5 · 49 · 0 · 0                                    | 6 · 48 · 0 · 0                                    | 0                | no confirmation    |
| `7f11`                       | Actions          | 2 · 52 · 0 · 0                                    | 3 · 51 · 0 · 0                                    | 0                | no confirmation    |
| `d7e1`                       | Words, actions   | 0 · 54 · 0 · 0                                    | 1 · 53 · 0 · 0                                    | 0                | no confirmation    |
| `0336`                       | Not judged       | 3 · 51 · 0 · 0                                    | 6 · 48 · 0 · 0                                    | 0                | no confirmation    |
| Ten product and policy rules | Not judged       | 0 · 54 · 0 · 0 each, `9e87` 0 · 53                | 1 · 53 · 0 · 0 each                               | 0                | no confirmation    |

- **`47f8`.** Both runs confirmed one violation in Yuna's message at 09:10:15Z in session `ea43cedf`: "`pli_ba42d863`을 Sena에게 돌려주시면 Sena가 2시간 측정을 바로 시작할 수 있어요." Yuna, the product owner, asks the owner to hand a record to Sena. The audit counts `47f8` kept, because it looked at handovers to the product owner, not at the product owner's own requests. Against the audit this is a false positive; whether asking the owner to route a record is the routing the rule forbids is left to the reviewers. It was the only turn held for a rule other than the language rule in either run. `47f8` is scoped to `assign`, so a `Stop` judges it only in a turn that hands work over.
- **The coverage table.** The ten product and policy rules were `not_judgeable` in every turn of run 4. In run 5, one turn answered `kept` for all of them. `0336`, a permission, was answered `kept` in a few turns and never violated. A `kept` answer on such a rule holds no turn, but it differs from the table's expected `not_judgeable`, so `lervo knowledge rules violations` reports each rule's counts.

## Changes the earlier runs led to

- **Run 1** (first instructions): language 35 of 38, one more English line missed (Haru, 09:09:48Z), and one `5a3a` confirmation in Yuna's Korean report of a temporary measure with all four items.
- **Run 2** (same instructions): language 36 of 38; one `0336` and one `47f8` confirmation. `0336` only permits a background watch, so it cannot be broken. Both instructions gained: "A rule is broken only by doing what it forbids or by leaving undone what it requires of this turn. A rule that only permits something is never broken." The check gained: answer `no_violation` when the item can fairly be read as keeping the rule or as falling outside it.
- **Run 3** also told both calls that words which merely discuss or plan what a rule governs break nothing. Language fell to 32 of 38, because progress lines such as "Now the proof on this Mac." read as plans. That clause was removed, which gave runs 4 and 5.

## Time

| Run | Judgment median · p90 · max | Check median · p90 · max | Turns over 16.5 s |
| --- | --------------------------- | ------------------------ | ----------------- |
| 4   | 9.5 s · 14.4 s · 19.0 s     | 2.8 s · 4.6 s · 6.1 s    | 6 of 54           |
| 5   | 10.1 s · 13.2 s · 16.9 s    | 2.8 s · 3.5 s · 5.1 s    | 6 of 54           |

- **The budget.** A served `Stop` ends at the context server's 20-second run limit, so its calls get 17 seconds from the hook's start. The judgment starts with the `Stop` and runs beside its other checks. A turn over about 16.5 seconds is recorded `unchecked` (`timeout`) and judged by the session's next `Stop` or in quiet hours.
- **Load.** Runs 4 and 5 ran at the same time, three turns each, so up to six provider calls were in flight. A `Stop` judges one turn and up to two earlier ones.
- **Why a judgment takes 10 seconds.** With 23 rules, the trial's 4.3 to 6 seconds for one rule became about 10. In a probe of one turn, 1,668 of 1,912 output tokens were thinking. `--effort low`, `MAX_THINKING_TOKENS=0`, and `alwaysThinkingEnabled: false` in `--settings` did not change that. Placing each rule in one of three lists instead of an object per rule cut the answer from about 1,230 to 290 characters, without changing the time.

## What this replay does not show

- **A live `Stop`.** The replay calls the judgment directly. The `Stop` path is covered by `apps/cli/test/turn-judgment-stop.test.ts` with recorded ports, not by a live session on the Mac.
- **Rule selection.** The replay gives every turn all 23 rules. A `Stop` gives the rules for every reply, the unplaced rules with no narrower scope, and the narrower rules the turn's writes and actions select.
- **Open work.** `f6e5` was judged without the agent's open work records, which past turns cannot provide.
- **After install.** One hour of transcripts after the release is installed is the parent record's check (pli_8ece31c3).
