# Agents finish what they take

Status: `active`
As of: 2026-12-02

This roadmap delivers parts 1 and 2 of [ADR-0696](../../decisions/coordination/conversations/agent-organization/0696-let-agents-finish-what-they-take-without-being-woken.md). An agent no longer ends a turn on work it can do now, and the event it waits on becomes its next turn, so the owner and the product owner stop being the wake-up mechanism. [Agent commitments and the Stop gate](../../specifications/knowledge/knowledge-store/agent-commitments.md) and [commitment waits](../../specifications/knowledge/knowledge-store/commitment-waits.md) state the rules. Part 3, one session per task, follows as its own roadmap entry once it is planned.

## Completion rule

A part is complete only when the owner can observe it in installed use, as the [core outcomes](../../product/vision/core-outcomes.md) require: it is released with the CLI, upgraded on the owner's Mac, and seen in a real conversation. A merged pull request or passing tests alone do not complete it.

## Part 1: the Stop gate

Juno, PR 908.

- [ ] A turn whose agent holds an actionable commitment is refused and names each such commitment. The fourth `Stop` in the turn ends it and records `agent.commitment.unfinished`, which the conversation's lead sees.
- [ ] A commitment that waits on an event does not block the turn. Each `Stop` the gate allows names every unchecked wait and its reason.
- [ ] Below event schema 21 the gate records nothing and lets the turn end. A store it cannot read, or launch records that do not read, end the turn with `agent.commitment.gate_unchecked`, never a silent pass.
- [ ] `lervo agent commitment done`, `wait`, and `hand` take effect within the turn: the gate refuses before them and lets the turn end after them. A commitment whose merge already landed closes as a result instead of being refused.
- [ ] A hand-off keeps the giver's `closesOn` and `waitsOn` with the same `since`. Repeated hand-offs produce no risen entry, and a hand-off onto a different commitment of the receiver on the same subject is refused with `commitment_subject_taken`.
- [ ] A commitment captured after its turn's `Stop`, with nothing to wait on, wakes its holder once per item version through event resume's delivery, unless a turn of the holder runs. The woken turn's gate refuses it; `withdraw` closes one capture got wrong. A wake whose record cannot be written wakes no one and raises `commitment_wake_missed` until it can. A recorded wake no delivery confirmed is delivered again, a restart included, and one that keeps failing raises `delivery_failed` (`pli_4cf0548c`).

## Part 2: event resume

Haru, PR 923.

- [ ] A merge, close, review, comment, or release tag push made by one agent's session resumes another agent's commitment waiting on it, as that agent's next turn, with no one prompting it. `agent.commitment.resumed` records it with the delivery's ID.
- [ ] A `ci_completed` wait resumes its holder once every check and check suite on the waited commit finished, found by the forge poll while the holder is idle.
- [ ] While the waiting agent is busy, the line arrives after its turn ends, and a wait that ended is delivered once.
- [ ] A resume no session takes is never dropped while its wait is current: after 8 failed deliveries it raises `commitment_resume_missed` (`delivery_failed`) and is tried every 15 minutes until one lands (`pli_2147895bcf6b4515fd74ecf5`).
- [ ] Every case in [commitment waits' Verification](../../specifications/knowledge/knowledge-store/commitment-waits.md#verification) holds, including a holder's own comment never ending its own review wait, and the owner's web review ending it while no agent's execution window is open.
- [ ] The forge poll makes one request a minute for every waited anchor only while a wait can still change, backs off and reports when it fails, starts with the resident, and makes no request while no commitment waits.
- [ ] Session start names each wait as happened, waiting, or unchecked with its reason, from the same wait function as the gate.

## Open follow-ups

- `pli_9066255d55d9fa0f682e18c2`: record `agent.commitment.resumed` for a `room_answered` wait when the router delivers the awaited answer.
- `pli_7d54e4d8158b0bc83dde2e85`: record the `anchor_forge_unavailable` attention item when a forge poll fails.
- `pli_5162d5bdff93792bc09a9957`: fold the resume line into the batch turn's text.
- `pli_c0efda3755d5057de8665f72`: when the observation hook cannot write its record, leave a failure marker and read that call's window as `sessionUnknown`. It lands before part 2 ships in a CLI release.
- `pli_61f3cd72d052e9fde7c60ca2`: a hook source for providers without `PostToolUse`, which lifts the unattributed rule for Codex holders.
- Measure the observation hooks' `PostToolUse` time per Bash call after release, now that the resident context server answers them (Haru).
