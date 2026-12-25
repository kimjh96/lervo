# ADR-0951: Read what the owner was talking about before writing the rule

Status: `proposed`
Decision date: 2026-12-25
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
5. **A lasting order about one subject is a rule.** With the earlier messages in view, grounding took a correction that limits a standing rule to one subject for part of the current task and stored nothing. The grounding instruction now says that a directive is temporary only when the owner's words end it with the current task. An order about one subject, and words that narrow, widen, or explain an instruction that already governs future work, are rules that name their subject. The check reads the same line: what agents must do whenever they work on one subject is a rule, not a decision about one feature.

## Options left out

- **Refuse a rule without a limit.** Many of the owner's rules are meant to hold everywhere.
- **Ask the agent to state the subject.** Its account would then shape the rule, and an agent's report was already once taken for the owner's words (pli_63203b82).
- **Change the background writer too.** It already reads a record's messages as one exchange, and in the scenes it wrote 5 of 72 texts too wide, against 13 of 72 for intake.

## States, privacy, and failure meaning

- New check-request field `untrustedEarlierTurns` (`ownerTurn`, `precedingAgentTurn`), left out when there is none. New check reason `subject_limit_dropped`, kept like the others as `cross_check.subject_limit_dropped`. There is no new event or stored state.
- The earlier messages go only to the no-capability provider sessions that already read the owner's words. No event, candidate, or source carries them.
- When no earlier message is kept, or its agent is unknown, the request is as before. Missing context is no failure, and it does not stop a rule.

## Consequences

- A kept message names the agent it was sent to, not the conversation. When the owner talks with one agent in two conversations, messages of the other one can be among the 4.
- A message older than seven days, or beyond the newest 256, is no longer there to read. A subject named more than 4 messages earlier is not seen either.
- An instruction the owner gives one agent (`apps/cli/src/agent-instruction-owner-words.ts`) uses the same check sentence but gets no earlier messages.
- Each intake request grows by at most about 16 KiB.
- The check stays one model's judgment. It still passes some texts that are too wide and refuses some that are right.

## Verification

MEASURED

- `packages/repository-knowledge-runtime/test/owner-words-to.test.ts`: which messages `ownerTurnsBefore` in `packages/repository-knowledge-runtime/src/instruction-capture-owner-turn.ts` returns: the same agent only, nearest first, bounded, none for an unknown agent, and a shared bound for several messages.
- `packages/repository-knowledge/test/durable-instruction-cross-check-response.test.ts`: the request and instruction of `packages/repository-knowledge/src/durable-instruction-cross-check.ts`.
- `apps/cli/test/knowledge-durable-instruction.test.ts` and `apps/cli/test/knowledge-durable-instruction-correction.test.ts`: writer and check get the same messages, on both intake routes, through `apps/cli/src/durable-instruction-owner-words.ts`, `apps/cli/src/durable-instruction-intake-attempt.ts`, `apps/cli/src/durable-instruction-fidelity.ts`, and `apps/cli/src/durable-instruction-cross-check.ts`.
- `apps/cli/test/semantic-grounding.test.ts`: the grounding instruction of `apps/cli/src/semantic-grounding.ts` says when a directive is temporary.
- `apps/cli/test/agent-instructions-command.test.ts`: an instruction the owner gives one agent uses the same check, without earlier messages.
- `packages/request-grounding/test/request-grounding.test.ts`: grounding takes 12 prior turns and refuses 13.

In the installed product, the measure is the same: over new scenes and real owner words, the share of registered texts that are wider, narrower, or unknown, and the share of right texts refused, before and after the release.
