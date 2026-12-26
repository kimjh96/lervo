# ADR-0954: Give background capture what the owner said before the exchange

Status: `accepted`
Decision date: 2026-12-25
Amended by: [ADR-0959](0959-keep-what-a-rule-check-compared-beside-the-rule.md) (a rule's private source can quote the earlier messages in what the check compared)
Amends: [ADR-0953](0953-read-what-the-owner-was-talking-about-before-writing-the-rule.md) (background capture reads the owner's earlier messages too, which 0953 left out), [ADR-0702](0702-capture-an-owner-record-as-one-exchange-and-keep-feature-choices-out-of-rules.md) (a message that started no record is no longer assessed alone)
Related: [ADR-0467](../0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) (background capture assesses owner turns), [instruction capture runtime](../../../../specifications/knowledge/instruction-capture/runtime.md)

## Context

ADR-0953 gave intake the owner's earlier messages and left background capture as it was, because that route already reads a work record's messages as one exchange. That holds only while the subject is named inside the record.

A message that opens a new work record, or joins none, has no earlier exchange. Background capture read it with one agent reply and nothing else. In the scenes of ADR-0953, 28 of 48 rules written that way held more widely than the owner's words. The independent check on this route had the same view, so it could not see the missing limit.

## Decision

1. **Background capture reads what the owner said before the exchange.** `packages/repository-knowledge-runtime/src/instruction-capture-earlier-turns.ts` takes the same kept messages as intake, under the same bounds: at most 4, sent to the same agent, the nearest first, at most the last 2 KiB of each text. For an exchange they are the messages before each of its own, without the exchange itself.
2. **Writer and check read the same messages.** Both requests carry them as `untrustedEarlierTurns`, or the check would refuse a limit the writer was right to name.
3. **They only show what the words are about.** No rule, decision, or plan item comes from them, since each was or will be assessed on its own. The one exception is that of ADR-0953: words that correct, narrow, widen, or explain an instruction in one of them state it with the reach it now has.
4. **The writer finds the subject first.** A rule holds only within the subject the owner was speaking of, unless the words widen it, and its title and statement name it. The sentence names no topic, word, or rule.
5. **Earlier means said earlier.** The app can report a message late, so Lervo keeps it after words the owner said later. Those later words were then read as what the message was about. `ownerTurnsAsSaid` in `packages/repository-knowledge-runtime/src/instruction-capture-owner-turn.ts` now puts the kept turns in the order they were said, and every reader of a conversation in `packages/repository-knowledge-runtime/src/instruction-capture-owner-conversation.ts` takes that order: intake, background capture, and the owner's words a work call shows ([ADR-0882](../../../coordination/work-records/0882-carry-the-owners-words-with-handed-work.md)). A kept turn whose time does not read counts as one that did not read.

The assessment instruction stays within the runner's bound of 8,192 characters. To make room, sentences that repeated each other were joined, and a few examples and explanations for plan items were dropped.

## Options left out

- **Join the message to the previous record's exchange.** Another record is other work. Its rules would be read again, and its later words would win over words they are not about.
- **Give only the check the earlier messages.** It would refuse the wide rule, and the owner's order would be lost instead of kept with its limit.

## States, privacy, and failure meaning

- New assessment-request field `untrustedEarlierTurns` (`ownerTurn`, `precedingAgentTurn`), left out when there is none. There is no new event, state, or reason.
- The messages go only to the no-capability provider sessions that already read the owner's words. No event or candidate carries them. A rule's private source holds only the parts that a check's comparison quotes ([ADR-0959](0959-keep-what-a-rule-check-compared-beside-the-rule.md)).
- When no earlier message is kept, or its agent is unknown, the request is as before. Missing context is no failure, and it does not stop a rule.

## Consequences

- Each assessment request and each check request grows by at most about 16 KiB.
- The limits of ADR-0953 hold here too: a kept message names its agent and not its conversation, and a subject named more than 4 messages or seven days earlier is not seen.

## Verification

80 newly written scenes, before and after, against seven criteria fixed before the scenes were made. The code was this branch, not an installed release. The scenes are model-written. Two blind graders judged every registered text; where they differ, it counts as unknown.

Each scene ran three times as a message that opens a new record:

| Scenes                                    | Runs | Right, before | Right, after | Too wide, before | Too wide, after | Too narrow, before | Too narrow, after | Unknown, before | Unknown, after |
| ----------------------------------------- | ---- | ------------- | ------------ | ---------------- | --------------- | ------------------ | ----------------- | --------------- | -------------- |
| Words that correct an earlier instruction | 60   | 1             | 53           | 0                | 0               | 0                  | 0                 | 5               | 0              |
| An order about one subject                | 48   | 24            | 34           | 6                | 0               | 0                  | 0                 | 5               | 3              |
| An order after an unrelated one           | 48   | 12            | 27           | 8                | 0               | 2                  | 0                 | 9               | 9              |
| An order that holds everywhere            | 24   | 22            | 17           | 0                | 0               | 1                  | 4                 | 1               | 3              |
| A request for the current task only       | 60   | none stored   | none stored  | 0                | 0               | 0                  | 0                 | 0               | 0              |

In the runs left over, no rule was stored.

Six of the seven criteria were met. One was missed: right rules from an order that holds everywhere were to lose at most 2 of 24, and they lost 5. All 7 texts not graded right after the change ask for commit messages in the owner's language "in this repository", and at least one grader called those words a limit the owner did not state. None was limited to the subject of an earlier message. Before the change, the 2 texts not graded right had the same words. A stored rule governs only its own repository, so the reach is the same, but the criterion stays missed as it was written.

Two more criteria watched for side effects:

- **Plan items.** A plan item that only an earlier message asked for appeared in 1 of 80 scenes, before and after (one grader). The 80 scenes held no question about status, so they could not show that shortening the instruction had dropped status requests from what is not an item. The review found it with 14 such messages, five runs each: 0 of 70 gave a plan item before, 8 of 70 without those words, and 0 of 70 with them back. Work that was asked for became an item in 20 of 20 runs each time.
- **The same scenes as one exchange**, one run each. Of the 60 scenes that state a rule, right texts went from 31 to 44 and too wide ones from 1 to 0. The 20 requests for the current task stored none.

Focused tests:

- `packages/repository-knowledge/test/instruction-capture-contract.test.ts`: the request of `packages/repository-knowledge/src/instruction-capture-request.ts` and the instruction in `packages/repository-knowledge/src/instruction-capture-instruction.ts`.
- `packages/repository-knowledge-runtime/test/instruction-capture-exchange.test.ts`: writer and check get the same agent's earlier messages and none of the exchange, and none when the agent is unknown, through `packages/repository-knowledge-runtime/src/instruction-capture-turn-request.ts` and `packages/repository-knowledge-runtime/src/instruction-capture-cross-check.ts`.
- `packages/repository-knowledge-runtime/test/owner-words-to.test.ts`: a message reported late has only what was said before it as earlier messages, and a work call shows it in its place.
- `apps/cli/test/durable-instruction-cross-check.test.ts`: `apps/cli/src/durable-instruction-cross-check.ts` asks the check with everything it was given about the owner's words, the earlier messages included.

In the installed product, the measure is that of ADR-0953, on both routes.
