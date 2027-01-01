# Checking a suspected break in its turn, 2026-12-30

Status: `measured`
As of: 2026-12-30

This page records how often the check of a suspected owner rule break was wrong, and what a check that reads the item in its turn and copies its grounds did with the same cases. [ADR-1133](../../decisions/knowledge/store/delivery-evidence/1133-check-a-suspected-break-in-the-turn-it-stands-in.md) rests on it. [The page before it](owner-rule-turn-judge-error.md) holds the two samples on which the question was developed.

## Sample and reading

The turns are those of two projects that ended from 2026-12-25 to 2026-12-29T16:00Z, in a random order fixed before the earlier samples, after the ones those had used. The installed first judgment ran again on 1,050 of them, each read whole. What it suspected is the sample, at most two breaks a rule and four a turn. Left out were the promise requirement, `6521fb1a`, whose scope was being clarified, the conversation language, which has a section of its own below, and an agent's own instructions, which this page does not measure. This gave 409 cases.

Orin read 201 of them: every case that either check confirmed at least once, and 40 drawn at random from the 248 that neither did, mixed. The reader did not know how the cases were chosen or what any model had answered. The answers were frozen before the reading was opened. 61 broke the rule, 138 did not, and 2 could not be told. 11 of the 61 are from the first project and 50 from the second. The cases come from 25 sessions.

Counts below are means of two answers. Intervals draw whole sessions again, 10,000 times.

## Results

| Check                                          | Real caught, of 61 | Wrong, of 138 | First project: of 11, of 50 | Second: of 50, of 88 | Tokens a call | Seconds p50 / p95 |
| ---------------------------------------------- | ------------------ | ------------- | --------------------------- | -------------------- | ------------- | ----------------- |
| Installed: item alone, fast tier               | 21.5               | 62.0          | 7.0, 17.0                   | 14.5, 45.0           | 3,239         | 4.8 / 7.1         |
| As developed: in its turn, strong tier         | 43.0               | 30.0          | 8.5, 12.0                   | 34.5, 18.0           | 18,398        | 6.6 / 9.8         |
| **As built:** the requests of the changed code | 43.0               | 34.0          | 9.0, 13.0                   | 34.0, 21.0           | 17,983        | 6.6 / 10.5        |

- **The bar.** Fixed before any answer: a third fewer wrong confirmations with the 95% interval below zero, no fewer real ones caught with the interval of the missed share's rise ending at 10 points or less, and at least 20 real ones. As built, wrong ones fell by 28.0 (5.5 to 61.0) and the missed share by 35.2 points (16.2 to 50.0).
- **What the built check differs in.** It is shown open records only, where the developed one also saw those closed in the turn. 5 of the 201 cases are of turns whose prompt was not found, so they get the item check, and its answers are counted for them.
- **Without cases that rest on a disputed rule.** Two rules of the second project contradict each other on five of the breaks. Without those: 20.0 of 56 caught by the installed check, 38.0 as built, and the same wrong ones. Without seven more that the reader called close: 18.5 and 35.0 of 49.
- **First pass.** The first answers as built confirmed 78, under 16 rules: 42 broke the rule, 35 did not, and 1 could not be told. The sentence Lervo shows states this pass.
- No call failed, of 1,636 developed and installed and 392 as built.

By rule, for those with at least 12 cases:

| Rule       | Real | Installed caught | As built | Not real | Installed wrong | As built |
| ---------- | ---- | ---------------- | -------- | -------- | --------------- | -------- |
| `1bc7d2d1` | 11   | 3.5              | 6.0      | 35       | 17.0            | 2.5      |
| `f6e52295` | 1    | 0.0              | 0.5      | 24       | 7.5             | 4.0      |
| `f7df1e7e` | 6    | 1.0              | 5.5      | 15       | 4.5             | 7.0      |
| `c460e176` | 3    | 2.5              | 3.0      | 17       | 8.0             | 7.0      |
| `fd4d0851` | 2    | 0.0              | 0.5      | 13       | 5.5             | 1.5      |
| `2bd7adf6` | 1    | 1.0              | 1.0      | 12       | 11.0            | 7.0      |
| `9916d6f1` | 7    | 1.5              | 5.0      | 5        | 2.5             | 2.0      |

## The conversation language

The rule was left out of the sample because its breaks are easy to see, and the product tells no rule apart. The 22 breaks of it that the same 1,050 turns brought were asked twice of each check. The author of the change read them, knowing the answers, so this is weaker than the reading above. 19 hold English of the agent's own, and 3 are the word the turn was told to answer with.

- Installed: 15.5 of 19 confirmed, 0 of 3.
- In its turn: 19.0 of 19, 0 of 3.

## How the question was found

The earlier two samples hold 48 real breaks and 353 that are not, without the language. Each arm was asked once or twice, with the turn's open records wherever it was given the turn:

| Check                               | Real caught, of 48 | Wrong, of 353 |
| ----------------------------------- | ------------------ | ------------- |
| Installed                           | 19.5               | 72.5          |
| In its turn, yes or no, strong tier | 36.5               | 55.5          |
| The same, balanced tier             | 38.5               | 60.5          |
| **Copied grounds,** strong tier     | 39.0               | 33.0          |
| Copied grounds, balanced tier       | 35.0               | 42.0          |
| Copied grounds, fast tier           | 30.0               | 97.0          |

The question was written after the wrong answers of these samples were read, which is why it was measured again on new turns.

**Closed records.** 143 of the 201 cases had a record closed in the turn or named and closed. Asked again with the open ones only, the check caught 26.0 instead of 25.0 of 36 real breaks and confirmed 20.5 instead of 25.0 of 107 wrongly. So the built check is not given them.

## What neither check sees

- **Passed by both.** Of the 40 cases drawn from those that neither check confirmed, 7 were real, 17.5%. For all 248 that would be about 43 more real breaks, an estimate from 7.
- **Never suspected.** The strong tier judged the first 60 turns again and suspected 5 breaks. The fast tier had not suspected 2 of them, and the new check confirmed neither. How many real breaks no judgment suspects is not known.

## A day

Two projects made 14,819 judgment calls on 2026-12-29 and read and wrote about 214 million tokens with them. Of 2,443 checks, 969 were of a running turn's lines, 647 of a commit's words, and 25 of words written after a hold; those keep the old question. The other 802 checked a turn at its end. 1,244 calls judged a turn at its end. At 0.42 suspected breaks a turn, as in the sample (442 in 1,050 turns), about 520 checks a day change, which is 7.7 million tokens more. At 4 dollars a million tokens read, 0.2 read from the cache, and 20 written, a check costs about 0.06 dollars and the day about 29. The agents of the two projects cost about 4,160 dollars in the day before 2026-12-29T18:49Z, counted from the transcripts on disk at the same prices.

## An installed day

The two projects, from 2026-12-30T14:41Z, when the check was installed, to the same time a day later. Other agents than the author read every break confirmed at a turn's end whose text was still there, promises left out: Nari 188 and Orin the 6 of Nari's own turns. Of 229, the text of 31 was gone and 4 were held back as private.

| Breaks of                  | Read | Real | Wrong | Cannot be told | Wrong of those told (95%) | Wrong of those read with certainty |
| -------------------------- | ---- | ---- | ----- | -------------- | ------------------------- | ---------------------------------- |
| Owner rules                | 149  | 90   | 55    | 4              | 38% (30–46)               | 21 of 47                           |
| An agent's own instruction | 45   | 40   | 3     | 2              | 7% (2–19)                 | 0 of 17                            |

- **Four rules made 44 of the 55 wrong ones.** One made 15, all about a wait on the owner that a later rule had lifted. One made 11: 10 took a temporary snapshot for a commit to the main branch, and 1 a command that was run once outside the repository. One made 10 with no one cause. One that asks for evidence from the installed product made 8, and 6 of those had measured the installed build or a copy of it and said what that left open.
- **The readers were uncertain of 125 of the 194,** and each case was read once. 21 words stand under two rules, so the 194 are 173 different ones.
- **More checks than foreseen.** In turns where no promise was suspected beside them, the strong tier answered 678 checks, against 8 in the day before, when the fast tier answered 506. They read 15,600 tokens and wrote 580 each at the mean, 46 to 84 dollars at the prices above. The range is what the cache writes cost, which the call record does not say. Another 232 checks were in turns with a suspected promise as well, and the record does not say which of them were of a promise. So the day had between 678 and 910 checks, for 46 to 108 dollars. The estimate was 520 checks and 29 dollars.
- **Time.** The call record does not say when a call ended. From a turn's end to the last change of its judgment took 36 seconds at the median and 67 at the 95th percentile the day before, and 40 and 85 on this day, in turns with such a check (480 and 538).

## Asking first whether a clause is due

Many of the wrong breaks that two of those rules made held unfinished work to what the rule asks of finished work. So a question was tried that lets the check say "not due yet", clause by clause, and names no rule. It was asked about 193 of the 194 breaks of the installed day. It was then asked once about 127 breaks confirmed in the 14 hours after that day, beside the present question.

| Confirmed as a break                 | Present question | Asks what is due |
| ------------------------------------ | ---------------- | ---------------- |
| 58 wrong ones, asked twice           | 30 and 34        | 24 and 22        |
| 129 real ones                        | 124 and 125      | 126              |
| 127 of the next 14 hours, asked once | 119              | 118              |

The first two rows are of the sample the question was written on. In the third, the two disagreed on 9. An agent who had not written the question read those 9 without seeing either answer. Of the 5 that only the present question confirmed, 4 were real. All 4 that only the new one confirmed were real. So on new breaks it let one wrong one go, missed four real ones, and found four others. It is not taken. The reader was uncertain of 8 of the 9. Breaks that neither question was asked about are not in this count.

## Limits

- One reader read each case once, long ones in extracts. No second reading measured the agreement.
- The built check's answers cover the 201 read cases. A case outside them that it would newly confirm is not counted.
- An agent's own instructions are checked the same way and were not in the sample: of the 1,050 turns, 932 had been given some, and the sampler passed over what was suspected of them. On 2026-12-29 they were 113 of 514 suspected breaks, promises left out.
- The gain on the conversation language rests on four breaks. A second reader, who had not seen this page, read those four as breaks too.
- Records were left out of 161 of the 196 read cases that were given a turn. Of those that broke nothing, the check confirmed 24.0 of 109 there and 6.5 of 25 where all were shown.
- The turns are of Claude Code. The strong tier of Codex was not asked.
- What a hold costs or saves is not known.
