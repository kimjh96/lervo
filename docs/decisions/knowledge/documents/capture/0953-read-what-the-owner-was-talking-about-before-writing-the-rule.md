# ADR-0953: Read what the owner was talking about before writing the rule

Status: `accepted`
Decision date: 2026-12-25
Amended by: [ADR-0954](0954-give-background-capture-what-the-owner-said-before-the-exchange.md) (background capture reads the earlier messages too, and earlier means said earlier), [ADR-0959](0959-keep-what-a-rule-check-compared-beside-the-rule.md) (a rule's private source can quote them in what the check compared), [ADR-1010](1010-draw-one-line-between-a-standing-order-and-a-choice-for-one-piece-of-work.md) (one line, in every instruction, between a lasting order and a choice for one piece of work)
Amends: [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (the independent check finds the subject of the owner's words first, and intake gives it the owner's earlier messages)
Related: [ADR-0702](0702-capture-an-owner-record-as-one-exchange-and-keep-feature-choices-out-of-rules.md) (background capture already reads a record's messages as one exchange), [ADR-0938](0938-correct-an-owner-rule-from-the-words-kept-beside-it.md) (a correction reads the words kept beside its rule), [ADR-0882](../../../coordination/work-records/0882-carry-the-owners-words-with-handed-work.md) (the kept owner turns), [durable-instruction intake](../../../../specifications/execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md#what-the-words-were-about), [instruction capture runtime](../../../../specifications/knowledge/instruction-capture/runtime.md)

## Context

People name a subject once and then give an order without repeating it. The owner talks about one screen, and three messages later writes "check with me before you finish". A rule written from that last message alone tells every agent to check everything with the owner.

Such rules are rare but do real harm: agents follow them on every reply. On 2026-12-24, 68 owner rules of two projects were written again from their kept words, twice on each of the two routes. Of 245 texts the product would have registered, two blind graders called 8 (3%) wider than the words and 10 (4%) narrower; 17 (7%) stayed unknown.

Two causes were confirmed on newly written scenes, against criteria fixed before the runs:

1. **Direct intake did not see the earlier messages.** It gave grounding the quoted words and the reply just before them. On 20 scenes whose subject was named in an earlier message, 34 of 60 texts were too wide; with the earlier messages, 0 of 60 (corrected p 0.0007).
2. **The check was never told to look for the subject.** It passed 15 of 64 texts that were too wide. With one general sentence asking it to find the subject first, it passed 6 of 64 (corrected p 0.031).

Whether the check also needs the earlier messages was not settled: it passed 24 of 64 without them and 15 of 64 with them (p 0.063).

## Decision

1. **Intake reads what the owner said before the quoted words.** It takes at most 4 kept messages that the owner sent to the same agent, the nearest first, each with the reply it answered and at most the last 2 KiB of each text. Several quoted messages share the 4. The messages come from the kept owner turns, which Lervo already holds for seven days, so nothing new is stored. A correction (ADR-0938) reads the messages before its words in the same way while they are kept.
2. **Writer and check get the same context.** Grounding gets the messages as prior turns. The check gets them as `untrustedEarlierTurns`. If only the writer had them, the check would refuse a rightly limited rule, because the words before it do not name the limit.
3. **Earlier messages show the subject. Alone, they back nothing.** A rule that states an obligation only they state is refused, with one case left: the owner's words correct, narrow, widen, or explain an instruction the owner gave in one of them. The rule then states that instruction within the reach it now has, and the check counts it as stated. An agent reply never backs an obligation. The rule's source and time still come from the quoted messages alone.
4. **The check finds the subject first.** On every route it disagrees with `subject_limit_dropped` when a rule leaves out the subject the owner was speaking of and the owner's words do not widen it. The sentence names no topic, word, or rule.
5. **A lasting order about one subject is a rule.** With the earlier messages in view, grounding took a correction that limits a standing rule to one subject for part of the current task and stored nothing. The grounding instruction now says that a directive is temporary only when the owner's words end it with the current task. An order about one subject, and words that narrow, widen, or explain an instruction that already governs future work, are rules that name their subject. The writer and the check read one line for this, the one ADR-1010 draws: what agents must do or avoid each time some work comes up is a rule, also about one subject.

## Options left out

- **Refuse a rule without a limit.** Many of the owner's rules are meant to hold everywhere.
- **Ask the agent to state the subject.** Its account would then shape the rule, and an agent's report was already once taken for the owner's words (pli_63203b82).
- **Change the background writer too.** It already reads a record's messages as one exchange, and in the scenes it wrote 5 of 72 texts too wide, against 13 of 72 for intake.

## States, privacy, and failure meaning

- New check-request field `untrustedEarlierTurns` (`ownerTurn`, `precedingAgentTurn`), left out when there is none. New check reason `subject_limit_dropped`, kept like the others as `cross_check.subject_limit_dropped`. There is no new event or stored state.
- The earlier messages go only to the no-capability provider sessions that already read the owner's words. No event or candidate carries them. A rule's private source holds only the parts that a check's comparison quotes ([ADR-0959](0959-keep-what-a-rule-check-compared-beside-the-rule.md)).
- When no earlier message is kept, or its agent is unknown, the request is as before. Missing context is no failure, and it does not stop a rule.

## Consequences

- A kept message names the agent it was sent to, not the conversation. When the owner talks with one agent in two conversations, messages of the other one can be among the 4.
- A message older than seven days, or beyond the newest 256, is no longer there to read. A subject named more than 4 messages earlier is not seen either.
- An instruction the owner gives one agent (`apps/cli/src/agent-instruction-owner-words.ts`) uses the same check sentence but gets no earlier messages.
- Each intake request grows by at most about 16 KiB.
- The check stays one model's judgment. It still passes some texts that are too wide and refuses some that are right.

## Verification

Three rounds on newly written scenes, each with criteria fixed before the run. The code was this branch, not an installed release. The scenes are model-written, each ran three times, and two blind graders judged every registered text. Where they differ, the text counts as unknown.

- **Round 1** (24 scenes, whole intake route, subject in an earlier message): registered texts wider than the words fell from 29 of 72 to 1 of 72. The check alone passed 1 of 144 too wide texts, 37 before. One real owner message, which limits an earlier instruction, was registered 3 of 10 times, 10 of 10 before. Decisions 3 and 5 answer that.
- **Round 2** (after a first form of decision 5): right rules from words that correct an earlier instruction rose from 5 of 60 to 33 of 60, but 6 of 60 were too narrow, and the real message was registered 8 of 10 times. Its criterion of 9 was missed, because writer and check drew the line differently.
- **Round 3** (this text, 80 new scenes, before and after):

| Scenes                                    | Runs | Right, before | Right, after | Too wide, before | Too wide, after | Refused, before | Refused, after |
| ----------------------------------------- | ---- | ------------- | ------------ | ---------------- | --------------- | --------------- | -------------- |
| Words that correct an earlier instruction | 60   | 3             | 44           | 0                | 0               | 1               | 14             |
| An order about one subject                | 48   | 24            | 29           | 9                | 0               | 12              | 18             |
| An order after an unrelated one           | 48   | 13            | 34           | 17               | 0               | 17              | 12             |
| An order that holds everywhere            | 24   | 24            | 24           | 0                | 0               | 0               | 0              |
| A request for the current task only       | 60   | none stored   | none stored  | 0                | 0               | 0               | 0              |

Too narrow texts: 1 before, 1 after. The runs left over were unknown or stored no rule.

Three of the five criteria of round 3 were met. Two were missed:

- The real owner message was registered 14 of 20 times, against a criterion of 18. Its input held the earlier instruction only as an agent had quoted it, and the check refused it for that reason, as decision 3 says. The runs carried no catalog, so the usual case, in which the rule to be corrected is given with its text, was not measured.
- Refusals of orders about one subject rose from 12 to 18 of 48, all six more in two scenes. One had been registered too wide before. The other lost two right texts and one unknown. The reason was `feature_decision_not_rule`, ADR-0702's line between a rule and a decision about one feature. ADR-1010 draws that line again for a lasting order about one screen.

Not fixed here: a message that opens a new work record is read by background capture without earlier words. There, 28 of 48 texts were too wide. [ADR-0954](0954-give-background-capture-what-the-owner-said-before-the-exchange.md) answers that.

Focused tests:

- `packages/repository-knowledge-runtime/test/owner-words-to.test.ts`: which messages `ownerTurnsBefore` in `packages/repository-knowledge-runtime/src/instruction-capture-owner-conversation.ts` returns: the same agent only, nearest first, bounded, none for an unknown agent, and a shared bound for several messages.
- `packages/repository-knowledge/test/durable-instruction-cross-check-response.test.ts`: the request and instruction of `packages/repository-knowledge/src/durable-instruction-cross-check.ts`.
- `apps/cli/test/knowledge-durable-instruction.test.ts` and `apps/cli/test/knowledge-durable-instruction-correction.test.ts`: writer and check get the same messages, on both intake routes, through `apps/cli/src/durable-instruction-owner-words.ts`, `apps/cli/src/durable-instruction-grounding.ts`, `apps/cli/src/durable-instruction-intake-attempt.ts`, `apps/cli/src/durable-instruction-fidelity.ts`, and `apps/cli/src/durable-instruction-cross-check.ts`.
- `apps/cli/test/semantic-grounding.test.ts`: the grounding instruction of `apps/cli/src/semantic-grounding.ts` says when a directive is temporary.
- `apps/cli/test/agent-instructions-command.test.ts`: an instruction the owner gives one agent uses the same check, without earlier messages.
- `packages/request-grounding/test/request-grounding.test.ts`: grounding in `packages/request-grounding/src/resolver.ts` takes 12 prior turns and refuses 13.

In the installed product, the measure is the same: over new scenes and real owner words, the share of registered texts that are wider, narrower, or unknown, and the share of right texts refused, before and after the release.
