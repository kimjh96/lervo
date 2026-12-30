# ADR-1020: Review what an agent answers for a break of committed text

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0968](0968-judge-what-a-commit-wrote-and-send-its-breaks-back.md) (what a told break asks for, what a turn's end does, and what became of a break), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Amended by: [ADR-1041](1041-tell-every-open-break-of-committed-text-in-one-denied-call.md) (the command that names the breaks a text only counts), [ADR-1123](../delivery-evidence/1123-follow-a-break-of-committed-text-where-its-agent-went.md) (the end asks in other checkouts)
Related: [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md), [ADR-0955](0955-ask-again-whether-a-rule-is-in-force-before-acting-on-its-break.md), [the encapsulation convention](../../../../foundation/code-convention/encapsulation.md), pli_df357e76bbf6eb5c1d0c41eb

## Context

ADR-0968 denies one tool call for a confirmed break and asks the agent to correct the line, or to leave a line that breaks nothing and say why. On the first installed day 46 told breaks were recorded as `left`. Each was followed to the end of its turn and to `main`:

| What happened                                             | Breaks |
| --------------------------------------------------------- | ------ |
| The agent judged that the line breaks nothing and said so | 17     |
| It judged so and said nothing                             | 10     |
| It corrected the line, and Lervo still counted it as left | 9      |
| It put the correction off, or forgot it                   | 8      |
| The finding was wrong                                     | 1      |
| Unknown                                                   | 1      |

Nari read 15 of the 27 lines judged to break nothing without the agents' reasons: 12 break the rule and 3 could not be told. Many agents had answered that nearby code is written the same way.

Cause: a told break had no place for an answer. Lervo knew only whether the quoted words still stood in the file.

- The agent that wrote the text was the only judge of its own "this is no break". Nothing recorded that judgment and nothing looked at it again.
- A break was told once. One put off had no record that holds it.
- A line whose words were moved, or that also stands elsewhere in its file, read as not corrected.
- The judgment did not see the documents a rule names. The encapsulation convention lets a test read the source module it tests, and lines it allows were sent back.

## Decision

- **An agent answers a told break by its ID.** `lervo knowledge rules answer <break-id>` takes one of three answers: `--not-a-break <reason>`, `--corrected <how>`, or `--later <work record>`. `--see <path>` names a file that shows it, and `--rule <rule-id>` another owner rule it rests on. A corrected line needs no answer. The denial of ADR-0968 names the ID and the command. No answer waits for an approval, and none stops the agent.
- **An answer closes nothing by itself.** A later check reviews it in a provider session that did not write the text, with the balanced model and the source `written_check`. It gets the rule, the documents the rule names, the other rules the answer names, the file as it stands now, and the files the agent named. A file or document that could not be read, or is given in part, is named as such.
- **A decision rests on words.** It quotes the rule, a document the rule names, or another owner rule the answer names. A quote that is in none of these decides nothing and reads as `cannot_tell`. That other code is written the same way is no evidence. Code checks the quote, and reads no meaning.
- **A break that a review upholds is told once more,** with the review's reason. The same place can then be corrected or held by a work record. Once a review has refused `--not-a-break` for a break, it stays refused for it, whatever other answer is refused in between. A break upheld after `--corrected` or a changed line can still get one `--not-a-break`: no review has heard that reason yet.
- **A break left for later is held by an open work record.** The command refuses a record that is not open. When the record closes, or the project's ledger no longer holds it, and the line still stands, the break is told once more. Lervo looks at those records at most every 30 minutes.
- **A turn's first end is held for a break of which nothing was said.** It names at most ten, counts the rest, and gives the same ways to answer. A turn is held once for them. When nothing is said, the next turn's first end asks again. The line is looked for in the checkout, and on the tip of the break's own branch once the checkout has left that commit. A break neither can show is not asked about and stays unknown. When the look itself does not finish, the held end says `written_breaks_unchecked` with the kind of the failure, instead of ending as if nothing stood.
- **A line that changed is reviewed, not counted as left.** Lervo keeps the whole lines it told of. When one reads otherwise, or stands less often, although the quoted words still stand somewhere in the file, a review decides without waiting for the agent's word.
- **Every break has one state.** `left` is replaced by `unanswered`, `disputed` (answered, not yet decided), `cleared` (a review found no break), `postponed`, `reopened` (to be told once more), `undecided` (a review could not tell or could not be made), and `unseen` (the turn's end could not read the line in the checkout or on its branch). `lervo knowledge rules violations` counts each. An unknown is never counted as corrected or as cleared.
- **Reviews are bounded.** One check reviews at most four answers, and each at most twice. A record or a document that cannot be read leaves the answer waiting or `undecided`, with that name. A line that is gone, or a rule that has ended, needs no model call. When the work records of postponed breaks cannot be read, those breaks stay postponed, and `lervo knowledge rules violations` counts the checkouts where that is unknown, until the records are read or none of those breaks is due for a look.

## The review on known cases

The review ran outside the product on 41 places: the 27 lines the agents judged to break nothing, with their own reasons, and 14 told lines that `main` had corrected since. Five runs, with the balanced model, on 2026-12-27. The instruction was sharpened after the first run and again after the third. None of the 205 calls failed.

| Run | Judged no break by its agent (27): upheld / cleared | Corrected since (14): cleared / upheld / cannot tell | Time, median / p95 | Tokens, mean / max |
| --- | --------------------------------------------------- | ---------------------------------------------------- | ------------------ | ------------------ |
| 1   | 23 / 4                                              | 12 / 1 / 1                                           | 5.4 / 10.3 s       | 6,734 / 13,223     |
| 2   | 22 / 5                                              | 13 / 1 / 0                                           | 5.9 / 10.1 s       | 6,770 / 13,749     |
| 3   | 21 / 6                                              | 13 / 1 / 0                                           | 5.6 / 11.7 s       | 6,787 / 13,362     |
| 4   | 23 / 4                                              | 13 / 1 / 0                                           | 6.7 / 9.7 s        | 6,929 / 13,507     |
| 5   | 22 / 5                                              | 13 / 1 / 0                                           | 6.0 / 10.4 s       | 6,894 / 13,774     |

- 38 of the 41 places got the same verdict in all five runs. The other three changed sides at least once; two of them import a feature's internal module in a harness, on which the convention says nothing plain.
- Four disputed lines were cleared in every run. The review quoted the encapsulation convention: a test reads the module it tests.
- Nari had called 11 of the disputed lines a break without seeing that convention. Seven were upheld in every run, three are among the four cleared, and one changed sides. The three lines Nari could not tell were upheld in every run.
- One corrected line was upheld in every run. No person has read whether it still breaks the rule.
- Three disputed lines rest on another owner rule. With that rule given through `--rule`, all nine reviews upheld them: the rule covers another place of the interface.
- Nobody has read the reviews' verdicts against a full set of human labels, so their error rate is unknown.

## What the hooks wait for

Measured from source on 2026-12-27 on one Mac at a load of 25 to 37, before and after this change in turn, with 256 checkouts, and 128 commits and 64 breaks in this checkout's record. Each sample is a new process, as a hook is. The first and third rows share a process; the other two have their own.

| Scene                                          | Samples | Before, median / p95 / max | After, median / p95 / max |
| ---------------------------------------------- | ------- | -------------------------- | ------------------------- |
| A tool call with nothing to deliver            | 20      | 1.8 / 2.0 / 2.1 ms         | 2.0 / 2.4 / 15.3 ms       |
| A tool call with 64 breaks to deliver          | 60      | 171.1 / 336.0 / 1,737 ms   | 150.6 / 290.0 / 380.0 ms  |
| A turn's end with nothing to follow            | 20      | 0.7 / 1.5 / 5.4 ms         | 1.6 / 2.7 / 3.2 ms        |
| A turn's first end with 64 breaks to ask about | 40      | 15.4 / 64.9 / 87.9 ms      | 164.1 / 270.4 / 1,656 ms  |

The last row is new work: the end reads the rules' state and holds the turn. Within the 500 ms a tool call has, 2 of 25 such ends could not ask. The ask has 2 seconds of its own, and 40 of 40 asked. The delivery to a tool call was not slower in 60 samples a side. It took over 200 ms 17 times before and 15 times after. These are source runs and do not judge the 200 ms goal of a tool hook, which holds for the 95th percentile of the installed product. Before the change 59 of 60 calls delivered, after it 60 of 60.

## After the checkout moved

Counted on 2026-12-28 in the installed CLI (0.107.0, then 0.108.0), over the breaks found from 2026-12-27T09:00Z to 2026-12-28T07:43Z:

| State                                            | Breaks (246) |
| ------------------------------------------------ | ------------ |
| corrected in the turn / later                    | 88 / 33      |
| left for later, each under a record              | 54           |
| told, the turn not ended                         | 28           |
| `unseen`                                         | 25           |
| answered, not reviewed                           | 10           |
| gone before it was told / not told               | 7 / 1        |
| `unanswered`, `cleared`, `undecided`, `reopened` | 0            |

The record's bounds had dropped 350 other breaks by then, and one commit was not read.

All 25 `unseen` breaks were already corrected on the branch their commit was made on. The agent had moved the checkout to another branch before its turn ended, and only the checkout was read. The 10 answers waited 19 hours for the same reason: their commit was on no branch any more, so no checkout could show the line.

So a told break is now looked for on its own branch (`apps/cli/src/written-branch-lines.ts`):

- Where the checkout stands on the commit, the checkout still answers, with its uncommitted edits.
- Elsewhere the tip of the commit's branch answers, read from Git without a checkout. A line still there is asked about at the turn's end, and the words name the branch.
- A line missing there is corrected only where the branch still carries the commit's work: its tip contains the commit, or its reflog leads from the commit to the tip through nothing but commits, amends, merges, picks, and rebases (`apps/cli/src/written-carried-commits.ts`). A branch that was reset, or made anew under the same name, lacks the line without anybody correcting it, so the break stays unknown. So does work rebuilt after a soft reset. While that branch is checked out, its files speak for it, never its tip.
- A path that holds a link, or a file or folder Git cannot read, is unknown too (`apps/cli/src/written-branch-removal.ts`). A file that was renamed or deleted reads as corrected, as it does in the checkout.
- A branch that is gone, a commit made on no branch, or a Git that does not answer within 400 ms leaves the break unknown.
- A review of `--not-a-break` may also read the commit itself once no branch is left. Whether the text broke the rule can be judged from it. Whether a line was corrected cannot, so `--corrected` stays waiting there.
- A break is still told only in a checkout that stands on its commit, so a tool call reads nothing more than before.

A turn's end, measured from source on 2026-12-28 at a load of about 17, with 256 checkouts and 64 told breaks that stand. Three rounds of 20 a side, in turn; each cell gives the lowest and highest round.

| Scene                        | Before, median / p95     | After, median / p95     |
| ---------------------------- | ------------------------ | ----------------------- |
| Nothing followed             | 0.9–6.7 / 2.7–30.4 ms    | 1.0–1.8 / 2.6–61.8 ms   |
| 64 breaks, on their commit   | 38.5–64.0 / 133–2,220 ms | 31.5–71.1 / 164–933 ms  |
| 64 breaks, on another branch | 38.6–55.7 / 74–138 ms    | 83.6–115.1 / 184–274 ms |

In the last scene nothing was asked before (0 of 60) and every end asked after it (60 of 60). That work is new: it reads the files from Git and the rules' state.

Asking whether the branch carries the commit starts two to four more Git commands for each branch with a missing line. For one branch, 302 of 322 recorded turn ends, the median rose from 70.4–78.7 to 123.0–190.5 ms at a load of about 40, over 12,472 commits.

## Rejected alternatives

- **Reading `main` as well for a break whose branch is gone.** A branch deleted after its merge usually left the correction there, but a branch given up left nothing, and the missing line would read as corrected.

- **Accepting the agent's reason.** 12 of the 15 lines Nari read again broke the rule in their reading.
- **An approval by the owner or a teammate for each answer.** The agent would wait, and the owner would read every line of a file.
- **Asking the review at the turn's end.** The turn would wait for a model call, about 6 seconds at the median. The review runs after the hook has answered.
- **Holding the end until every told break is corrected.** An agent with a sound reason would have no way out, and a wrong finding would hold the turn for ever.
- **A list of reasons that do not count, such as "nearby code does it too".** It would cover the reasons seen so far. The review asks what the rule says instead.
- **An exception for tests in the judgment.** The rule's own document says what a test may read. Giving the review that document covers every rule that names one.
- **Counting a line as corrected when its commit no longer blames to the same place.** A moved line can still break its rule.

## Side effects

- The review can be wrong in both directions. A wrong `no_break` closes the break. The report lists each cleared line with its review's reason, so a reader can check it.
- Of the first findings, the judgment itself still does not see the documents a rule names, so an allowed line can still be told once. Its answer is then reviewed with the document.
- A break whose agent never says anything holds the first end of each turn in that checkout, whoever the agent is. That is one more step of the turn, not a wait.
- An answered break costs one call of about 6,800 tokens for each review.
- A record written by an earlier release keeps its breaks: a told one that still stands reads as `unanswered` and is asked about once in the next turn there.
- An earlier release that reads a newer record ignores the new fields and counts such breaks as `left`.
- The installed day under "After the checkout moved" was counted before that change. The change itself has not been measured in the installed product.
