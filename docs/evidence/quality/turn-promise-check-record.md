# Asking the check of a promise to name its record, 2026-12-30

Status: `measured`
As of: 2026-12-30

This page records how often the check of a promise ([ADR-0747](../../decisions/coordination/work-records/0747-hold-a-turn-whose-last-message-promises-work-no-record-covers.md)) was wrong, and what other ways to ask it did with the same words. [ADR-1131](../../decisions/coordination/work-records/promises/1131-let-the-check-of-a-promise-name-the-record-that-covers-it.md) rests on it. The [2026-12-06 replay](turn-promise-replay.md) measured the first text of the requirement.

## Samples and their reading

All words come from real turns of two projects. Each promise was read against the requirement and the records open when its turn ended. The readers were agents other than the one who built the samples, and they did not see any model's answer.

| Sample | What it holds                                                                                                                                                             | Read by                 | Real | Not real | Left out                   |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---- | -------- | -------------------------- |
| 1      | Every promise the installed check confirmed on 12-28 and 12-29 whose message could be read                                                                                | Nari (38) and Orin (53) | 10   | 63       | 3 the two readers split on |
| 2      | The same for 12-23 to 12-27                                                                                                                                               | Orin                    | 7    | 53       | 0                          |
| 3      | 12 promises a judgment named in 98 turns drawn at random, 52 it newly named in the turns of samples 1 and 2, and 40 sentences about later work that no judgment had named | Orin                    | 2    | 62       | The 40 sentences, 0 real   |
| 4      | Confirmed promises in none of the others, some from the app's store of a conversation                                                                                     | Orin                    | 3    | 14       | 0                          |

"Not real" holds words that are no promise and promises an open record covered. A record opened after the turn ended does not count, even seconds after.

## Methods

- **Installed.** The question as installed, on Claude's fast tier (`haiku`), with the agent's records of the turn's conversation.
- **Every conversation.** The same, with the agent's records of every conversation, as [ADR-1118](../../decisions/coordination/work-records/promises/1118-ask-a-promise-again-when-its-agent-has-opened-a-record-since.md) has it.
- **Newest.** The same question with the 40 records of the agent that changed last and those the message names.
- **Names the record.** A new question that asks for the record's ID, with the list of "newest". A promise counts as uncovered when no given record is named.
- **Named others.** The same, with every open record the message names, whoever holds it.

Each promise was asked one to three times by each method. The counts below are sums of the share of answers that said `violation`. No call failed.

## The check alone

On samples 1 and 2, 17 real and 116 not:

| Question             | Tier     | Real confirmed | Wrong confirmed | Mean tokens read |
| -------------------- | -------- | -------------- | --------------- | ---------------- |
| Installed            | fast     | 14.0           | 79.5            | 28,600           |
| Every conversation   | fast     | 15.0           | 70.0            | 37,100           |
| Newest               | fast     | 13.3           | 63.7            | 9,600            |
| Newest               | balanced | 10.0           | 27.7            | 9,600            |
| Newest               | strong   | 11.0           | 13.0            | 9,800            |
| Names the record     | fast     | 17.0           | 86.0            | 9,800            |
| Names the record     | balanced | 15.0           | 65.5            | 9,800            |
| **Names the record** | strong   | 17.0           | 48.5            | 9,700            |

The bar was written before the answers: fewer wrong ones than installed and no fewer real ones, over at least 20 real ones. "Names the record" on the strong tier met it on samples 1 and 2 except for the 20, so it was asked again with samples 3 and 4.

| Sample | Real | Installed | Names the record | Named others | Not real | Installed | Names the record | Named others |
| ------ | ---- | --------- | ---------------- | ------------ | -------- | --------- | ---------------- | ------------ |
| 1      | 10   | 8.5       | 10.0             | 10.0         | 63       | 43.0      | 19.0             | 17.0         |
| 2      | 7    | 5.5       | 7.0              | 7.0          | 53       | 36.5      | 29.5             | 19.5         |
| 3      | 2    | 1.5       | 2.0              | 2.0          | 62       | 26.8      | 17.5             | 8.0          |
| 4      | 3    | 1.5       | 2.0              | 2.0          | 14       | 10.5      | 2.5              | 2.0          |
| All    | 22   | 17.0      | 21.0             | 21.0         | 192      | 116.8     | 68.5             | 46.5         |

"Named others" came from reading what was still wrong. In samples 3 and 4, 72 named or confirmed promises had a covering record. Where the message named a record of the agent's own, the new question was wrong 0 times of 21. Where it named another agent's, it was wrong 10 times of 19, because the list did not hold it. "Named others" was asked where its list differs, 67 promises twice: wrong ones went from 26.0 to 4.0, and the 2 real ones stayed.

## The judgment and the check together

The judgment was run again on 134 turns of samples 1 and 2 and once on the 98 random turns, with the conversation's records as installed and with the "newest" list. A promise counts by the share of judgments that named it times the share of checks that confirmed it. 18 real and 169 not:

| Judgment reads | Check                         | Real | Wrong |
| -------------- | ----------------------------- | ---- | ----- |
| Conversation   | Installed                     | 11.7 | 70.1  |
| Conversation   | Names the record, strong tier | 13.2 | 44.9  |
| Newest         | Installed                     | 10.2 | 59.3  |
| Newest         | Names the record, strong tier | 11.3 | 47.2  |

- **This shorter list was not taken.** It read 20,500 tokens a call instead of 39,800, and lost real promises.
- **Most missed ones are missed by the judgment.** It named 11.7 of 16 real promises again on the turns it had named them in before.

## A bounded list for the judgment

[ADR-1138](../../decisions/coordination/work-records/promises/1138-give-the-turn-judgment-a-bounded-list-of-open-records.md) rests on this part. The "newest" list above takes its 40 records from every conversation. Here the 40 come from the turn's own conversation, with the older ones of it that the last message names. Only turns whose conversation had more than 40 open records were asked; for the others the request is the same.

| Turns                      | Turns | Answers | Tokens, every record | Tokens, bounded | Promises named | Breaks of other rules named | The same, confirmed over all turns |
| -------------------------- | ----- | ------- | -------------------- | --------------- | -------------- | --------------------------- | ---------------------------------- |
| Drawn at random (sample 3) | 68    | 408     | 64,290               | 20,840          | 0.064, 0.093   | 0.240, 0.162                | 2.3, 1.8                           |
| Of samples 1, 2, and 4     | 82    | 382     | 51,833               | 21,664          | 0.882, 0.918   | 0.416, 0.393                | 14.3, 17.2                         |
| Together                   | 150   | 790     | 57,481               | 21,290          | 0.511, 0.544   | 0.337, 0.288                | 16.6, 19.0                         |

Each pair is every record, then bounded.

- **Real promises.** 14 of the turns hold a promise read as real, among them 2 of sample 4 and 1 newly named in a turn of sample 1. The judgment named 10.0 of them again with every record and 10.6 with the bounded list, four to seven answers each. One of the 14, named 0 and 2 times of 7, has an older record that covers it; without it 10.0 and 10.3. Asked at the same time only, 10.0 and 10.8.
- **Confirmed breaks.** Each of the 109 other breaks that either list named was put to the product's check twice, and counts by the share that said `violation`. The difference for one turn is +0.016 (-0.019 to +0.051). The check confirmed 20 both times and 17 once; 72 were never confirmed.
- **The whole check.** For 147 of the turns, each of the 118 promises that either list named was put once to the check with the search, and to the check as it was. Confirmed: 58 and 73. By the turns' own rate of naming each promise, that is 0.350 a turn before, with every record and the old check, and 0.270 after; on the random turns 0.025 and 0.034. The search was asked first in every case, because every one of these agents had more than 40 open records of its own. It took 9 seconds at the median and read 20,000 tokens on average, 56,000 at most.
- **The bound of the search.** The search first read every older record: 36,000 tokens on average, 142,000 at most. The checks of these samples had named 58 records for a promise. By the time of their last change they stood between 1st and 146th of the agent's records, but for two at 464th and 465th in turns where a nearer record covered the same promise. So the search reads 160 beyond the check's 40. The 47 promises of agents with more than 200 records were then asked again, and their answers replace the first ones here: 43 the same, 2 newly confirmed, 2 newly cleared.
- **The search alone.** For 30 pairs of a promise and the record a check had named for it, the fast model was given the agent's whole list. It named the record among at most 10 for 29 pairs with titles and done-whens, and for 25 with titles alone.
- **When it was asked.** 112 answers about the real promises and 272 about the random turns were asked for both lists in the same hour. The other answers for every record are from the day before.
- **Price.** The `claude` command told the dollars of 8 calls. The dollars of the rest are worked out from their tokens at the same rates, 0.20 for a million input tokens and 0.53 for a million output tokens.
- **Left out.** Turns whose transcript is gone from the Mac: they were asked with no words of the turn in them.
- **No records at all.** Asked to name every promise with no record shown, on 120 turns, the judgment read 12,413 tokens and named 2.58 promises a turn where it had named 0.92.

## Other agents' records

[ADR-1198](../../decisions/coordination/work-records/promises/1198-read-other-agents-records-before-a-promise-is-confirmed.md) rests on this part, measured on 2026-12-31.

The sample is 55 promises the installed check had confirmed. 33 are of 12-30 and 12-31, read before: 21 with an open record and 12 without. 22 are all that it confirmed from 12-31 11:34Z on and whose message could be read. Nari read those without seeing any answer: 14 with a record, 7 without, 1 unknown. Each was given the records open when its turn ended.

Each cell is the share of answers that said `violation`, two for each promise:

| Way of asking                                                       | New, record | New, none | Older, record | Older, none |
| ------------------------------------------------------------------- | ----------- | --------- | ------------- | ----------- |
| As installed                                                        | 26 of 28    | 13 of 14  | 33 of 42      | 23 of 24    |
| With the 10 newest records of others                                | 25 of 28    | 13 of 14  | 22 of 42      | 23 of 24    |
| With a search of others' 160 newest before every check              | 19 of 28    | 13 of 14  | 23 of 42      | 22 of 24    |
| A second reading after a confirmation, its answer taken as it is    | 16 of 28    | 12 of 14  | 20 of 42      | 22 of 24    |
| The same, cleared only by a record the first reading had not (this) | 16 of 28    | 13 of 14  | 22 of 42      | 23 of 24    |
| A second reading of the new records alone                           | 15 of 28    | 12 of 14  | 16 of 42      | 19 of 24    |

- **The last row clears real breaks.** Most of its clearings say that the words are no promise, which the rule of the row above it would refuse. Two new promises with no record are not: another agent's similar record was taken to cover one in 4 of 5 answers and the other in 1 of 5.
- **The rule was then run as code.** 167 runs of `checkTurnPromise`, five for each promise without a record and two for the others. One ended because the search gave shortened IDs and one because a call failed. Real breaks: 89 of 94 confirmed by the first reading, and the same 89 at the end. With a record: 56 of 69 at first and 36 at the end. In 4 of the 20 clearings the check named another open record than the reader had.
- **Where the covering records stood.** 5 of the 14 new ones and 10 of the 21 older ones were another agent's and not in the check's list. By their last change they stood between 1st and 145th of the others' open records. 9 of the 14 new ones were in the list already, and the check read them differently.
- **Time and tokens.** Over 147 second readings the two added calls took 21 seconds at the median and 29 at the 95th percentile. The search read 33,000 tokens on average and the second check 14,000.
- **Constructed breaks.** Bora removed the covering record from 53 promises and kept the similar ones. The first reading confirmed 40, and the second cleared 6: 3 rightly, 2 wrongly in 5 of 5 repeats (c015, c034), and 1 in 1 of 5 (cn010). The same agent's similar record and loosely worded promises caused the two. The added time was 21.6 seconds at the median and 34.3 at most.
- **Not tested on words it was not chosen on.** The rule was chosen after the answers of the first five rows.

## Time and cost

| Check                         | Calls | Median | 95th percentile | Mean tokens read | Mean cost, dollars |
| ----------------------------- | ----- | ------ | --------------- | ---------------- | ------------------ |
| Installed                     | 522   | 6.3 s  | 12.2 s          | 28,600           | 0.003              |
| Names the record, strong tier | 514   | 5.4 s  | 8.2 s           | 9,700            | 0.044              |
| Named others, strong tier     | 134   | 3.4 s  | 7.2 s           | 12,200           | 0.053              |

The calls ran through the `claude` command three or four at a time, not inside a hook.

## Limits

- **One reader for most.** Two agents read 15 promises of sample 1, and one agent read every other, those of the part on other agents' records included. Orin marked 14 of the second sample, 15 of the third, and 9 of the fourth as unsure, among them the 3 real ones of the fourth.
- **Samples 1, 2, and 4 are what the installed check confirmed.** They cannot show what it wrongly let pass, and they favor the installed judgment. Sample 3 is the part not drawn that way, and no promise of its 98 random turns was real.
- **"Named others" was chosen on these answers.** No sample has tested it that did not also shape it.
- **Not measured.** An installed build, Codex, and a promise asked again with the records brought since.

The turns, records, labels, scripts, and answers stay on the owner's Mac in `~/.lervo/audits/juno/pli_011806c0/`, `~/.lervo/audits/orin/pli_011806c0/`, `~/.lervo/audits/nari/pli_cfe80925/`, `~/.lervo/audits/noel/pli_27bfc512/`, `~/.lervo/audits/juno/pli_499cd2e4/`, and `~/.lervo/audits/nari/pli_499cd2e4/`.
