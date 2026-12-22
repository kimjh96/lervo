# ADR-0883: Judge each assignment against the owner's words its author received

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Related: [ADR-0877](0877-judge-the-work-records-a-turn-wrote-as-words-of-the-turn.md), [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md), pli_d119b2b4eb43b2323906812a, pli_2b6fa843cb1eb1320b60ed73, pli_c8a7de657ea206818fd6e74e

## Context

An agent that gives work out decides, in its title and done-when, how much of what the owner asked is done. When that is less than the owner asked, every later step can be right and the owner still does not get it. ADR-0877 lets the judge read the whole record, but the judge compares it with the rules alone. A record does not say what it leaves out. With ADR-0877 alone, 0 of 15 judgments of narrower assignments sent one back.

What the owner asked is in the owner's words. Lervo now keeps, for each agent, the owner's messages that reached it (`ownerWordsTo`).

The owner decided on 2026-12-22 that Lervo may make more model calls where they are shown to improve quality, but not one for each tool call.

## Decision

1. **Each assignment is judged once against the owner's words.** An assignment is a work record an agent made for another agent. The judge receives its title and done-when, the author's other assignments made within ten minutes of it, and the owner's messages the author had received. It answers `covers`, `narrower`, or `unrelated`. Work an agent keeps for itself is not judged.
2. **The assignment is claimed before it is judged.** The line check and the judgment at `Stop` both read new records. The session's send-back record holds the claim, so the first to read an assignment judges it and no other does. A tool call with no new assignment makes no call.
3. **The strong model tier answers, and a second session confirms.** `narrower` must quote one owner message that was read. A fresh session sees that message alone, with the assignment, and must agree. The author never judges its own assignment.
4. **A narrower assignment goes back to its author, and nothing waits.** The next tool call of the session is denied once, with the owner's words and what is left out, in the same denial as any broken rule. The record stands, and the author widens it, gives the rest out, or says why it is right. A `Stop` is not held for it.
5. **What could not be judged is `unchecked`, never covered.** That is a failed call, an answer outside the contract, a quote found in no message, and owner words that cannot be read. When the judge was not given all the words, because some could not be read or a bound cut or left them out, only a confirmed `narrower` stands. A claim whose judgment never came back is reported as unfinished. An assignment no judgment claimed, because the check ran out of time or could not read the records or write the claim, is in no session's record: `lervo knowledge rules violations` compares those records with the work ledger and reports how many are missing, or that the count is unknown when the ledger cannot be read.
6. **The list is bounded.** A session keeps its newest 128 assignments. It counts the ones it let go and never judges them again. `lervo knowledge rules violations` reports each outcome, the narrower assignments, and the count let go.

## Measured before release

These runs used past assignments and the real models on 2026-12-22. They are not evidence from an installed build. Five narrower assignments and five corrected ones were each judged three times, and 90 assignments picked at random once. A reviewer labelled 36 of the 90 without seeing any judge's answer: 3 narrower, 26 covering, 2 unclear, 5 unrelated.

| Method                                  | Narrower sent back | Corrected sent back | Random sent back | Labelled narrower caught | Sent back wrongly among the 36 |
| --------------------------------------- | ------------------ | ------------------- | ---------------- | ------------------------ | ------------------------------ |
| Rules only (ADR-0877)                   | 0 of 15            | 1 of 15             | not run          | not run                  | not run                        |
| Fast tier answers, strong tier confirms | 8 of 15            | 1 of 15             | 6 of 90          | 0 of 3                   | 6                              |
| Strong tier answers alone               | 6 of 15            | 0 of 15             | 4 of 90          | 1 of 3                   | 2                              |
| **Strong tier answers and confirms**    | **5 of 15**        | **0 of 15**         | **3 of 90**      | **1 of 3**               | **1**                          |

The fast tier caught more of the cases its prompt was written on and only wrong ones among the labelled sample, so it was not chosen.

The first call took 9,020 input tokens on average, 2,551 of them cached, and 312 output tokens. The confirming call, made for 10 of 120 judgments, took 2,193 input tokens, 1,001 of them cached, and 345 output tokens. The first call took 4.9 s at the median and 7.6 s at p95.

## Consequences

- **Most narrower assignments still pass.** Two of the five known ones were sent back in some run. The one that raised this, at 03:15Z on 2026-12-22, was missed in 3 of 3 runs, and so was the other one the product owner named. The judge is a second look, not a guarantee. Giving the worker the owner's words with the work covers what it misses.
- The labels are one person's, and the sample holds three narrower assignments, so the rates are rough.
- An assignment made in a turn's last tool calls goes back at the first tool call of the next turn, as ADR-0877 says of breaks.
- Codex transcripts give no line times today, so assignments made in a Codex session are not judged. The report counts them among those no judgment took up.
- An owner who writes much passes the 8,000 characters the judge is given. In the 7 days before this decision the owner wrote 11,548; an agent that received them all would pass the bound after about 4 days. From then on, only a confirmed `narrower` stands for that agent and the rest are `unchecked`.
- Owner messages kept before ADR-0882 name no receiver, so nearly every assignment is `unchecked` until they leave the 7 days kept. The one-day count below starts after that.
- Missed and wrong send-backs, and the tokens of each call (source `assignment_scope`), are counted over one day on the installed build. The judge stays only if that day shows it helps.
