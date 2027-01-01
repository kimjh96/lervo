# ADR-1124: Let an owner's new words take the place of the agent instruction they change

Status: `accepted`
Decision date: 2026-12-30
Related: [ADR-0953](0953-read-what-the-owner-was-talking-about-before-writing-the-rule.md) (the check of quoted owner words), [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (cross-check, reversible effect, notice), [ADE agents](../../../../specifications/execution/product-surfaces/ade-agents.md), `pli_bcd19156`, `pli_7853680a`, `pli_abba28dc`

## Context

An owner can tell one agent who it is, what it focuses on, or how it works. Owner-turn capture keeps those words on that agent. It could only add. When the words changed an instruction the agent already held, the old one stayed beside the new one, and the agent read two that disagree. On 2026-12-29 the owner wrote "Eren 페르소나 바꿔" with a new text, and the old line stayed until an agent retired it by hand.

**The cause.** The independent check never saw what the agent holds, so nothing on this path could notice that the words change something.

## Decision

1. **The check that already runs reads what the agent holds.** `agent_instruction_cross_check` gets each held instruction's ID, kind, and text. Beside its verdict it answers `heldEffect`: `adds`, `replaces` with one instruction ID, `already_held`, or `unclear`. There is no second call.
2. **`replaces` swaps one instruction in one write**, through the operation `lervo agent instructions replace` uses. The agent holds the old text or the new one, never both or neither. The new text keeps the kind of the one it replaces, because the owner may call a focus a persona.
3. **`unclear` changes nothing and says so.** It covers words that touch more than one instruction, only a part of one, or one the check cannot name. The notice `owner_instruction_not_changed` gives the reason. The words do not become a rule for every agent, because the check agreed that they are for this agent alone.
4. **`already_held` adds nothing** and counts as covered. Only the capture's own outcome says so; there is no notice.
5. **The agent keeps the text a replacement took away**, as `replaced` beside the new one, written in the same step. So a process that stops between the write and its notice, a notice that is lost, and one that 64 later ones push out never take the text with them. `lervo agent instructions list` shows it. It stays only until the next change of that instruction: another replacement keeps the text before it instead, and a retirement takes both away. No session is given it, and it does not count toward the budget. The notice `owner_instruction_replaced` carries the command that puts it back, or names the list when that command would be too long.
6. **What was written is told, also when a try is cut off.** The instruction names the capture that wrote it (`captureId`). A later try of the same capture finds it, tells the owner, and asks the check nothing. When someone retired or replaced that instruction before the later try, it is not put back: the agent's record names the captures whose instruction left it (`endedInstructionCaptures`, the newest 32), written in the same step as the change. The try then changes nothing and says so with `owner_instruction_not_changed`.
7. **Newer words win.** Captures are not always judged in the order the owner spoke. Words said before the ones the held instruction came from change nothing, and the notice of point 3 says that the agent holds words said later.
8. **What passes by itself waits.** An agent that changed while the check ran, or whose record another process holds, is judged again later, for an added instruction too; nothing is written on the older reading and nothing becomes a rule for every agent.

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

Limits: the scenes are made up except the owner's message of 2026-12-29, and one provider was asked. How often owners' real words end as `unclear` is not known.

**The reading before the check** was measured on 2026-12-31, after the installed 0.111.10 answered wrongly twice of twice. The owner's words "Remi, from now on motion is finished once Nari confirms it. Leave the rest." (in Korean) changed nothing Remi holds, gave no notice, and became a rule for every agent. The capture assessment left out words that "name" another agent, whoever should follow them, so the check was never asked. The assessment and the check now share one line: whom words are meant for is who should follow them, not who they mention, and words that address nobody are the receiving agent's only when they are about its own role's work.

The second half came from review. Words that name nobody go to the agent that leads the conversation, and neither question was told so. With the first half alone, "from now on motion is finished once Nari confirms it" became the lead's own instruction, and the agents that do the motion got no rule: 17 of 40 answers, against 0 of 40 with the old line, which had hidden it.

Both questions in turn, Claude at low effort, 2026-12-31 and 2027-01-01:

| Words                                                       | Scenes | Before   | After    |
| ----------------------------------------------------------- | ------ | -------- | -------- |
| That sentence, to Remi by name                              | 1      | 0 of 6   | 6 of 6   |
| Others for the agent they were said to, three without names | 8      | 40 of 48 | 48 of 48 |
| For another agent, two agents, or the team                  | 8      | 48 of 48 | 48 of 48 |
| To the lead, addressing nobody, about others' work          | 7      | 40 of 40 | 28 of 28 |

"As expected" in the last two rows means the words stayed off the agent they reached. "Before" in the last row has five of the seven scenes. With an earlier agent message and two held instructions in the request, 15 scenes to the lead stayed off it 75 of 75 times after the change. The check alone answered 19 scenes, four times each, as expected (76 of 76).

Limits: all but one of the scenes are made up. Only Claude was asked; codex 0.174.0 on this Mac is refused by Lervo's tool check before a question is sent. Of 109 owner rules in force in two projects whose source is recorded, six come from words that name an agent, and none of those is this mistake, as one agent read them; 27 more rules record no source, so for them it is unknown.

## Consequences

- One request carries the held instructions, at most 1,536 bytes together. No call is added.
- A change of one part of an instruction is not made by itself. The owner hears it in the notice, and an agent can run `replace` with the whole new text.
- Words that only end an instruction, with nothing in its place, are not covered here. `lervo agent instructions retire` still does that.
- This path records no `agent.identity.changed` event, as before. The commands do.
- An older CLI reads an agent with `replaced` and `captureId`, because it does not look at fields it does not know. When it replaces that instruction itself, it keeps neither. When it retires or replaces one, it does not add to `endedInstructionCaptures`, so a capture whose notice still waits can bring those words back once.
- Two notices written at the same moment can still lose one. The instruction and the old text stay on the agent, but the owner is not told of that change.

## Alternatives

- **Keep the old text only in the notice**, and put it back when the notice cannot be written, as the first version did. The review showed three ways to lose it: a stop between the two writes, 64 later notices, which came within about 43 hours in one project and 17 in another, and two notices at once.
- **A second check only for a replacement.** It would cost a call and guard against a wrong removal, of which 84 answers had none.
- **Let the capture assessment name the replaced instruction.** It runs for every owner message, so each would carry the held instructions, and the check would still have to read them.
- **Edit the changed part of the old text.** The result would be words the owner never said.

## Verification

- `packages/repository-knowledge/test/instruction-capture-agent-instruction.test.ts`: each answer, and the malformed ones refused.
- `packages/repository-knowledge-runtime/test/instruction-capture-agent-instruction.test.ts`: the other instructions stay in every case; a replacement and its undo, byte for byte; the kept kind; `unclear`; `already_held`; a full budget; words said earlier; an agent that changed meanwhile or whose record another process holds; an old text too long for a command; a notice that cannot be written, told on the next try; an instruction that a command retired or replaced before that try stays away. `packages/agent-workforce/test/agent-instructions.test.ts`: the kept text, one step back, records that do not read, and the captures whose instruction left: each once, the newest 32.
- `packages/repository-knowledge/test/agent-instruction-addressee-line.test.ts`: the assessment and the check carry the one line, and neither judges by the names in the words.
- On the installed 0.111.12, 2027-01-01T07:05Z, in a scratch project: the owner's words to Remi that name Nari made no rule for every agent and left the notice `owner_instruction_not_changed` (one run). Remi's instruction stayed as it was, since the check could not tell how much of it changed.
- On the installed build: the first owner message that changes a held instruction, under `pli_7853680a`. Until then the effect there is unknown.
