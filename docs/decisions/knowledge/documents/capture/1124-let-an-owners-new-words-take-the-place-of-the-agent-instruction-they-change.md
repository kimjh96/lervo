# ADR-1124: Let an owner's new words take the place of the agent instruction they change

Status: `accepted`
Decision date: 2026-12-30
Related: [ADR-0953](0953-read-what-the-owner-was-talking-about-before-writing-the-rule.md) (the check of quoted owner words), [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (cross-check, reversible effect, notice), [ADE agents](../../../../specifications/execution/product-surfaces/ade-agents.md), `pli_bcd19156`, `pli_7853680a`

## Context

An owner can tell one agent who it is, what it focuses on, or how it works. Owner-turn capture keeps those words on that agent. It could only add. When the words changed an instruction the agent already held, the old one stayed beside the new one, and the agent read two that disagree. On 2026-12-29 the owner wrote "Eren 페르소나 바꿔" with a new text, and the old line stayed until an agent retired it by hand.

**The cause.** The independent check never saw what the agent holds, so nothing on this path could notice that the words change something.

## Decision

1. **The check that already runs reads what the agent holds.** `agent_instruction_cross_check` gets each held instruction's ID, kind, and text. Beside its verdict it answers `heldEffect`: `adds`, `replaces` with one instruction ID, `already_held`, or `unclear`. There is no second call.
2. **`replaces` swaps one instruction in one write**, through the operation `lervo agent instructions replace` uses. The agent holds the old text or the new one, never both or neither. The new text keeps the kind of the one it replaces, because the owner may call a focus a persona.
3. **`unclear` changes nothing and says so.** It covers words that touch more than one instruction, only a part of one, or one the check cannot name. The notice `owner_instruction_not_changed` gives the reason. The words do not become a rule for every agent, because the check agreed that they are for this agent alone.
4. **`already_held` adds nothing** and counts as covered.
5. **The undo carries the old text.** The identity event keeps only its hash, so the notice `owner_instruction_replaced` is its only copy. When the notice cannot be written, the old text goes back in its place and the notice of point 3 says why.
6. **An agent that changed while the check ran is judged again** later; nothing is written on the older reading.

## What was measured

The shipped question went to the real checker (Claude at the low effort the `background` route sets on this Mac) with 14 scenes, six times each, on 2026-12-30.

|                                                   | Answers | As expected |
| ------------------------------------------------- | ------- | ----------- |
| The words change one whole instruction (3 scenes) | 18      | 18          |
| They stand beside what is held (3)                | 18      | 18          |
| They touch a part, or more than one (4)           | 24      | 24          |
| They say what is held (1)                         | 6       | 6           |
| They are no instruction for this agent (3)        | 18      | 18          |

No answer would have removed an instruction the owner did not mean to end (0 of 84). One scene, "speak informally and call me 형", was first written down as a replacement of the whole habit. The checker answered `unclear` both times. The held habit also asks for few words and no English, which the owner did not take back, so the expectation was wrong and was corrected before the last four rounds.

Limits: the scenes are made up except the owner's message of 2026-12-29, one provider was asked, and the capture assessment that comes before the check was not part of it. How often owners' real words end as `unclear` is not known.

## Consequences

- One request carries the held instructions, at most 1,536 bytes together. No call is added.
- A change of one part of an instruction is not made by itself. The owner hears it in the notice, and an agent can run `replace` with the whole new text.
- Words that only end an instruction, with nothing in its place, are not covered here. `lervo agent instructions retire` still does that.

## Alternatives

- **A second check only for a replacement.** It would cost a call and guard against a wrong removal, of which 84 answers had none.
- **Let the capture assessment name the replaced instruction.** It runs for every owner message, so each would carry the held instructions, and the check would still have to read them.
- **Edit the changed part of the old text.** The result would be words the owner never said.

## Verification

- `packages/repository-knowledge/test/instruction-capture-agent-instruction.test.ts`: each answer, and the malformed ones refused.
- `packages/repository-knowledge-runtime/test/instruction-capture-agent-instruction.test.ts`: the other instructions stay in every case; a replacement and its undo, byte for byte; the kept kind; `unclear`; `already_held`; a full budget; an agent that changed meanwhile; an undo or a notice that cannot be written.
- On the installed build: the first owner message that changes a held instruction, under `pli_7853680a`. Until then the effect there is unknown.
